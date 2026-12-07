package service

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
)

type fakeAlerter struct{ msgs []string }

func (f *fakeAlerter) Alert(_ context.Context, text string) error {
	f.msgs = append(f.msgs, text)

	return nil
}

func TestBalanceMonitor_TransitionsAndAlerts(t *testing.T) {
	chain := &fakeChain{balance: 5_000_000}
	al := &fakeAlerter{}
	now := time.Unix(1_800_000_000, 0)
	m := NewBalanceMonitor(chain, MonitorOptions{
		Address: keeperAddr, MinBalance: 1_000_000, Alerter: al, Label: "dev",
		Realert: time.Hour, Now: func() time.Time { return now },
	})

	if st := m.Check(context.Background()); st.Low || !st.Known || st.Balance != 5_000_000 || len(al.msgs) != 0 {
		t.Fatalf("%+v %v", st, al.msgs)
	}

	chain.balance = 999_999

	m.Check(context.Background())

	if m.Paused() != domain.ReasonLowBalance || len(al.msgs) != 1 || !strings.Contains(al.msgs[0], "0.999999 GNOT") {
		t.Fatalf("low: %v", al.msgs)
	}

	m.Check(context.Background()) // still low, no repeat within Realert

	if len(al.msgs) != 1 {
		t.Fatalf("repeated: %v", al.msgs)
	}

	now = now.Add(2 * time.Hour)

	m.Check(context.Background())

	if len(al.msgs) != 2 {
		t.Fatalf("realert: %v", al.msgs)
	}
	// RPC errors keep the last known state.
	chain.err = errors.New("down")

	if st := m.Check(context.Background()); !st.Low || st.Err == "" {
		t.Fatalf("%+v", st)
	}

	chain.err, chain.balance = nil, 2_000_000

	m.Check(context.Background())

	if m.Paused() != "" || len(al.msgs) != 3 || !strings.Contains(al.msgs[2], "recovered") {
		t.Fatalf("recover: %v", al.msgs)
	}
}

func TestBalanceMonitor_ZeroMinNeverLow(t *testing.T) {
	m := NewBalanceMonitor(&fakeChain{balance: 0}, MonitorOptions{Address: keeperAddr})
	m.Check(context.Background())

	if m.Paused() != "" {
		t.Fatal("MinBalance 0 disables the gate")
	}
}

// After FailAfter failed checks in a row the balance is unreadable: claims
// are refused (balance_unknown) and the operator alerted, until a check
// succeeds.
func TestBalanceMonitor_FailsClosedWhenUnreadable(t *testing.T) {
	chain := &fakeChain{balance: 5_000_000}
	al := &fakeAlerter{}
	now := time.Unix(1_800_000_000, 0)
	m := NewBalanceMonitor(chain, MonitorOptions{
		Address: keeperAddr, MinBalance: 1_000_000, FailAfter: 3, FailClosed: true, Alerter: al, Label: "test",
		Realert: time.Hour, Now: func() time.Time { return now },
	})
	relay := NewRelay(RelayOptions{Balance: m})

	m.Check(context.Background())

	chain.err = errors.New("rpc down")

	for i := 1; i <= 2; i++ {
		if st := m.Check(context.Background()); st.Failures != i || st.Unreadable || m.Paused() != "" {
			t.Fatalf("failure %d: %+v", i, st)
		}
	}

	if err := relay.Check(); err != nil || len(al.msgs) != 0 {
		t.Fatalf("before the third failure: %v %v", err, al.msgs)
	}

	st := m.Check(context.Background())
	if !st.Unreadable || st.Reason != domain.ReasonBalanceUnknown || m.Paused() != domain.ReasonBalanceUnknown {
		t.Fatalf("third failure: %+v", st)
	}

	if len(al.msgs) != 1 || !strings.Contains(al.msgs[0], "cannot read its balance") ||
		!strings.Contains(al.msgs[0], "paused") {
		t.Fatalf("alert: %v", al.msgs)
	}

	err := relay.Check()
	if domain.CodeOf(err) != domain.CodeRelayPaused || reasonOf(err) != domain.ReasonBalanceUnknown {
		t.Fatalf("relay: %v", err)
	}

	if rs := relay.Status(); rs.Ready || rs.Reason != domain.ReasonBalanceUnknown {
		t.Fatalf("relay status: %+v", rs)
	}

	m.Check(context.Background()) // still unreadable: no repeat within Realert

	if len(al.msgs) != 1 {
		t.Fatalf("repeated: %v", al.msgs)
	}

	chain.err = nil

	if st := m.Check(context.Background()); st.Unreadable || st.Failures != 0 || m.Paused() != "" {
		t.Fatalf("recovered: %+v", st)
	}

	if len(al.msgs) != 2 || !strings.Contains(al.msgs[1], "reads its balance again") ||
		!strings.Contains(al.msgs[1], "Claims resumed") {
		t.Fatalf("recovery alert: %v", al.msgs)
	}

	if err := relay.Check(); err != nil {
		t.Fatalf("relay after recovery: %v", err)
	}
}

// A balance that stays unreadable while it was low stays low_balance; one
// that reads low on recovery stays paused.
func TestBalanceMonitor_UnreadableWhileLow(t *testing.T) {
	chain := &fakeChain{balance: 10}
	m := NewBalanceMonitor(chain, MonitorOptions{
		Address: keeperAddr, MinBalance: 1_000_000, FailAfter: 1, FailClosed: true,
	})

	m.Check(context.Background())

	chain.err = errors.New("rpc down")

	if st := m.Check(context.Background()); !st.Unreadable || m.Paused() != domain.ReasonLowBalance {
		t.Fatalf("%+v", st)
	}
}

// Without FailClosed (the dev chain) an unreadable balance only warns.
func TestBalanceMonitor_WarnsOnlyWithoutFailClosed(t *testing.T) {
	chain := &fakeChain{err: errors.New("rpc down")}
	al := &fakeAlerter{}
	m := NewBalanceMonitor(chain, MonitorOptions{Address: keeperAddr, MinBalance: 1_000_000, Alerter: al})

	for range DefaultBalanceFailAfter {
		m.Check(context.Background())
	}

	if st := m.Status(); !st.Unreadable || st.Reason != "" || m.Paused() != "" {
		t.Fatalf("%+v", st)
	}

	if len(al.msgs) != 1 || !strings.Contains(al.msgs[0], "still relayed") {
		t.Fatalf("alert: %v", al.msgs)
	}
}
