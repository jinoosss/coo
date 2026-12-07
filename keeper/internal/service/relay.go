package service

import (
	"context"
	"fmt"
	"log/slog"
	"math/big"
	"strings"
	"sync"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
)

// Relay decides whether this keeper relays claims right now. New claims
// ask it on arrival (Check); the submitter asks it again as each claim
// leaves the queue (port.RelayGate), so a claim that waited meets the
// keeper's current state.
//
// Two conditions hold the queue instead of failing the claims in it, since
// they usually pass within a claim's timeout: the keeper account lacks the
// keeper role (polled every RoleInterval), or the chain gas price is above
// MaxGasPrice (polled every GasInterval). The others (a low or unreadable
// balance, the failure breaker, a campaign's failure budget, its claim
// end) answer the claim at once.
//
// A nil dependency checks nothing. A check that cannot reach the chain
// keeps the last answer; before the first answer nothing is held.
type Relay struct {
	o RelayOptions

	mu      sync.Mutex
	role    bool      // the last role check found the role
	roleAt  time.Time // zero: no role check answered yet
	gas     *big.Rat  // last gas price read, ugnot per 1000 gas; nil: none
	gasAt   time.Time
	onClear []func()
}

var _ port.RelayGate = (*Relay)(nil)

// KeeperRoles reads whether an account holds the keeper role.
type KeeperRoles interface {
	IsKeeper(ctx context.Context, addr string) (bool, error)
}

// GasPrices reads the chain gas price, in ugnot per 1000 gas.
type GasPrices interface {
	GasPrice(ctx context.Context) (*big.Rat, error)
}

// RelayOptions configure NewRelay.
type RelayOptions struct {
	// Address is the keeper account whose role is checked.
	Address string
	// Roles checks the keeper role every RoleInterval (default 60s); nil:
	// never.
	Roles        KeeperRoles
	RoleInterval time.Duration
	// Gas reads the chain gas price every GasInterval (default 10s); nil:
	// never. Above MaxGasPrice (ugnot per 1000 gas; nil: no cap) claims
	// wait.
	Gas         GasPrices
	GasInterval time.Duration
	MaxGasPrice *big.Rat
	// Balance refuses claims while the keeper balance is low or unreadable.
	Balance BalanceGate
	// Failures refuses claims while the breaker is open, and those of
	// campaigns and creators whose claims failed on chain too often.
	Failures *FailureBudget
	// ClaimEndMargin refuses the claims of a campaign that stops taking
	// claims within this margin: they could pass simulation and still reach
	// a block after the end.
	ClaimEndMargin time.Duration

	Alerter port.Alerter // optional: told when the keeper role is lost or back
	Label   string       // e.g. chain id, shown in alerts
	Log     *slog.Logger
	Now     func() time.Time
}

// RelayStatus is whether this keeper relays claims right now (GET
// /v1/status).
type RelayStatus struct {
	Ready bool
	// Reason is why it does not ("" when Ready): one of domain.Reason*.
	Reason string
	// KeeperRole is the last answer of the role check (false before the
	// first), RoleCheckedAt when it came (zero: none yet).
	KeeperRole    bool
	RoleCheckedAt time.Time
	// GasPrice is the last chain gas price read (nil: none yet) and
	// MaxGasPrice the cap (nil: none), in ugnot per 1000 gas.
	GasPrice     *big.Rat
	MaxGasPrice  *big.Rat
	GasCheckedAt time.Time
}

// NewRelay applies the defaults.
func NewRelay(o RelayOptions) *Relay {
	if o.Now == nil {
		o.Now = time.Now
	}

	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}

	if o.RoleInterval <= 0 {
		o.RoleInterval = time.Minute
	}

	if o.GasInterval <= 0 {
		o.GasInterval = 10 * time.Second
	}

	o.ClaimEndMargin = max(o.ClaimEndMargin, 0)

	return &Relay{o: o}
}

// OnClear registers f, called whenever the relay stops holding claims (to
// wake the submitter).
func (r *Relay) OnClear(f func()) {
	r.mu.Lock()
	defer r.mu.Unlock()

	r.onClear = append(r.onClear, f)
}

// Run polls the keeper role and the gas price until ctx ends. Their first
// check is the caller's (CheckRole, CheckGas): Run waits one interval.
func (r *Relay) Run(ctx context.Context) {
	var wg sync.WaitGroup

	if r.o.Roles != nil {
		wg.Go(func() { every(ctx, r.o.RoleInterval, func() { r.CheckRole(ctx) }) })
	}

	if r.o.Gas != nil {
		wg.Go(func() { every(ctx, r.o.GasInterval, func() { r.CheckGas(ctx) }) })
	}

	wg.Wait()
}

// every runs f every d until ctx ends.
func every(ctx context.Context, d time.Duration, f func()) {
	t := time.NewTicker(d)
	defer t.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			f()
		}
	}
}

// CheckRole asks the realm once whether the keeper account holds the
// keeper role. Without it the realm pays the keeper no claim fee and
// refuses it as a gatekeeper, so claims wait until it is granted again.
// Changes are logged and alerted.
func (r *Relay) CheckRole(ctx context.Context) {
	if r.o.Roles == nil {
		return
	}

	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	has, err := r.o.Roles.IsKeeper(ctx, r.o.Address)
	if err != nil {
		r.o.Log.Warn("could not check the keeper role of this account", "keeper", r.o.Address,
			"err", domain.Redact(err.Error()))

		return
	}

	var msg string

	cleared := r.update(func() {
		first, had := r.roleAt.IsZero(), r.role
		r.role, r.roleAt = has, r.o.Now()

		switch {
		case !has && (first || had):
			msg = fmt.Sprintf("Coo keeper %s (%s) does not hold the keeper role: claims are not relayed "+
				"until it is granted again.", r.o.Address, r.o.Label)
		case has && !first && !had:
			msg = fmt.Sprintf("Coo keeper %s (%s) holds the keeper role again. Claims resumed.",
				r.o.Address, r.o.Label)
		case has && first:
			r.o.Log.Info("this account holds the keeper role", "keeper", r.o.Address)
		}
	})

	if msg != "" {
		r.o.Log.Warn(msg)
		r.alert(ctx, msg)
	}

	r.cleared(cleared)
}

// CheckGas reads the chain gas price once. Above MaxGasPrice claims wait
// until it drops; changes are logged.
func (r *Relay) CheckGas(ctx context.Context) {
	if r.o.Gas == nil {
		return
	}

	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	price, err := r.o.Gas.GasPrice(ctx)
	if err != nil || price == nil {
		r.o.Log.Warn("could not read the chain gas price", "err", errText(err))

		return
	}

	cleared := r.update(func() {
		wasHigh := r.gasHigh()
		r.gas, r.gasAt = price, r.o.Now()

		switch high := r.gasHigh(); {
		case high && !wasHigh:
			r.o.Log.Warn("the chain gas price is above this keeper's limit; claims wait until it drops",
				"gasPrice", Decimal(price), "maxGasPrice", Decimal(r.o.MaxGasPrice))
		case !high && wasHigh:
			r.o.Log.Info("the chain gas price is back within this keeper's limit; claims resumed",
				"gasPrice", Decimal(price), "maxGasPrice", Decimal(r.o.MaxGasPrice))
		}
	})

	r.cleared(cleared)
}

// update applies change under r.mu and reports the callbacks to run when
// it cleared the hold.
func (r *Relay) update(change func()) []func() {
	r.mu.Lock()
	defer r.mu.Unlock()

	before, _ := r.holdLocked()

	change()

	if after, _ := r.holdLocked(); before == "" || after != "" {
		return nil
	}

	return append([]func(){}, r.onClear...)
}

// cleared runs the callbacks of a hold that cleared.
func (r *Relay) cleared(fs []func()) {
	for _, f := range fs {
		f()
	}
}

// gasHigh reports whether the last gas price is above the cap (r.mu held).
func (r *Relay) gasHigh() bool {
	return r.o.MaxGasPrice != nil && r.gas != nil && r.gas.Cmp(r.o.MaxGasPrice) > 0
}

// holdLocked is why claims wait, and the message (r.mu held); "" when
// they do not.
func (r *Relay) holdLocked() (string, string) {
	switch {
	case !r.roleAt.IsZero() && !r.role:
		return domain.ReasonNoKeeperRole, "this keeper's account does not hold the keeper role right now, so it " +
			"relays no claims; claim with your own wallet or try again later"
	case r.gasHigh():
		return domain.ReasonGasPriceHigh, fmt.Sprintf("the chain gas price (%s ugnot per 1000 gas) is above this "+
			"keeper's limit (%s), so claims wait until it drops; claim with your own wallet or try again later",
			Decimal(r.gas), Decimal(r.o.MaxGasPrice))
	}

	return "", ""
}

// Hold implements port.RelayGate: queued claims wait while the keeper
// role is missing or the gas price is above the cap.
func (r *Relay) Hold() error {
	r.mu.Lock()
	reason, msg := r.holdLocked()
	r.mu.Unlock()

	if reason == "" {
		return nil
	}

	return domain.RelayPaused(reason, "%s", msg)
}

// Check refuses a new claim while this keeper relays none (relay_paused,
// with its reason).
func (r *Relay) Check() error {
	if err := r.Hold(); err != nil {
		return err
	}

	switch r.balancePaused() {
	case domain.ReasonLowBalance:
		return domain.RelayPaused(domain.ReasonLowBalance,
			"the keeper is out of gas money right now; try again later or claim with your own wallet")
	case domain.ReasonBalanceUnknown:
		return domain.RelayPaused(domain.ReasonBalanceUnknown,
			"the keeper cannot read its balance right now, so it relays no claims; try again later or "+
				"claim with your own wallet")
	}

	return r.o.Failures.CheckRelay()
}

// balancePaused is why the balance gate refuses claims ("" when it does
// not, or without one).
func (r *Relay) balancePaused() string {
	if r.o.Balance == nil {
		return ""
	}

	return r.o.Balance.Paused()
}

// CheckClaimEnd refuses a claim of a campaign that stops taking claims
// (claimEnd, unix seconds) within the margin.
func (r *Relay) CheckClaimEnd(claimEnd int64) error {
	return domain.CheckClaimEnd(claimEnd, r.o.Now(), r.o.ClaimEndMargin)
}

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

// Status reports whether claims are relayed now, and why not.
func (r *Relay) Status() RelayStatus {
	r.mu.Lock()
	reason, _ := r.holdLocked()
	st := RelayStatus{
		KeeperRole: r.role, RoleCheckedAt: r.roleAt, GasPrice: r.gas, MaxGasPrice: r.o.MaxGasPrice, GasCheckedAt: r.gasAt,
	}
	r.mu.Unlock()

	switch {
	case reason != "":
	case r.balancePaused() != "":
		reason = r.balancePaused()
	case r.o.Failures.Paused():
		reason = domain.ReasonPaused
	}

	st.Ready, st.Reason = reason == "", reason

	return st
}

// alert sends msg to the alerter, if any.
func (r *Relay) alert(ctx context.Context, msg string) {
	if r.o.Alerter == nil {
		return
	}

	if err := r.o.Alerter.Alert(ctx, msg); err != nil {
		r.o.Log.Error("alert webhook failed", "err", err)
	}
}

// Decimal writes a ugnot-per-1000-gas price as a decimal string, at most
// six decimals and no trailing zeros ("2.5", "0.001"); "0" for nil.
func Decimal(r *big.Rat) string {
	if r == nil {
		return "0"
	}

	s := r.FloatString(6)
	if strings.Contains(s, ".") {
		s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	}

	if s == "-0" {
		s = "0"
	}

	return s
}

// errText is a failed gas price read as a log value, redacted (nil err:
// the read returned no price).
func errText(err error) string {
	if err == nil {
		return "no price"
	}

	return domain.Redact(err.Error())
}
