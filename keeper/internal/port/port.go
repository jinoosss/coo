// Package port declares what the keeper services need from the outside.
package port

import (
	"context"
	"errors"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
)

// ChainReader reads realm and bank state (vm/qeval, bank/balances).
type ChainReader interface {
	// Campaign returns nil, nil when the campaign does not exist.
	Campaign(ctx context.Context, id uint64) (*domain.Campaign, error)
	// Link returns nil, nil when the key is not registered for the campaign.
	Link(ctx context.Context, campaignID uint64, pubKey string) (*domain.Link, error)
	// HasClaimed reports whether addr already claimed a shared campaign.
	HasClaimed(ctx context.Context, campaignID uint64, addr string) (bool, error)
	// Balance is the ugnot balance of addr.
	Balance(ctx context.Context, addr string) (int64, error)
	// Config reads the realm configuration (coo.ConfigJSON).
	Config(ctx context.Context) (*domain.RealmConfig, error)
}

// ErrFailedOnChain marks a claim error (wrapping its *domain.Error) whose
// transaction reached a block and failed there, or that failed a batch
// that did: the fee was paid for nothing. The submitter reports such
// failures to its ClaimOutcomes itself; the error only tells the caller.
var ErrFailedOnChain = errors.New("claim failed on chain")

// ClaimTx is a broadcast Claim transaction.
type ClaimTx struct {
	Hash   string
	Height int64
	Amount int64 // value returned by coo.Claim
}

// Submitter signs and broadcasts coo.Claim with the keeper key.
type Submitter interface {
	Address() string
	// Claim broadcasts coo.Claim(campaignId, pubKey, recipient, Address(), signature).
	// Definite rejections are returned as *domain.Error, wrapped with
	// ErrFailedOnChain when the claim failed on chain. What happened on
	// chain is reported to the submitter's ClaimOutcomes, whether or not
	// the caller still waits for the result.
	Claim(ctx context.Context, req domain.ClaimRequest, b ClaimBudget) (ClaimTx, error)
}

// ClaimBudget describes one claim to the submitter.
type ClaimBudget struct {
	// TokenGift selects the larger gas limit of GRC20 transfers.
	TokenGift bool
	// Shared: a claim of a shared campaign (one link, many recipients).
	// When it fails on chain the recipient is held back too, not only the
	// link.
	Shared bool
	// Campaign names the claim's campaign and creator in the outcomes the
	// submitter reports (ClaimOutcomes).
	Campaign CampaignRef
	// ClaimEnd is when the campaign stops taking claims (unix seconds; 0:
	// unknown), re-checked when the claim leaves the queue.
	ClaimEnd int64
}

// RelayGate decides, as claims leave the submitter's queue, whether they
// may be sent now. The submitter asks it again for every transaction, so a
// claim that waited in the queue meets the keeper's current state, not the
// one it found when it arrived.
type RelayGate interface {
	// Hold returns a non-nil error (relay_paused, with its reason) while no
	// claim may be sent, for a reason expected to pass soon (the keeper
	// role is missing, the gas price is above the cap): queued claims stay
	// queued, unsent and unanswered, until it clears or their requester
	// gives up, and then get this error.
	Hold() error
	// Admit re-checks one claim as it leaves the queue (the keeper's
	// balance, the failure budget, the campaign's claim end). A non-nil
	// error answers the claim without sending it.
	Admit(b ClaimBudget) error
}

// CampaignRef identifies the campaign (and its creator) a claim belongs to.
type CampaignRef struct {
	ID      uint64
	Creator string
}

// ClaimOutcomes hears what happened on chain to the claims a Submitter
// sent. The submitter calls it from its own worker, whether or not the
// requester is still connected: a client that leaves after its claim went
// out cannot hide a failure it caused.
type ClaimOutcomes interface {
	// Landed: the claim reached a block and succeeded.
	Landed(c CampaignRef)
	// FailedOnChain: the claim's own transaction reached a block and
	// failed there; its fee was paid for nothing.
	FailedOnChain(c CampaignRef)
	// Blamed: the claim failed when re-checked alone right after a batch
	// holding it failed on chain. The fee of that batch is reported once,
	// by BatchReverted.
	Blamed(c CampaignRef)
	// BatchReverted: a transaction of several claims reached a block and
	// failed there (one fee paid for nothing), whoever is to blame.
	BatchReverted()
}

// Alerter delivers operator alerts (e.g. a chat webhook).
type Alerter interface {
	Alert(ctx context.Context, text string) error
}

// CaptchaVerifier checks a human-verification token (Cloudflare Turnstile).
type CaptchaVerifier interface {
	// Verify reports whether token is valid and was issued for cdata, the
	// customer data the widget was rendered with (Turnstile cData).
	Verify(ctx context.Context, token, remoteIP, cdata string) (bool, error)
}

// BlockMeta is the header summary of one block.
type BlockMeta struct {
	Height int64
	Time   time.Time
	NumTxs int
}

// ChainEvent is a realm event (gno chain.Emit) emitted by a transaction.
type ChainEvent struct {
	Height int64
	Time   time.Time
	TxHash string
	Type   string
	Attrs  map[string]string
}

// BlockSource reads blocks for the event indexer.
type BlockSource interface {
	LatestHeight(ctx context.Context) (int64, error)
	// BlockMetas returns metas of heights [from, to], in any order.
	BlockMetas(ctx context.Context, from, to int64) ([]BlockMeta, error)
	// RealmEvents returns the events emitted by pkgPath in successful txs of height.
	RealmEvents(ctx context.Context, height int64, pkgPath string) ([]ChainEvent, error)
}

// RangeEventSource returns the realm events of a whole height range in one
// call (a tx-indexer), instead of scanning block by block.
type RangeEventSource interface {
	LatestHeight(ctx context.Context) (int64, error)
	// RangeEvents returns the events emitted by pkgPath in successful txs of
	// heights [from, done], in chain order, where done <= to: a source that
	// may have cut a large result short returns only the heights it is sure
	// to have in full.
	// It also returns done.
	RangeEvents(ctx context.Context, from, to int64, pkgPath string) ([]ChainEvent, int64, error)
}

// IndexedEvent is a realm event of one campaign as kept by the indexer. Seq
// numbers are assigned in chain order and never reused, so clients can
// resume with ?after=<seq>.
type IndexedEvent struct {
	Seq        uint64
	Height     int64
	Time       time.Time
	TxHash     string
	Type       string
	CampaignID uint64
	Attrs      map[string]string
}

// IndexCursor is where the indexer resumes: the next height to scan and the
// last seq it assigned. The zero cursor means nothing was indexed yet.
type IndexCursor struct {
	Next int64
	Seq  uint64
	// Anchor is an indexed block whose hash tells whether the source still
	// serves the same chain (zero: none recorded).
	Anchor BlockAnchor
}

// BlockAnchor is the hash of one block (hex, lowercase).
type BlockAnchor struct {
	Height int64
	Hash   string
}

// BlockHasher reads the hash of one block (hex, lowercase); "" when the
// source does not have that block.
type BlockHasher interface {
	BlockHash(ctx context.Context, height int64) (string, error)
}

// EventStore keeps the indexed events and the indexer cursor. The events
// and the cursor written by one Append are stored atomically, so a restart
// resumes exactly after the last stored block.
type EventStore interface {
	Cursor() (IndexCursor, error)
	// Append stores evs (their Seq already set, ascending) and moves the
	// cursor to c.
	Append(evs []IndexedEvent, c IndexCursor) error
	// Since returns up to limit events of campaignID with Seq > after, in
	// Seq order (limit <= 0: all).
	Since(campaignID, after uint64, limit int) ([]IndexedEvent, error)
	// Reset drops every event and rewinds the cursor to {0, seq} (the chain
	// was reset; seq keeps growing so clients never skip new events).
	Reset(seq uint64) error
}

// EventPruner is an EventStore that can drop old events (retention).
type EventPruner interface {
	// Prune drops the events whose block time is before cutoff and reports
	// how many it dropped. The cursor and the seq numbering are untouched,
	// and Since simply starts from the oldest event kept.
	Prune(cutoff time.Time) (int, error)
}

// GuardSlot counts the successful shared claims of one client IP for one
// campaign since Start.
type GuardSlot struct {
	Start time.Time
	N     int
}

// GuardStore keeps the shared-link bot checks (used proof-of-work
// challenges, per-IP claim counts) across restarts.
type GuardStore interface {
	// LoadGuard returns everything stored; the caller drops what expired.
	LoadGuard() (used map[string]time.Time, slots map[string]GuardSlot, err error)
	// UseChallenge records a used challenge and the slots it took (none
	// without a per-IP limit), at once.
	UseChallenge(challenge string, exp time.Time, slots map[string]GuardSlot) error
	// PutSlot overwrites one slot (a failed claim gives its slot back).
	PutSlot(key string, slot GuardSlot) error
	// DeleteGuard drops expired challenges and slots.
	DeleteGuard(challenges, slots []string) error
}
