package service

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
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

	if !m.Low() || len(al.msgs) != 1 || !strings.Contains(al.msgs[0], "0.999999 GNOT") {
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

	if m.Low() || len(al.msgs) != 3 || !strings.Contains(al.msgs[2], "recovered") {
		t.Fatalf("recover: %v", al.msgs)
	}
}

func TestBalanceMonitor_ZeroMinNeverLow(t *testing.T) {
	m := NewBalanceMonitor(&fakeChain{balance: 0}, MonitorOptions{Address: keeperAddr})
	m.Check(context.Background())

	if m.Low() {
		t.Fatal("MinBalance 0 disables the gate")
	}
}
