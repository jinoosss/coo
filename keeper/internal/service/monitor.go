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
type BalanceMonitor struct {
	o     MonitorOptions
	chain port.ChainReader

	mu        sync.RWMutex
	st        BalanceStatus
	lastAlert time.Time
}

// MonitorOptions configure NewBalanceMonitor.
type MonitorOptions struct {
	Address    string
	MinBalance int64 // ugnot; 0 disables the gate
	Interval   time.Duration
	// Realert repeats the low-balance alert while it lasts.
	Realert time.Duration
	Alerter port.Alerter // optional
	Label   string       // e.g. chain id, shown in alerts
	Log     *slog.Logger
	Now     func() time.Time
}

// BalanceStatus is the last balance check (GET /healthz).
type BalanceStatus struct {
	Address    string
	Balance    int64
	MinBalance int64
	Low        bool
	Known      bool // at least one successful check
	CheckedAt  time.Time
	Err        string
}

// NewBalanceMonitor creates a monitor; call Run to start polling.
func NewBalanceMonitor(chain port.ChainReader, o MonitorOptions) *BalanceMonitor {
	if o.Interval <= 0 {
		o.Interval = 30 * time.Second
	}

	if o.Realert <= 0 {
		o.Realert = 6 * time.Hour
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

// Check reads the balance once and alerts on low-balance transitions.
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
	} else {
		st.Err, st.Balance, st.Known = "", bal, true
		st.Low = m.o.MinBalance > 0 && bal < m.o.MinBalance
	}

	m.st = st

	var msg string

	switch {
	case st.Low && (!prev.Low || now.Sub(m.lastAlert) >= m.o.Realert):
		msg = fmt.Sprintf("Coo keeper %s (%s) is low on gas money: %s < %s. Claims are paused until it is topped up.",
			m.o.Address, m.o.Label, ugnot(st.Balance), ugnot(m.o.MinBalance))
		m.lastAlert = now
	case prev.Low && !st.Low && st.Known:
		msg = fmt.Sprintf("Coo keeper %s (%s) balance recovered: %s. Claims resumed.",
			m.o.Address, m.o.Label, ugnot(st.Balance))
	}
	m.mu.Unlock()

	if err != nil {
		m.o.Log.Warn("balance check failed", "err", err)
	}

	if msg != "" {
		m.o.Log.Warn(msg)

		if m.o.Alerter != nil {
			if aerr := m.o.Alerter.Alert(ctx, msg); aerr != nil {
				m.o.Log.Error("alert webhook failed", "err", aerr)
			}
		}
	}

	return st
}

// Low reports whether claims should be refused. Unknown balance (RPC down)
// does not block: the broadcast itself will fail if funds are missing.
func (m *BalanceMonitor) Low() bool {
	m.mu.RLock()
	defer m.mu.RUnlock()

	return m.st.Low
}

// Status returns the last check.
func (m *BalanceMonitor) Status() BalanceStatus {
	m.mu.RLock()
	defer m.mu.RUnlock()

	return m.st
}

func ugnot(v int64) string { return fmt.Sprintf("%d.%06d GNOT", v/1_000_000, v%1_000_000) }
