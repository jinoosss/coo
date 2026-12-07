package service

import (
	"context"
	"errors"
	"math/big"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
)

// Admit runs, as a claim leaves the queue, the checks a new claim met on
// arrival: the balance, the breaker, its campaign's failure budget and the
// claim end margin.
func TestRelay_AdmitRechecksTheBudgets(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	clock := func() time.Time { return now }
	budget := port.ClaimBudget{Campaign: port.CampaignRef{ID: 1, Creator: "g1alice"}, ClaimEnd: now.Unix() + 3600}

	failures := NewFailureBudget(FailureOptions{PerCampaign: 1, Now: clock})
	r := NewRelay(RelayOptions{Failures: failures, ClaimEndMargin: 30 * time.Second, Now: clock})

	if err := r.Admit(budget); err != nil {
		t.Fatalf("fresh: %v", err)
	}

	// The claim end came within the margin while the claim waited.
	late := budget
	late.ClaimEnd = now.Unix() + 20

	if err := r.Admit(late); domain.CodeOf(err) != domain.CodeInactive {
		t.Fatalf("claim end: %v", err)
	}

	// Another claim of the campaign failed on chain while it waited.
	failures.FailedOnChain(budget.Campaign)

	if err := r.Admit(budget); domain.CodeOf(err) != domain.CodeRelayPaused || reasonOf(err) != domain.ReasonPaused {
		t.Fatalf("campaign budget: %v", err)
	}

	other := port.ClaimBudget{Campaign: port.CampaignRef{ID: 2, Creator: "g1bob"}}
	if err := r.Admit(other); err != nil {
		t.Fatalf("another campaign: %v", err)
	}

	// The balance ran low while it waited.
	r = NewRelay(RelayOptions{Balance: lowBalance(true), Now: clock})

	if err := r.Admit(other); domain.CodeOf(err) != domain.CodeRelayPaused || reasonOf(err) != domain.ReasonLowBalance {
		t.Fatalf("low balance: %v", err)
	}
}

// fakeRoles answers IsKeeper from has, or fails with err.
type fakeRoles struct {
	mu    sync.Mutex
	has   bool
	err   error
	calls int
}

func (f *fakeRoles) IsKeeper(context.Context, string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	f.calls++

	return f.has, f.err
}

func (f *fakeRoles) set(has bool, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	f.has, f.err = has, err
}

// textAlerter passes each alert on c.
type textAlerter struct{ c chan string }

func (a *textAlerter) Alert(_ context.Context, text string) error {
	a.c <- text

	return nil
}

// fakeGas answers GasPrice with price (ugnot per 1000 gas), or fails.
type fakeGas struct {
	mu    sync.Mutex
	price *big.Rat
	err   error
}

func (f *fakeGas) GasPrice(context.Context) (*big.Rat, error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	return f.price, f.err
}

func (f *fakeGas) set(price string) {
	f.mu.Lock()
	defer f.mu.Unlock()

	f.price, _ = new(big.Rat).SetString(price)
}

// Without the keeper role the relay holds every claim, new ones refused
// with no_keeper_role; the loss and the return are logged and alerted, and
// the return wakes the queue. A failed check keeps the last answer.
func TestRelay_KeeperRole(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	roles := &fakeRoles{has: true}
	alerts := &textAlerter{c: make(chan string, 4)}
	r := NewRelay(RelayOptions{
		Address: keeperAddr, Roles: roles, Alerter: alerts, Label: "test-1", Now: func() time.Time { return now },
	})

	var woken atomic.Int32

	r.OnClear(func() { woken.Add(1) })

	// Before any answer nothing is held.
	if st := r.Status(); !st.Ready || st.KeeperRole || !st.RoleCheckedAt.IsZero() {
		t.Fatalf("before the first check: %+v", st)
	}

	r.CheckRole(context.Background())

	if st := r.Status(); !st.Ready || !st.KeeperRole || !st.RoleCheckedAt.Equal(now) || r.Hold() != nil {
		t.Fatalf("with the role: %+v", st)
	}

	roles.set(false, nil)
	r.CheckRole(context.Background())

	if got := <-alerts.c; !strings.Contains(got, "does not hold the keeper role") {
		t.Fatalf("alert: %q", got)
	}

	for name, err := range map[string]error{"hold": r.Hold(), "check": r.Check(), "admit": r.Admit(port.ClaimBudget{})} {
		if domain.CodeOf(err) != domain.CodeRelayPaused || reasonOf(err) != domain.ReasonNoKeeperRole {
			t.Fatalf("%s: %v", name, err)
		}
	}

	if st := r.Status(); st.Ready || st.Reason != domain.ReasonNoKeeperRole || st.KeeperRole {
		t.Fatalf("without the role: %+v", st)
	}

	// A check that cannot reach the chain changes nothing, and a second
	// answer without the role does not alert again.
	roles.set(true, errors.New("rpc down"))
	r.CheckRole(context.Background())
	roles.set(false, nil)
	r.CheckRole(context.Background())

	if r.Hold() == nil || woken.Load() != 0 {
		t.Fatalf("hold %v, woken %d", r.Hold(), woken.Load())
	}

	roles.set(true, nil)
	r.CheckRole(context.Background())

	if got := <-alerts.c; !strings.Contains(got, "holds the keeper role again") {
		t.Fatalf("alert: %q", got)
	}

	if r.Hold() != nil || !r.Status().Ready || woken.Load() != 1 {
		t.Fatalf("after the role came back: hold %v, woken %d", r.Hold(), woken.Load())
	}

	select {
	case got := <-alerts.c:
		t.Fatalf("extra alert %q", got)
	default:
	}
}

// Run checks the role every RoleInterval.
func TestRelay_RunPollsTheRole(t *testing.T) {
	roles := &fakeRoles{has: false}
	r := NewRelay(RelayOptions{Address: keeperAddr, Roles: roles, RoleInterval: 5 * time.Millisecond})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})

	go func() {
		r.Run(ctx)
		close(done)
	}()

	waitUntil(t, "the role check", func() bool { return r.Status().Reason == domain.ReasonNoKeeperRole })

	roles.set(true, nil)
	waitUntil(t, "the role to come back", func() bool { return r.Status().Ready })

	cancel()
	<-done
}

// Above the gas price cap the relay holds every claim, new ones refused
// with gas_price_high; at or below it, or with no cap, nothing is held.
func TestRelay_GasPriceGate(t *testing.T) {
	gas := &fakeGas{}
	r := NewRelay(RelayOptions{Gas: gas, MaxGasPrice: big.NewRat(5, 1)})

	var woken atomic.Int32

	r.OnClear(func() { woken.Add(1) })

	gas.set("5")
	r.CheckGas(context.Background())

	if st := r.Status(); !st.Ready || Decimal(st.GasPrice) != "5" || Decimal(st.MaxGasPrice) != "5" ||
		st.GasCheckedAt.IsZero() {
		t.Fatalf("at the cap: %+v", st)
	}

	gas.set("5.5")
	r.CheckGas(context.Background())

	for name, err := range map[string]error{"hold": r.Hold(), "check": r.Check()} {
		if domain.CodeOf(err) != domain.CodeRelayPaused || reasonOf(err) != domain.ReasonGasPriceHigh ||
			!strings.Contains(err.Error(), "5.5 ugnot per 1000 gas") {
			t.Fatalf("%s: %v", name, err)
		}
	}

	if st := r.Status(); st.Ready || st.Reason != domain.ReasonGasPriceHigh {
		t.Fatalf("above the cap: %+v", st)
	}

	// A failed read keeps the last price.
	gas.mu.Lock()
	gas.err = errors.New("rpc down")
	gas.mu.Unlock()
	r.CheckGas(context.Background())

	if r.Hold() == nil {
		t.Fatal("a failed read cleared the hold")
	}

	gas.mu.Lock()
	gas.err = nil
	gas.mu.Unlock()
	gas.set("1/2")
	r.CheckGas(context.Background())

	if r.Hold() != nil || woken.Load() != 1 || Decimal(r.Status().GasPrice) != "0.5" {
		t.Fatalf("back under the cap: %v, woken %d", r.Hold(), woken.Load())
	}

	// No cap: any price.
	free := NewRelay(RelayOptions{Gas: gas})
	gas.set("1000")
	free.CheckGas(context.Background())

	if st := free.Status(); !st.Ready || st.MaxGasPrice != nil || Decimal(st.MaxGasPrice) != "0" {
		t.Fatalf("no cap: %+v", st)
	}
}

// The status names one reason: the role first, then the gas price, the
// balance and the breaker.
func TestRelay_StatusReasonOrder(t *testing.T) {
	roles, gas := &fakeRoles{has: false}, &fakeGas{}
	failures := NewFailureBudget(FailureOptions{BreakerFailures: 1, BreakerRatio: 1})
	r := NewRelay(RelayOptions{
		Roles: roles, Gas: gas, MaxGasPrice: big.NewRat(1, 1), Balance: lowBalance(true), Failures: failures,
	})

	failures.BatchReverted()
	gas.set("2")
	r.CheckGas(context.Background())
	r.CheckRole(context.Background())

	steps := []struct {
		reason string
		next   func()
	}{
		{domain.ReasonNoKeeperRole, func() { roles.set(true, nil); r.CheckRole(context.Background()) }},
		{domain.ReasonGasPriceHigh, func() { gas.set("1"); r.CheckGas(context.Background()) }},
		{domain.ReasonLowBalance, func() { r.o.Balance = nil }},
		{domain.ReasonPaused, func() { r.o.Failures = nil }},
		{"", nil},
	}
	for _, s := range steps {
		if st := r.Status(); st.Reason != s.reason || st.Ready != (s.reason == "") {
			t.Fatalf("want %q: %+v", s.reason, st)
		}

		if s.next != nil {
			s.next()
		}
	}
}

func TestDecimal(t *testing.T) {
	for in, want := range map[string]string{"5": "5", "5/2": "2.5", "1/1000": "0.001", "1/3": "0.333333", "0": "0"} {
		r, _ := new(big.Rat).SetString(in)
		if got := Decimal(r); got != want {
			t.Errorf("%s: %q, want %q", in, got, want)
		}
	}

	if Decimal(nil) != "0" {
		t.Error("nil")
	}
}

// waitUntil polls cond until it holds.
func waitUntil(t *testing.T, what string, cond func() bool) {
	t.Helper()

	for deadline := time.Now().Add(5 * time.Second); !cond(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
	}
}

// The open breaker refuses every claim, new or queued, with reason paused.
func TestRelay_BreakerPausesEveryClaim(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	failures := NewFailureBudget(FailureOptions{
		BreakerFailures: 1, BreakerRatio: 1, Now: func() time.Time { return now },
	})
	r := NewRelay(RelayOptions{Failures: failures, Now: func() time.Time { return now }})

	if failures.Paused() || r.Check() != nil {
		t.Fatal("paused before any failure")
	}

	failures.BatchReverted()

	if !failures.Paused() {
		t.Fatal("the breaker did not open")
	}

	for name, err := range map[string]error{"new": r.Check(), "queued": r.Admit(port.ClaimBudget{})} {
		if domain.CodeOf(err) != domain.CodeRelayPaused || reasonOf(err) != domain.ReasonPaused {
			t.Fatalf("%s: %v", name, err)
		}
	}
}
