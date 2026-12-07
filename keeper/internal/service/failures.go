package service

import (
	"context"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
)

// FailureBudget bounds what claims that fail on chain cost the keeper.
//
// Simulation only sees committed state, so a claim can pass it and still
// fail in its block (the same link claimed by the holder's own transaction
// first, the campaign paused or the link revoked meanwhile), and its fee is
// paid in full. Whoever controls a campaign can cause that on purpose. So:
//
//   - a campaign whose claims failed on chain PerCampaign times within
//     Window is not relayed for Cooldown, and neither are the campaigns of
//     a creator whose campaigns failed PerCreator times;
//   - when at least BreakerFailures claims failed on chain within
//     BreakerWindow, and they are at least BreakerRatio of the claims that
//     reached a block in that time, no claim is relayed for BreakerPause and
//     the operator is alerted. Every transaction that failed on chain counts
//     once, a batch included.
//
// It is the submitter's port.ClaimOutcomes: the claim worker reports each
// outcome itself, so a requester that disconnects does not escape it.
//
// A nil *FailureBudget checks nothing.
type FailureBudget struct {
	o FailureOptions

	mu        sync.Mutex
	campaigns map[uint64]*failures
	creators  map[string]*failures
	landed    []time.Time // claims that reached a block, within BreakerWindow
	failed    []time.Time // claims that failed on chain, within BreakerWindow
	paused    time.Time   // the breaker holds every claim until then
	lastGC    time.Time
}

// FailureOptions configure NewFailureBudget. A zero limit turns its check
// off.
type FailureOptions struct {
	Window      time.Duration // default 1h
	PerCampaign int
	PerCreator  int
	Cooldown    time.Duration // default 1h

	BreakerWindow   time.Duration // default 10m
	BreakerFailures int
	BreakerRatio    float64       // default 0.25
	BreakerPause    time.Duration // default 5m

	Alerter port.Alerter // optional
	Address string       // keeper address, shown in alerts
	Label   string       // e.g. chain id, shown in alerts
	Log     *slog.Logger
	Now     func() time.Time
}

// failures are the recent on-chain failures of one campaign or creator.
type failures struct {
	at      []time.Time
	blocked time.Time // refused until then
}

// NewFailureBudget applies the defaults.
func NewFailureBudget(o FailureOptions) *FailureBudget {
	if o.Window <= 0 {
		o.Window = time.Hour
	}

	if o.Cooldown <= 0 {
		o.Cooldown = time.Hour
	}

	if o.BreakerWindow <= 0 {
		o.BreakerWindow = 10 * time.Minute
	}

	if o.BreakerRatio <= 0 {
		o.BreakerRatio = 0.25
	}

	if o.BreakerPause <= 0 {
		o.BreakerPause = 5 * time.Minute
	}

	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}

	if o.Now == nil {
		o.Now = time.Now
	}

	return &FailureBudget{o: o, campaigns: map[uint64]*failures{}, creators: map[string]*failures{}}
}

// CheckRelay refuses every claim while the breaker is open.
func (b *FailureBudget) CheckRelay() error {
	if b == nil {
		return nil
	}

	b.mu.Lock()
	defer b.mu.Unlock()

	if wait := b.paused.Sub(b.o.Now()); wait > 0 {
		return domain.RelayPaused(domain.ReasonPaused,
			"many claims failed on chain lately, so this keeper paused relaying for %s; "+
				"try again later or claim with your own wallet", minutes(wait))
	}

	return nil
}

// Paused reports whether the breaker holds every claim right now.
func (b *FailureBudget) Paused() bool {
	if b == nil {
		return false
	}

	b.mu.Lock()
	defer b.mu.Unlock()

	return b.paused.After(b.o.Now())
}

// CheckCampaign refuses the claims of a campaign (or of its creator's
// campaigns) that failed on chain too often. A shared campaign cannot be
// claimed with one's own wallet: its recipients are told to wait.
func (b *FailureBudget) CheckCampaign(c *domain.Campaign) error {
	return b.CheckRef(port.CampaignRef{ID: c.ID, Creator: c.Creator}, c.Shared())
}

// CheckRef is CheckCampaign for a campaign known by its reference; shared
// tells whether it is a shared campaign.
func (b *FailureBudget) CheckRef(c port.CampaignRef, shared bool) error {
	if b == nil {
		return nil
	}

	b.mu.Lock()
	defer b.mu.Unlock()

	now := b.o.Now()

	wait := blockedFor(b.campaigns[c.ID], now)
	if c.Creator != "" {
		wait = max(wait, blockedFor(b.creators[c.Creator], now))
	}

	if wait <= 0 {
		return nil
	}

	if shared {
		return domain.RelayPaused(domain.ReasonPaused,
			"claims of this campaign failed on chain too often; this keeper relays none for %s, try again later",
			minutes(wait))
	}

	return domain.RelayPaused(domain.ReasonPaused,
		"claims of this campaign failed on chain too often; this keeper relays none for %s, "+
			"claim with your own wallet instead", minutes(wait))
}

var _ port.ClaimOutcomes = (*FailureBudget)(nil)

// Landed implements port.ClaimOutcomes: a claim reached a block and
// succeeded.
func (b *FailureBudget) Landed(port.CampaignRef) {
	if b == nil || b.o.BreakerFailures <= 0 {
		return
	}

	b.mu.Lock()
	defer b.mu.Unlock()

	now := b.o.Now()
	b.landed = append(since(b.landed, now.Add(-b.o.BreakerWindow)), now)
}

// FailedOnChain implements port.ClaimOutcomes: a claim of c failed on chain
// in a transaction of its own. It counts against c, its creator and the
// breaker.
func (b *FailureBudget) FailedOnChain(c port.CampaignRef) {
	if b == nil {
		return
	}

	b.mu.Lock()
	defer b.mu.Unlock()

	now := b.o.Now()
	b.blame(c, now)
	b.trip(now)
}

// Blamed implements port.ClaimOutcomes: a claim of c failed alone right
// after its batch failed on chain. It counts against c and its creator;
// the batch's fee already went to the breaker (BatchReverted).
func (b *FailureBudget) Blamed(c port.CampaignRef) {
	if b == nil {
		return
	}

	b.mu.Lock()
	defer b.mu.Unlock()

	b.blame(c, b.o.Now())
}

// BatchReverted implements port.ClaimOutcomes: a transaction of several
// claims failed on chain. Its fee counts once against the breaker, even
// when no claim of it can be blamed (the state that failed it changed back
// before the re-check).
func (b *FailureBudget) BatchReverted() {
	if b == nil {
		return
	}

	b.mu.Lock()
	defer b.mu.Unlock()

	b.trip(b.o.Now())
}

// blame records a failure of c's campaign and creator (b.mu held).
func (b *FailureBudget) blame(c port.CampaignRef, now time.Time) {
	b.gc(now)

	if record(b.campaigns, c.ID, b.o.PerCampaign, b.o.Window, b.o.Cooldown, now) {
		b.o.Log.Warn("claims of a campaign keep failing on chain; not relaying it for a while",
			"campaign", c.ID, "creator", c.Creator, "failures", b.o.PerCampaign, "cooldown", b.o.Cooldown)
	}

	if c.Creator != "" && record(b.creators, c.Creator, b.o.PerCreator, b.o.Window, b.o.Cooldown, now) {
		b.o.Log.Warn("claims of a creator's campaigns keep failing on chain; not relaying them for a while",
			"creator", c.Creator, "failures", b.o.PerCreator, "cooldown", b.o.Cooldown)
	}
}

// record adds a failure of key and blocks it for cooldown once it has
// limit failures within window; it reports whether it did.
func record[K comparable](m map[K]*failures, key K, limit int, window, cooldown time.Duration, now time.Time) bool {
	if limit <= 0 {
		return false
	}

	f := m[key]
	if f == nil {
		f = &failures{}
		m[key] = f
	}

	f.at = append(since(f.at, now.Add(-window)), now)
	if len(f.at) < limit {
		return false
	}

	f.at, f.blocked = nil, now.Add(cooldown)

	return true
}

// trip counts one failed transaction and opens the breaker when the
// failures within BreakerWindow reach BreakerFailures and BreakerRatio of
// the claims that reached a block (b.mu held).
func (b *FailureBudget) trip(now time.Time) {
	if b.o.BreakerFailures <= 0 {
		return
	}

	from := now.Add(-b.o.BreakerWindow)
	b.failed = append(since(b.failed, from), now)
	b.landed = since(b.landed, from)

	failed, total := len(b.failed), len(b.failed)+len(b.landed)
	if failed < b.o.BreakerFailures || float64(failed) < b.o.BreakerRatio*float64(total) {
		return
	}

	b.paused = now.Add(b.o.BreakerPause)
	b.failed, b.landed = nil, nil

	msg := fmt.Sprintf("Coo keeper %s (%s): %d of %d claims failed on chain in the last %s. "+
		"Claims are paused for %s.", b.o.Address, b.o.Label, failed, total, b.o.BreakerWindow, b.o.BreakerPause)
	b.o.Log.Warn(msg)

	if b.o.Alerter != nil {
		// Not on the caller's goroutine: it may be the claim worker.
		go func(a port.Alerter) {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()

			if err := a.Alert(ctx, msg); err != nil {
				b.o.Log.Error("alert webhook failed", "err", err)
			}
		}(b.o.Alerter)
	}
}

// gc drops the campaigns and creators with nothing recent, at most once a
// minute (b.mu held).
func (b *FailureBudget) gc(now time.Time) {
	if now.Sub(b.lastGC) < time.Minute {
		return
	}

	b.lastGC = now
	from := now.Add(-b.o.Window)

	for id, f := range b.campaigns {
		if stale(f, from, now) {
			delete(b.campaigns, id)
		}
	}

	for addr, f := range b.creators {
		if stale(f, from, now) {
			delete(b.creators, addr)
		}
	}
}

// stale reports whether f neither blocks nor holds a failure after from.
func stale(f *failures, from, now time.Time) bool {
	return !now.Before(f.blocked) && (len(f.at) == 0 || !f.at[len(f.at)-1].After(from))
}

// blockedFor is how long f still blocks claims (nil: not at all).
func blockedFor(f *failures, now time.Time) time.Duration {
	if f == nil {
		return 0
	}

	return f.blocked.Sub(now)
}

// since drops the times (ascending) not after from.
func since(at []time.Time, from time.Time) []time.Time {
	i := 0
	for i < len(at) && !at[i].After(from) {
		i++
	}

	return at[i:]
}

// minutes rounds d up to whole minutes for messages ("3 minutes").
func minutes(d time.Duration) string {
	m := int((d + time.Minute - 1) / time.Minute)
	if m == 1 {
		return "1 minute"
	}

	return fmt.Sprintf("%d minutes", m)
}
