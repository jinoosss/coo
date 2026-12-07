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

// BalanceMonitor polls the keeper's ugnot balance. Below MinBalance the
// keeper stops accepting claims (each claim costs gas + storage deposit
// before the campaign's claim fee pays it back) and alerts the operator.
//
// A failed check keeps the last known state, but not for long: after
// FailAfter failed checks in a row the balance counts as unreadable. The
// operator is alerted and, with FailClosed, claims are refused
// (balance_unknown) until a check succeeds again; without it (the dev
// chain) the keeper only warns.
type BalanceMonitor struct {
	o     MonitorOptions
	chain port.ChainReader

	mu         sync.RWMutex
	st         BalanceStatus
	lastAlert  time.Time
	lastUnread time.Time // last unreadable-balance alert
}

// MonitorOptions configure NewBalanceMonitor.
type MonitorOptions struct {
	Address    string
	MinBalance int64 // ugnot; 0 disables the gate
	Interval   time.Duration
	// Realert repeats the low-balance and unreadable-balance alerts while
	// they last.
	Realert time.Duration
	// FailAfter is how many failed checks in a row make the balance
	// unreadable (default DefaultBalanceFailAfter).
	FailAfter int
	// FailClosed refuses claims while the balance is unreadable (with
	// MinBalance > 0); false only warns.
	FailClosed bool
	Alerter    port.Alerter // optional
	Label      string       // e.g. chain id, shown in alerts
	Log        *slog.Logger
	Now        func() time.Time
}

// DefaultBalanceFailAfter is MonitorOptions.FailAfter when unset.
const DefaultBalanceFailAfter = 3

// BalanceStatus is the last balance check (GET /healthz).
type BalanceStatus struct {
	Address    string
	Balance    int64
	MinBalance int64
	Low        bool
	Known      bool // at least one successful check
	CheckedAt  time.Time
	Err        string
	// Failures counts the failed checks since the last successful one;
	// Unreadable is set once there are FailAfter of them.
	Failures   int
	Unreadable bool
	// Reason is why claims are refused: domain.ReasonLowBalance,
	// domain.ReasonBalanceUnknown, or "" when they are not.
	Reason string
}

// NewBalanceMonitor creates a monitor; call Run to start polling.
func NewBalanceMonitor(chain port.ChainReader, o MonitorOptions) *BalanceMonitor {
	if o.Interval <= 0 {
		o.Interval = 30 * time.Second
	}

	if o.Realert <= 0 {
		o.Realert = 6 * time.Hour
	}

	if o.FailAfter <= 0 {
		o.FailAfter = DefaultBalanceFailAfter
	}

	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}

	if o.Now == nil {
		o.Now = time.Now
	}

	return &BalanceMonitor{o: o, chain: chain, st: BalanceStatus{Address: o.Address, MinBalance: o.MinBalance}}
}

// Run checks immediately and then every Interval until ctx is done.
func (m *BalanceMonitor) Run(ctx context.Context) {
	t := time.NewTicker(m.o.Interval)
	defer t.Stop()

	for {
		m.Check(ctx)

		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// Check reads the balance once and alerts on low-balance and
// unreadable-balance transitions.
func (m *BalanceMonitor) Check(ctx context.Context) BalanceStatus {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	bal, err := m.chain.Balance(ctx, m.o.Address)
	now := m.o.Now()

	m.mu.Lock()
	prev := m.st
	st := prev

	st.CheckedAt = now
	if err != nil {
		st.Err = domain.Redact(err.Error()) // GET /healthz is public
		st.Failures++
		st.Unreadable = st.Failures >= m.o.FailAfter
	} else {
		st.Err, st.Balance, st.Known, st.Failures, st.Unreadable = "", bal, true, 0, false
		st.Low = m.o.MinBalance > 0 && bal < m.o.MinBalance
	}

	st.Reason = m.reason(st)
	m.st = st

	msgs := m.messages(prev, st, now)
	m.mu.Unlock()

	if err != nil {
		m.o.Log.Warn("balance check failed", "err", domain.Redact(err.Error()), "failures", st.Failures)
	}

	for _, msg := range msgs {
		m.o.Log.Warn(msg)

		if m.o.Alerter != nil {
			if aerr := m.o.Alerter.Alert(ctx, msg); aerr != nil {
				m.o.Log.Error("alert webhook failed", "err", aerr)
			}
		}
	}

	return st
}

// reason is why claims are refused in state st ("" when they are not).
func (m *BalanceMonitor) reason(st BalanceStatus) string {
	switch {
	case st.Low:
		return domain.ReasonLowBalance
	case st.Unreadable && m.o.FailClosed && m.o.MinBalance > 0:
		return domain.ReasonBalanceUnknown
	}

	return ""
}

// messages are the alerts of the change from prev to st (m.mu held).
func (m *BalanceMonitor) messages(prev, st BalanceStatus, now time.Time) []string {
	var msgs []string

	switch {
	case st.Unreadable && (!prev.Unreadable || now.Sub(m.lastUnread) >= m.o.Realert):
		effect := "Claims are still relayed."
		if st.Reason == domain.ReasonBalanceUnknown {
			effect = "Claims are paused until a check succeeds."
		}

		msgs = append(msgs, fmt.Sprintf("Coo keeper %s (%s) cannot read its balance: the last %d checks failed (%s). %s",
			m.o.Address, m.o.Label, st.Failures, st.Err, effect))
		m.lastUnread = now
	case prev.Unreadable && !st.Unreadable:
		msg := fmt.Sprintf("Coo keeper %s (%s) reads its balance again: %s.", m.o.Address, m.o.Label, ugnot(st.Balance))
		if prev.Reason == domain.ReasonBalanceUnknown && st.Reason == "" {
			msg += " Claims resumed."
		}

		msgs = append(msgs, msg)
	}

	switch {
	case st.Low && (!prev.Low || now.Sub(m.lastAlert) >= m.o.Realert):
		msgs = append(msgs, fmt.Sprintf(
			"Coo keeper %s (%s) is low on gas money: %s < %s. Claims are paused until it is topped up.",
			m.o.Address, m.o.Label, ugnot(st.Balance), ugnot(m.o.MinBalance)))
		m.lastAlert = now
	case prev.Low && !st.Low && st.Known:
		msgs = append(msgs, fmt.Sprintf("Coo keeper %s (%s) balance recovered: %s. Claims resumed.",
			m.o.Address, m.o.Label, ugnot(st.Balance)))
	}

	return msgs
}

// Paused implements BalanceGate: why claims are refused right now
// (domain.ReasonLowBalance, domain.ReasonBalanceUnknown), "" when they are
// not. Before FailAfter failed checks in a row an unreachable RPC keeps
// the last known state.
func (m *BalanceMonitor) Paused() string {
	m.mu.RLock()
	defer m.mu.RUnlock()

	return m.st.Reason
}

// Status returns the last check.
func (m *BalanceMonitor) Status() BalanceStatus {
	m.mu.RLock()
	defer m.mu.RUnlock()

	return m.st
}

func ugnot(v int64) string { return fmt.Sprintf("%d.%06d GNOT", v/1_000_000, v%1_000_000) }
