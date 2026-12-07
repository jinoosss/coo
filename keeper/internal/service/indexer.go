package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strconv"
	"sync"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
)

// Event is an indexed realm event of one campaign.
type Event = port.IndexedEvent

// IndexerOptions configure NewIndexer and NewRangeIndexer.
type IndexerOptions struct {
	Realm    string
	Interval time.Duration
	// Backfill is how many recent blocks to scan when the store is empty
	// (a store with a cursor resumes from it instead).
	Backfill int64
	// PerCampaign bounds the events kept per campaign by the default
	// in-memory store.
	PerCampaign int
	// Store keeps the events and the cursor; nil: in memory.
	Store port.EventStore
	// MaxBlocksPerTick bounds catch-up work per poll. A failed scan halves
	// the next poll's range (down to one block) and each success doubles it
	// back, so a range too large for the source still gets through.
	MaxBlocksPerTick int64
	// ResetAfter is how long the source must stay below the indexed height
	// before the store is dropped as an old chain's (default 5m), when no
	// block hash tells: one lagging node or a load balancer flip must not
	// wipe it. A source that reports block hashes (port.BlockHasher) is
	// checked against a recorded block instead: a different hash resets at
	// once, the same hash never does.
	ResetAfter time.Duration
	// AnchorLag is how far behind the indexed height the recorded block is
	// kept (default 64 blocks), so a source lagging by up to that much can
	// still be compared.
	AnchorLag int64
	// Retention drops stored events whose block is older than this, every
	// PruneEvery (default 1h); 0 keeps them forever. Seq numbers, the
	// cursor and chain-reset handling are not affected, and a client
	// resuming from a dropped seq starts at the oldest event kept.
	Retention  time.Duration
	PruneEvery time.Duration
	Log        *slog.Logger
	Now        func() time.Time
}

// Indexer follows new blocks and keeps the Coo realm events in memory,
// grouped by campaign, for GET /v1/campaigns/{id}/events and the SSE stream.
type Indexer struct {
	o      IndexerOptions
	latest func(context.Context) (int64, error)
	// scan indexes heights [from, to] and returns the next height to scan
	// (to+1, or less when the source returned part of the range); on error
	// it may have advanced past the heights it fully indexed.
	scan func(ctx context.Context, from, to int64) (int64, error)
	// hash reads a block hash; nil when the source has none.
	hash func(ctx context.Context, height int64) (string, error)

	store port.EventStore

	// span is the current blocks-per-poll bound; behindSince is when the
	// source was first seen below the cursor (zero: it is not); checked is
	// set once the recorded block was compared after a (re)start. Only Step
	// uses them, and Step is not called concurrently.
	span        int64
	behindSince time.Time
	checked     bool
	lastPrune   time.Time // only Run uses it

	mu     sync.RWMutex
	loaded bool  // cursor read from the store
	next   int64 // next height to scan
	seq    uint64
	anchor port.BlockAnchor
	subs   map[uint64]map[chan Event]struct{}
}

// errNoHeight is returned for a source reporting height 0: a node still
// syncing or a tx-indexer that lost its data, not a chain reset.
var errNoHeight = errors.New("block source reports height 0")

// NewIndexer creates an indexer that scans blocks over the node RPC; call
// Run to start following the chain.
func NewIndexer(src port.BlockSource, o IndexerOptions) *Indexer {
	ix := newIndexer(src.LatestHeight, src, o)
	ix.scan = func(ctx context.Context, from, to int64) (int64, error) {
		return to + 1, ix.scanBlocks(ctx, src, from, to)
	}

	return ix
}

// NewRangeIndexer creates an indexer fed by a range source (tx-indexer): one
// query per poll. Events, backfill and chain-reset handling are the same as
// NewIndexer's.
func NewRangeIndexer(src port.RangeEventSource, o IndexerOptions) *Indexer {
	ix := newIndexer(src.LatestHeight, src, o)
	ix.scan = func(ctx context.Context, from, to int64) (int64, error) {
		evs, done, err := src.RangeEvents(ctx, from, to, ix.o.Realm)
		if err != nil {
			return 0, err // nothing added: the whole range is retried next tick
		}

		if done < from || done > to {
			return 0, fmt.Errorf("event source returned [%d, %d] for [%d, %d]", from, done, from, to)
		}

		return done + 1, ix.add(evs, done+1)
	}

	return ix
}

func newIndexer(latest func(context.Context) (int64, error), src any, o IndexerOptions) *Indexer {
	if o.Interval <= 0 {
		o.Interval = 2 * time.Second
	}

	if o.PerCampaign <= 0 {
		o.PerCampaign = 1000
	}

	if o.MaxBlocksPerTick <= 0 {
		o.MaxBlocksPerTick = 500
	}

	if o.ResetAfter <= 0 {
		o.ResetAfter = 5 * time.Minute
	}

	if o.AnchorLag <= 0 {
		o.AnchorLag = 64
	}

	if o.PruneEvery <= 0 {
		o.PruneEvery = time.Hour
	}

	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}

	if o.Now == nil {
		o.Now = time.Now
	}

	store := o.Store
	if store == nil {
		store = NewMemoryEventStore(o.PerCampaign)
	}

	ix := &Indexer{
		o: o, latest: latest, store: store, span: o.MaxBlocksPerTick, subs: map[uint64]map[chan Event]struct{}{},
	}
	if h, ok := src.(port.BlockHasher); ok {
		ix.hash = h.BlockHash
	}

	return ix
}

// Run polls until ctx is done.
func (ix *Indexer) Run(ctx context.Context) {
	t := time.NewTicker(ix.o.Interval)
	defer t.Stop()

	for {
		if err := ix.Step(ctx); err != nil && ctx.Err() == nil {
			ix.o.Log.Warn("indexer step failed", "err", err)
		}

		if now := ix.o.Now(); ix.o.Retention > 0 && now.Sub(ix.lastPrune) >= ix.o.PruneEvery {
			ix.lastPrune = now

			if n, err := ix.Prune(now); err != nil {
				ix.o.Log.Warn("dropping old events failed", "err", err)
			} else if n > 0 {
				ix.o.Log.Info("dropped events older than the retention", "events", n, "retention", ix.o.Retention)
			}
		}

		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// Step scans the blocks produced since the last step.
func (ix *Indexer) Step(ctx context.Context) error {
	latest, err := ix.latest(ctx)
	if err != nil {
		return err
	}

	if latest <= 0 {
		return errNoHeight
	}

	from, err := ix.start(ctx, latest)
	if err != nil || from > latest {
		return err
	}

	to := min(latest, from+ix.span-1)

	next, err := ix.scan(ctx, from, to)
	if err != nil {
		ix.span = max(1, ix.span/2)

		return err
	}

	if next <= to { // the source cut the range short: ask for less
		ix.span = max(1, next-from)
	} else {
		ix.span = min(ix.o.MaxBlocksPerTick, ix.span*2)
	}

	if err := ix.advance(next); err != nil {
		return err
	}

	return ix.moveAnchor(ctx, next-1)
}

// load reads the cursor from the store on the first call and returns the
// next height and the recorded block.
func (ix *Indexer) load() (int64, port.BlockAnchor, error) {
	ix.mu.Lock()
	defer ix.mu.Unlock()

	if !ix.loaded {
		c, err := ix.store.Cursor()
		if err != nil {
			return 0, port.BlockAnchor{}, fmt.Errorf("event store: %w", err)
		}

		ix.next, ix.seq, ix.anchor, ix.loaded = c.Next, c.Seq, c.Anchor, true
		if c.Next > 0 {
			ix.o.Log.Info("indexer resuming from the event store", "next", c.Next, "seq", c.Seq)
		}
	}

	return ix.next, ix.anchor, nil
}

// start returns the next height to scan: the stored cursor, the backfill
// window on an empty store, or a fresh start when the source serves
// another chain than the one indexed (until that is known, a height above
// latest: nothing to scan).
//
// The source serves another chain when the recorded block's hash differs.
// Without a hash to compare (no recorded block, a source without hashes,
// or one below the recorded block) a source that stays below the cursor
// for ResetAfter counts as a new chain too.
func (ix *Indexer) start(ctx context.Context, latest int64) (int64, error) {
	next, anchor, err := ix.load()
	if err != nil {
		return 0, err
	}

	behind := next > latest+1
	if !behind {
		ix.behindSince = time.Time{}
	}

	if next > 0 && (behind || !ix.checked) {
		if ix.otherChain(ctx, latest, next, anchor, behind) {
			if err := ix.reset(); err != nil {
				return 0, err
			}

			next = 0
		} else if behind {
			return next, nil
		}
	}

	if next == 0 {
		next = max(1, latest-ix.o.Backfill+1)

		ix.mu.Lock()
		ix.next = next
		ix.mu.Unlock()
	}

	return next, nil
}

// otherChain decides whether the source serves another chain than the one
// indexed up to next-1 (see start).
func (ix *Indexer) otherChain(ctx context.Context, latest, next int64, anchor port.BlockAnchor, behind bool) bool {
	if hash := ix.hashAt(ctx, anchor.Height, latest); hash != "" {
		ix.checked = true

		if hash != anchor.Hash {
			ix.o.Log.Warn("block hash changed: the source serves another chain; re-indexing",
				"height", anchor.Height, "indexed", next-1, "latest", latest)

			return true
		}

		if behind && ix.behindSince.IsZero() {
			ix.behindSince = ix.o.Now()
			ix.o.Log.Warn("block source lags behind the indexed height; waiting", "indexed", next-1, "latest", latest)
		}

		return false
	}

	if !behind {
		ix.checked = true

		return false
	}

	now := ix.o.Now()
	if ix.behindSince.IsZero() {
		ix.behindSince = now
		ix.o.Log.Warn("block source is below the indexed height; waiting",
			"indexed", next-1, "latest", latest, "resetAfter", ix.o.ResetAfter)
	}

	if now.Sub(ix.behindSince) < ix.o.ResetAfter {
		return false
	}
	// The chain restarted from a lower height (dev chains, a reset
	// testnet): everything indexed so far belongs to the old chain.
	ix.o.Log.Warn("block source stayed below the indexed height; re-indexing",
		"indexed", next-1, "latest", latest, "since", ix.behindSince)

	return true
}

// hashAt reads the source's hash of block height; "" when it cannot tell
// (no hashes, no recorded block, a block above latest, a failed lookup).
func (ix *Indexer) hashAt(ctx context.Context, height, latest int64) string {
	if ix.hash == nil || height <= 0 || height > latest {
		return ""
	}

	hash, err := ix.hash(ctx, height)
	if err != nil {
		ix.o.Log.Warn("reading an indexed block hash failed", "height", height, "err", err)

		return ""
	}

	return hash
}

// reset drops the indexed events. Seq keeps growing: a client still
// holding an old ?after must not skip the new chain's events.
func (ix *Indexer) reset() error {
	ix.mu.Lock()
	defer ix.mu.Unlock()

	if err := ix.store.Reset(ix.seq); err != nil {
		return fmt.Errorf("event store: %w", err)
	}

	ix.next, ix.anchor = 0, port.BlockAnchor{}
	ix.behindSince, ix.checked = time.Time{}, true

	return nil
}

// moveAnchor records the hash of a block AnchorLag below indexed once the
// recorded one is 2*AnchorLag behind (or missing).
//
// It first reads the recorded block again: a source that went away and came
// back serving another chain, already above the cursor, is never seen
// behind, so this is where a reset while running shows. A changed hash
// resets the index as at startup. Lookup failures are ignored: the next
// step tries again.
func (ix *Indexer) moveAnchor(ctx context.Context, indexed int64) error {
	if ix.hash == nil {
		return nil
	}

	ix.mu.RLock()
	old := ix.anchor
	ix.mu.RUnlock()

	h := max(1, indexed-ix.o.AnchorLag)
	if h <= old.Height || (old.Height > 0 && indexed-old.Height < 2*ix.o.AnchorLag) {
		return nil
	}

	if old.Height > 0 {
		was, err := ix.hash(ctx, old.Height)
		if err != nil || was == "" {
			return nil // cannot tell yet: the next step reads it again
		}

		if was != old.Hash {
			ix.o.Log.Warn("block hash changed: the source serves another chain; re-indexing",
				"height", old.Height, "indexed", indexed)

			return ix.reset()
		}
	}

	hash, err := ix.hash(ctx, h)
	if err != nil || hash == "" {
		return nil // the next step tries again
	}

	ix.mu.Lock()
	defer ix.mu.Unlock()

	anchor := port.BlockAnchor{Height: h, Hash: hash}
	if err := ix.store.Append(nil, port.IndexCursor{Next: ix.next, Seq: ix.seq, Anchor: anchor}); err != nil {
		ix.o.Log.Warn("recording the indexed block hash failed", "err", err)

		return nil
	}

	ix.anchor, ix.checked = anchor, true

	return nil
}

// scanBlocks indexes [from, to] block by block: metas first, then the
// events of the blocks that have transactions.
func (ix *Indexer) scanBlocks(ctx context.Context, src port.BlockSource, from, to int64) error {
	var withTxs []int64

	for lo := from; lo <= to; lo += 20 { // tm2 returns at most 20 metas per call
		hi := min(to, lo+19)

		metas, err := src.BlockMetas(ctx, lo, hi)
		if err != nil {
			return err
		}
		// A pruned or lagging node may leave blocks out: skipping them
		// would drop their events for good.
		if err := checkMetas(metas, lo, hi); err != nil {
			return err
		}

		for _, m := range metas {
			if m.NumTxs > 0 {
				withTxs = append(withTxs, m.Height)
			}
		}
	}

	sort.Slice(withTxs, func(i, j int) bool { return withTxs[i] < withTxs[j] })

	for _, h := range withTxs {
		evs, err := src.RealmEvents(ctx, h, ix.o.Realm)
		if err != nil {
			// Keep what was indexed so far; h is retried next tick.
			return errors.Join(err, ix.advance(h))
		}
		// Heights below h are fully scanned: blocks without txs have no
		// events.
		if err := ix.add(evs, h+1); err != nil {
			return err
		}
	}

	return nil
}

// checkMetas requires exactly one meta per height of [from, to].
func checkMetas(metas []port.BlockMeta, from, to int64) error {
	if int64(len(metas)) != to-from+1 {
		return fmt.Errorf("blockchain [%d, %d]: %d metas, want %d", from, to, len(metas), to-from+1)
	}

	seen := make(map[int64]bool, len(metas))
	for _, m := range metas {
		if m.Height < from || m.Height > to || seen[m.Height] || m.NumTxs < 0 {
			return fmt.Errorf("blockchain [%d, %d]: unexpected meta height=%d txs=%d", from, to, m.Height, m.NumTxs)
		}

		seen[m.Height] = true
	}

	return nil
}

// advance moves the cursor to next when it is ahead.
func (ix *Indexer) advance(next int64) error {
	return ix.add(nil, next)
}

// add numbers the Coo campaign events of evs, stores them with the cursor
// moved to next, and only then publishes them: a failed write leaves the
// cursor, the seq and the subscribers untouched, and the range is scanned
// again.
func (ix *Indexer) add(evs []port.ChainEvent, next int64) error {
	ix.mu.Lock()
	defer ix.mu.Unlock()

	if next <= ix.next && len(evs) == 0 {
		return nil
	}

	seq := ix.seq
	out := make([]Event, 0, len(evs))

	for _, ce := range evs {
		id, err := strconv.ParseUint(ce.Attrs["campaignId"], 10, 64)
		if err != nil || id == 0 {
			continue
		}

		seq++
		out = append(out, Event{
			Seq: seq, Height: ce.Height, Time: ce.Time, TxHash: ce.TxHash, Type: ce.Type, CampaignID: id,
			Attrs: cleanAttrs(ce.Attrs),
		})
	}

	next = max(next, ix.next)
	if err := ix.store.Append(out, port.IndexCursor{Next: next, Seq: seq, Anchor: ix.anchor}); err != nil {
		return fmt.Errorf("event store: %w", err)
	}

	ix.next, ix.seq = next, seq

	for _, e := range out {
		for ch := range ix.subs[e.CampaignID] {
			select {
			case ch <- e:
			default:
				// A slow client would silently miss this event: close its
				// channel instead, so it reconnects and resyncs with ?after.
				delete(ix.subs[e.CampaignID], ch)
				close(ch)
			}
		}

		if len(ix.subs[e.CampaignID]) == 0 {
			delete(ix.subs, e.CampaignID)
		}
	}

	return nil
}

// Prune drops the stored events whose block is older than Retention at now
// (none without a retention, or with a store that cannot drop events).
func (ix *Indexer) Prune(now time.Time) (int, error) {
	p, ok := ix.store.(port.EventPruner)
	if ix.o.Retention <= 0 || !ok {
		return 0, nil
	}

	n, err := p.Prune(now.Add(-ix.o.Retention))
	if err != nil {
		return 0, fmt.Errorf("event store: %w", err)
	}

	return n, nil
}

// Since returns up to limit events of campaignID with Seq > after. A store
// read error is logged and yields no events (clients retry with ?after).
func (ix *Indexer) Since(campaignID, after uint64, limit int) []Event {
	out, err := ix.store.Since(campaignID, after, limit)
	if err != nil {
		ix.o.Log.Warn("reading events failed", "campaign", campaignID, "err", err)

		return nil
	}

	return out
}

// Subscribe streams new events of campaignID until cancel is called. The
// channel is closed if the subscriber falls 64 events behind.
func (ix *Indexer) Subscribe(campaignID uint64) (<-chan Event, func()) {
	ch := make(chan Event, 64)

	ix.mu.Lock()
	if ix.subs[campaignID] == nil {
		ix.subs[campaignID] = map[chan Event]struct{}{}
	}

	ix.subs[campaignID][ch] = struct{}{}
	ix.mu.Unlock()

	var once sync.Once

	return ch, func() {
		once.Do(func() {
			ix.mu.Lock()
			delete(ix.subs[campaignID], ch)

			if len(ix.subs[campaignID]) == 0 {
				delete(ix.subs, campaignID)
			}
			ix.mu.Unlock()
		})
	}
}

// Height is the last scanned height.
func (ix *Indexer) Height() int64 {
	ix.mu.RLock()
	defer ix.mu.RUnlock()

	return ix.next - 1
}

// cleanAttrs drops a message card that is not what the web app writes
// (base64url, "."-padded): the realm stores cards as given, and a creator
// calling it directly could put anything there.
func cleanAttrs(attrs map[string]string) map[string]string {
	card, ok := attrs["card"]
	if !ok || domain.ValidCard(card) {
		return attrs
	}

	clean := make(map[string]string, len(attrs))
	for k, v := range attrs {
		clean[k] = v
	}

	clean["card"] = ""

	return clean
}
