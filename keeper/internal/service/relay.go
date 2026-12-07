package service

import (
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
)

// Relay decides whether this keeper relays claims right now. New claims
// ask it on arrival (Check); the submitter asks it again as each claim
// leaves the queue (port.RelayGate), so a claim that waited meets the
// keeper's current state.
//
// A nil dependency checks nothing.
type Relay struct {
	o RelayOptions
}

var _ port.RelayGate = (*Relay)(nil)

// RelayOptions configure NewRelay.
type RelayOptions struct {
	// Balance refuses claims while the keeper balance is low.
	Balance BalanceGate
	// Failures refuses claims while the breaker is open, and those of
	// campaigns and creators whose claims failed on chain too often.
	Failures *FailureBudget
	// ClaimEndMargin refuses the claims of a campaign that stops taking
	// claims within this margin: they could pass simulation and still reach
	// a block after the end.
	ClaimEndMargin time.Duration
	Now            func() time.Time
}

// NewRelay applies the defaults.
func NewRelay(o RelayOptions) *Relay {
	if o.Now == nil {
		o.Now = time.Now
	}

	o.ClaimEndMargin = max(o.ClaimEndMargin, 0)

	return &Relay{o: o}
}

// Check refuses a new claim while this keeper relays none (relay_paused,
// with its reason).
func (r *Relay) Check() error {
	if r.o.Balance != nil && r.o.Balance.Low() {
		return domain.RelayPaused(domain.ReasonLowBalance,
			"the keeper is out of gas money right now; try again later or claim with your own wallet")
	}

	return r.o.Failures.CheckRelay()
}

// CheckClaimEnd refuses a claim of a campaign that stops taking claims
// (claimEnd, unix seconds) within the margin.
func (r *Relay) CheckClaimEnd(claimEnd int64) error {
	return domain.CheckClaimEnd(claimEnd, r.o.Now(), r.o.ClaimEndMargin)
}

// Hold implements port.RelayGate: queued claims wait while it fails.
func (r *Relay) Hold() error { return nil }

// Admit implements port.RelayGate: the checks of a new claim that do not
// read the chain, run again as the claim leaves the queue.
func (r *Relay) Admit(b port.ClaimBudget) error {
	if err := r.Check(); err != nil {
		return err
	}

	if err := r.o.Failures.CheckRef(b.Campaign, b.Shared); err != nil {
		return err
	}

	return r.CheckClaimEnd(b.ClaimEnd)
}
