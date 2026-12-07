// Package service implements the keeper use cases: keeper-submitted claims (with
// bot checks for shared links), the balance monitor and the event indexer.
package service

import (
	"context"
	"errors"
	"strconv"
	"sync"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
)

// Options configure the claim service.
type Options struct {
	ChainID string
	Realm   string
	// RealmAddress is the realm's own address: the realm refuses to pay a
	// gift to itself, so such a claim would only fail (and, batched, make
	// the other claims of its transaction wait for a retry).
	RealmAddress string
	// MinClaimFee rejects campaigns whose claim fee (ugnot, paid by the
	// realm to the keeper that submits a claim) is lower: that fee is what
	// pays this keeper back for the claim's gas. 0 accepts any.
	MinClaimFee int64
	// Assets lists the GRC20 tokens whose claims this keeper relays; empty
	// means every asset. Native gifts are always relayed. A gift to an
	// address new to a token makes the keeper pay that address's balance
	// entry (~0.2 GNOT), which the recipient gets back by emptying the
	// balance: an operator lists only tokens that are scarce to their
	// holders (no faucet, no cheap supply).
	Assets []string
	// LookupTTL keeps campaign reads and links not found for this long
	// (<= 0: every claim reads the chain); see lookups.
	LookupTTL time.Duration
	// Failures stops relaying the campaigns (and, briefly, all claims)
	// whose claims keep failing on chain; nil: no limit. It is fed by the
	// submitter (SubmitterOptions.Outcomes), not by this service.
	Failures *FailureBudget
	// Relay says whether this keeper relays claims right now (balance,
	// failure budget, claim end margin, and what the submitter's gate
	// holds); nil builds one from the balance gate and Failures.
	Relay *Relay
	// Now is the clock of the hourly limit of shared claims (nil:
	// time.Now).
	Now func() time.Time
}

// Info is the public keeper configuration (GET /v1/config).
type Info struct {
	ChainID     string
	Realm       string
	Keeper      string
	MinClaimFee int64
	// Assets is nil when every asset is relayed.
	Assets []string
	Shared SharedInfo
}

// BalanceGate reports whether the keeper can currently pay for claims.
type BalanceGate interface {
	// Paused is why claims are refused (domain.ReasonLowBalance or
	// domain.ReasonBalanceUnknown); "" when they are not.
	Paused() string
}

// Claims submits link claims on the recipient's behalf.
type Claims struct {
	opts   Options
	chain  port.ChainReader
	submit port.Submitter
	guard  *SharedGuard // nil: shared campaigns are refused
	relay  *Relay

	assets map[string]bool // nil: every asset
	cache  *lookups        // nil: no cache

	mu       sync.Mutex
	inFlight map[string]struct{}
}

// NewClaims wires the service. guard and balance may be nil; balance is
// used only when opts.Relay is nil.
func NewClaims(
	opts Options, chain port.ChainReader, submit port.Submitter, guard *SharedGuard, balance BalanceGate,
) *Claims {
	var assets map[string]bool

	if opts.Now == nil {
		opts.Now = time.Now
	}

	relay := opts.Relay
	if relay == nil {
		relay = NewRelay(RelayOptions{Balance: balance, Failures: opts.Failures, Now: opts.Now})
	}

	if len(opts.Assets) > 0 {
		assets = map[string]bool{domain.AssetNative: true}
		for _, a := range opts.Assets {
			assets[a] = true
		}
	}

	return &Claims{
		opts: opts, chain: chain, submit: submit, guard: guard, relay: relay, assets: assets,
		cache: newLookups(opts.LookupTTL, nil), inFlight: map[string]struct{}{},
	}
}

// Serves reports whether this keeper relays claims of asset.
func (s *Claims) Serves(asset string) bool {
	return s.assets == nil || s.assets[asset]
}

// Info describes this keeper. Claim links must be signed with
// keeper = Info().Keeper.
func (s *Claims) Info() Info {
	i := Info{
		ChainID: s.opts.ChainID, Realm: s.opts.Realm, Keeper: s.submit.Address(), MinClaimFee: s.opts.MinClaimFee,
	}
	if s.assets != nil {
		i.Assets = append([]string{domain.AssetNative}, s.opts.Assets...)
	}

	if s.guard != nil {
		i.Shared = s.guard.Info()
	}

	return i
}

// Challenge issues a proof-of-work challenge for a shared campaign to a
// client network (see GuardOptions.BindIP).
func (s *Claims) Challenge(campaignID uint64, clientIP string) (Challenge, error) {
	if s.guard == nil {
		return Challenge{}, domain.Errorf(domain.CodeUnauthorized, "this keeper does not gate shared links")
	}

	return s.guard.Issue(campaignID, clientIP), nil
}

// Submit submits one claim. proof is only used for shared campaigns.
func (s *Claims) Submit(
	ctx context.Context, req domain.ClaimRequest, proof domain.ClaimProof,
) (domain.ClaimResult, error) {
	if err := req.Normalize(); err != nil {
		return domain.ClaimResult{}, err
	}

	if err := s.relay.Check(); err != nil {
		return domain.ClaimResult{}, err
	}

	keeper := s.submit.Address()
	if req.Recipient == keeper {
		return domain.ClaimResult{}, domain.Errorf(domain.CodeInvalid, "recipient must not be the keeper")
	}

	if s.opts.RealmAddress != "" && req.Recipient == s.opts.RealmAddress {
		return domain.ClaimResult{}, domain.Errorf(domain.CodeInvalid, "the coo realm cannot receive gifts")
	}

	if !req.Verify(s.opts.ChainID, s.opts.Realm, keeper) {
		return domain.ClaimResult{}, domain.Errorf(domain.CodeBadSignature,
			"signature does not match campaign %d, recipient and keeper %s", req.CampaignID, keeper)
	}

	// A shared claim carries a challenge: check its MAC and proof of work
	// before spending chain queries on it.
	if proof.Challenge != "" && s.guard != nil {
		if _, err := s.guard.Precheck(req.CampaignID, req.Recipient, proof); err != nil {
			return domain.ClaimResult{}, err
		}
	}

	c, err := s.campaign(ctx, req.CampaignID)
	if err != nil {
		return domain.ClaimResult{}, err
	}

	if failErr := s.opts.Failures.CheckCampaign(c); failErr != nil {
		return domain.ClaimResult{}, failErr
	}

	if endErr := s.relay.CheckClaimEnd(c.ClaimEnd); endErr != nil {
		return domain.ClaimResult{}, endErr
	}
	// The shared link's secret is public: anyone can sign a claim with it,
	// so the bot checks come before any further chain query.
	if c.Shared() {
		if gateErr := s.gateShared(ctx, c, req.Recipient, proof); gateErr != nil {
			return domain.ClaimResult{}, gateErr
		}
	}

	l, err := s.link(ctx, req.CampaignID, req.PubKey)
	if err != nil {
		return domain.ClaimResult{}, err
	}

	if l.Revoked {
		return domain.ClaimResult{}, domain.Errorf(domain.CodeInactive, "link was revoked by the campaign creator")
	}

	if c.Mode == domain.ModeSealed {
		if !req.OpensSeal(l.Sealed) {
			return domain.ClaimResult{}, domain.Errorf(domain.CodeBadSignature,
				"amount and salt do not open this link's sealed amount")
		}
	} else {
		req.Amount, req.Salt = 0, ""
	}

	key := strconv.FormatUint(req.CampaignID, 10) + "/" + req.PubKey

	release := func() {}
	if c.Shared() {
		if release, err = s.takeShared(ctx, c, req, proof); err != nil {
			return domain.ClaimResult{}, err
		}

		key = strconv.FormatUint(req.CampaignID, 10) + "/" + req.Recipient
	} else if l.Claimed {
		return domain.ClaimResult{}, domain.Errorf(domain.CodeAlreadyClaimed, "link was already claimed")
	}

	if !s.acquire(key) {
		release()

		return domain.ClaimResult{}, domain.Errorf(domain.CodeInProgress, "this link is being claimed right now")
	}
	defer s.release(key)

	// The submitter reports the on-chain outcome (landed, failed) to the
	// failure budget itself, from its worker, so a requester that leaves
	// before the result cannot keep its failures off the budget.
	budget := port.ClaimBudget{
		TokenGift: c.Asset != "" && c.Asset != domain.AssetNative, Shared: c.Shared(),
		Campaign: port.CampaignRef{ID: c.ID, Creator: c.Creator}, ClaimEnd: c.ClaimEnd,
	}

	tx, err := s.submit.Claim(ctx, req, budget)
	if err != nil {
		var de *domain.Error
		if errors.As(err, &de) {
			// Definitely not on chain (rejected in simulation or by the
			// chain): give the per-IP slot back. When the outcome is unknown
			// (timeout, client gone) the slot stays used.
			release()

			return domain.ClaimResult{}, de
		}

		if ctx.Err() != nil {
			return domain.ClaimResult{}, domain.Errorf(domain.CodeUnavailable, "request cancelled: %v", ctx.Err())
		}

		return domain.ClaimResult{}, domain.Errorf(domain.CodeChain, "%s", domain.Redact(err.Error()))
	}

	amount := tx.Amount
	if amount == 0 { // tx data not parsed: the link's amount (sealed: the opened one)
		amount = max(l.Amount, req.Amount)
	}

	return domain.ClaimResult{
		TxHash: tx.Hash, Height: tx.Height, Asset: c.Asset, Amount: amount, Recipient: req.Recipient,
	}, nil
}

// campaign reads the campaign and checks that this keeper relays its
// claims.
func (s *Claims) campaign(ctx context.Context, id uint64) (*domain.Campaign, error) {
	c, cached := s.cache.campaign(id)
	if !cached {
		var err error
		if c, err = s.chain.Campaign(ctx, id); err != nil {
			return nil, unavailable(err)
		}

		s.cache.putCampaign(id, c)
	}

	if c == nil {
		return nil, domain.Errorf(domain.CodeNotFound, "campaign %d", id)
	}

	if c.Status != domain.StatusActive {
		return nil, domain.Errorf(domain.CodeInactive, "campaign is %s", c.Status)
	}

	if !s.Serves(c.Asset) {
		return nil, domain.Errorf(domain.CodeAssetNotServed,
			"this keeper does not relay %s gifts; claim with your own wallet instead", c.Asset)
	}

	if c.ClaimFee < s.opts.MinClaimFee {
		return nil, domain.Errorf(domain.CodeFeeTooLow,
			"this campaign pays %d ugnot per claim, below the %d ugnot this keeper needs to repay its gas; "+
				"claim with your own wallet instead", c.ClaimFee, s.opts.MinClaimFee)
	}

	return c, nil
}

// link reads a registered link; a link not registered is a not_found error
// (remembered for a few seconds, see lookups).
func (s *Claims) link(ctx context.Context, campaignID uint64, pubKey string) (*domain.Link, error) {
	key := strconv.FormatUint(campaignID, 10) + "/" + pubKey
	notFound := domain.Errorf(domain.CodeNotFound, "link is not registered for campaign %d", campaignID)

	if s.cache.noLink(key) {
		return nil, notFound
	}

	l, err := s.chain.Link(ctx, campaignID, pubKey)
	if err != nil {
		return nil, unavailable(err)
	}

	if l == nil {
		s.cache.putNoLink(key)

		return nil, notFound
	}

	return l, nil
}

// gateShared runs the checks of a shared claim that need no link query:
// this keeper gates the campaign, gifts are left, the hourly limit of the
// campaign is not reached, and the challenge (already prechecked) and the
// human verification pass. The challenge is used up before the human
// verification, so it buys one Turnstile check at most.
func (s *Claims) gateShared(ctx context.Context, c *domain.Campaign, recipient string, proof domain.ClaimProof) error {
	if s.guard == nil || c.Gatekeeper != s.submit.Address() {
		return domain.Errorf(domain.CodeUnauthorized, "this keeper is not the gatekeeper of campaign %d", c.ID)
	}

	if c.Claimed >= c.MaxClaims {
		return domain.Errorf(domain.CodeAlreadyClaimed, "all gifts of this shared link are taken")
	}

	if proof.Challenge == "" {
		return domain.Errorf(domain.CodeChallenge, "a shared link claim needs a challenge (GET /v1/challenge)")
	}

	// Before the challenge, the human verification and the per-IP slot: a
	// claim the realm would refuse spends none of them.
	if err := s.checkWindow(ctx, c); err != nil {
		return err
	}

	if err := s.guard.Use(c.ID, recipient, proof); err != nil {
		return err
	}

	return s.guard.Human(ctx, proof)
}

// checkWindow refuses a shared claim with rate_limited when the campaign
// already took the realm's hourly limit of claims (sharedClaimsPerHour) in
// its current window. The campaign read may be a few seconds old: a window
// seen full stays full until it ends, and one seen open is still checked
// by the simulation.
func (s *Claims) checkWindow(ctx context.Context, c *domain.Campaign) error {
	now := s.opts.Now().Unix()
	if c.WindowClaimsAt(now) == 0 {
		return nil
	}

	cfg, err := s.config(ctx)
	if err != nil {
		return err
	}

	return c.CheckClaimWindow(now, cfg.SharedClaimsPerHour)
}

// config reads the realm configuration (cached like campaign reads).
func (s *Claims) config(ctx context.Context) (*domain.RealmConfig, error) {
	if cfg := s.cache.config(); cfg != nil {
		return cfg, nil
	}

	cfg, err := s.chain.Config(ctx)
	if err == nil && cfg == nil {
		err = errors.New("empty ConfigJSON")
	}

	if err != nil {
		return nil, unavailable(err)
	}

	s.cache.putConfig(cfg)

	return cfg, nil
}

// takeShared checks that the recipient has not claimed yet and takes a
// per-IP slot (gateShared used the challenge up). On success it returns a
// func that gives the slot back if the claim fails.
func (s *Claims) takeShared(
	ctx context.Context, c *domain.Campaign, req domain.ClaimRequest, proof domain.ClaimProof,
) (func(), error) {
	claimed, err := s.chain.HasClaimed(ctx, c.ID, req.Recipient)
	if err != nil {
		return nil, unavailable(err)
	}

	if claimed {
		return nil, domain.Errorf(domain.CodeAlreadyClaimed, "this address already claimed")
	}

	return s.guard.Take(c.ID, proof)
}

func (s *Claims) acquire(key string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()

	if _, busy := s.inFlight[key]; busy {
		return false
	}

	s.inFlight[key] = struct{}{}

	return true
}

func (s *Claims) release(key string) {
	s.mu.Lock()
	delete(s.inFlight, key)
	s.mu.Unlock()
}

func unavailable(err error) error {
	return domain.Errorf(domain.CodeUnavailable, "chain query failed: %s", domain.Redact(err.Error()))
}
