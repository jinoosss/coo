package httpapi

import (
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
)

// RateLimiter is a token bucket per client key, in memory. Good enough for
// a single keeper instance; put a proxy limiter in front for anything
// larger.
//
// A client may send limit requests at once (the burst), then one more each
// window/limit as its bucket refills (limit per window on average). An
// IPv6 client is keyed by its /64; its /48 (domain.WideKey) has a bucket
// too, wide times larger and refilled wide times faster, so one site
// cannot multiply its share by spreading over its /64s.
//
// Memory is bounded: a full bucket is the same as none and is dropped, and
// at most maxKeys buckets exist. A request that is refused never creates a
// bucket. While every bucket is in use, a new client shares an overflow
// bucket with its network (an IPv4 /24, an IPv6 /32), overflowFactor times
// the limit; at most maxOver such buckets exist, and past them every new
// client shares one last bucket. Clients that already have a bucket keep
// their own allowance.
type RateLimiter struct {
	mu      sync.Mutex
	limit   int
	wide    int // the /48 tier allows wide*limit (0: no /48 tier)
	window  time.Duration
	maxKeys int
	maxOver int
	now     func() time.Time
	buckets map[string]*bucket
	over    map[string]*bucket // overflow buckets, by network
	lastGC  time.Time
}

// bucket holds the tokens left at a time; it refills from there.
type bucket struct {
	tokens float64
	at     time.Time
}

// defaultMaxKeys bounds the buckets of one limiter (~100 bytes each), and
// defaultMaxOver its overflow buckets.
const (
	defaultMaxKeys = 100_000
	defaultMaxOver = 10_000
)

// overflowFactor sizes an overflow bucket: the clients of one network that
// share it get this many times one client's limit, together.
const overflowFactor = 4

// overflowAll is the overflow bucket shared by every new client once
// maxOver overflow buckets are in use.
const overflowAll = "*"

// NewRateLimiter allows limit requests per window per key, with a burst of
// limit, and wide*limit per IPv6 /48 (wide <= 0: no /48 tier). limit <= 0
// disables it.
func NewRateLimiter(limit int, window time.Duration, wide int) *RateLimiter {
	return &RateLimiter{
		limit: limit, wide: wide, window: window, maxKeys: defaultMaxKeys, maxOver: defaultMaxOver, now: time.Now,
		buckets: map[string]*bucket{}, over: map[string]*bucket{},
	}
}

// Allow takes a token from key's bucket (and its /48's) and reports
// whether both had one. A refused request takes nothing and allocates
// nothing. With every bucket in use, a new client takes from its
// network's overflow bucket instead.
func (l *RateLimiter) Allow(key string) bool {
	if l == nil || l.limit <= 0 {
		return true
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
	if now.Sub(l.lastGC) >= l.window {
		l.gc(now)
	}

	tiers := map[string]float64{key: float64(l.limit)}
	if wk := domain.WideKey(key); wk != "" && l.wide > 0 {
		tiers[wk] = float64(l.limit * l.wide)
	}

	missing := 0

	for k, capacity := range tiers {
		if l.tokens(l.buckets, k, capacity, now) < 1 {
			return false
		}

		if l.buckets[k] == nil {
			missing++
		}
	}

	if len(l.buckets)+missing > l.maxKeys {
		// A full table is swept at most once a second: a flood of new
		// clients must not cost a sweep each.
		if now.Sub(l.lastGC) >= time.Second {
			l.gc(now)
		}

		if len(l.buckets)+missing > l.maxKeys {
			return l.allowOverflow(key, now)
		}
	}

	for k, capacity := range tiers {
		l.buckets[k] = &bucket{tokens: l.tokens(l.buckets, k, capacity, now) - 1, at: now}
	}

	return true
}

// allowOverflow takes a token from the overflow bucket of key's network
// (l.mu held): the client is new and every bucket is in use.
func (l *RateLimiter) allowOverflow(key string, now time.Time) bool {
	k := networkKey(key)
	if l.over[k] == nil && len(l.over) >= l.maxOver {
		k = overflowAll
	}

	capacity := float64(l.limit * overflowFactor)

	t := l.tokens(l.over, k, capacity, now)
	if t < 1 {
		return false
	}

	l.over[k] = &bucket{tokens: t - 1, at: now}

	return true
}

// networkKey is the network whose clients share an overflow bucket: the
// /24 of an IPv4 key, the /32 of an IPv6 one, overflowAll for a key that
// is not an address.
func networkKey(key string) string {
	var a netip.Addr

	if p, err := netip.ParsePrefix(key); err == nil {
		a = p.Addr()
	} else if a, err = netip.ParseAddr(key); err != nil {
		return overflowAll
	}

	bits := 24
	if a.Unmap().Is6() {
		bits = 32
	}

	p, err := a.Unmap().Prefix(bits)
	if err != nil {
		return overflowAll
	}

	return p.String()
}

// tokens is what k's bucket of capacity in m holds at now (l.mu held). A
// key without a bucket has a full one.
func (l *RateLimiter) tokens(m map[string]*bucket, k string, capacity float64, now time.Time) float64 {
	b := m[k]
	if b == nil {
		return capacity
	}

	refill := now.Sub(b.at).Seconds() * capacity / l.window.Seconds()

	return min(capacity, b.tokens+refill)
}

// gc drops the buckets that are full again: a full bucket is the same as
// none (l.mu held). A bucket refills completely within one window.
func (l *RateLimiter) gc(now time.Time) {
	l.lastGC = now

	for _, m := range []map[string]*bucket{l.buckets, l.over} {
		for k, b := range m {
			if now.Sub(b.at) >= l.window {
				delete(m, k)
			}
		}
	}
}

// ClientIPs finds the client address of a request.
//
// Without TrustProxy it is the connection's remote address. Behind a proxy
// it is what the proxy forwarded, only for requests that come from a
// trusted proxy (Proxies; empty trusts any peer):
//
//   - Header (e.g. CF-Connecting-IP) when set, else
//   - the right-most X-Forwarded-For hop that is not a trusted proxy:
//     hops further left are whatever the client sent.
//
// A forwarded value that is not an IP address falls back to the remote
// address, so made-up values cannot mint fresh rate-limit keys.
type ClientIPs struct {
	TrustProxy bool
	Proxies    []netip.Prefix
	Header     string
}

// Addr returns the client IP address ("" when the remote address is not
// an IP either).
func (c ClientIPs) Addr(r *http.Request) string {
	remote := parseIP(hostOf(r.RemoteAddr))

	if !c.TrustProxy || !remote.IsValid() || !c.trusted(remote, true) {
		return addrString(remote)
	}

	if c.Header != "" {
		if a := parseIP(r.Header.Get(c.Header)); a.IsValid() {
			return a.String()
		}

		return remote.String()
	}

	hops := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	for i := len(hops) - 1; i >= 0; i-- {
		a := parseIP(hops[i])
		if !a.IsValid() {
			break
		}

		if !c.trusted(a, false) {
			return a.String()
		}
	}

	return remote.String()
}

// Key is the per-client limit key of a request (see clientKey).
func (c ClientIPs) Key(r *http.Request) string {
	if a := c.Addr(r); a != "" {
		return clientKey(a)
	}

	return r.RemoteAddr
}

// trusted reports whether a is one of Proxies. With none configured any
// peer is trusted (the classic single proxy), but no forwarded hop is.
func (c ClientIPs) trusted(a netip.Addr, peer bool) bool {
	if len(c.Proxies) == 0 {
		return peer
	}

	for _, p := range c.Proxies {
		if p.Contains(a) {
			return true
		}
	}

	return false
}

func hostOf(remote string) string {
	host, _, err := net.SplitHostPort(remote)
	if err != nil {
		return remote
	}

	return host
}

func parseIP(s string) netip.Addr {
	a, err := netip.ParseAddr(strings.TrimSpace(s))
	if err != nil {
		return netip.Addr{}
	}

	return a.Unmap()
}

func addrString(a netip.Addr) string {
	if !a.IsValid() {
		return ""
	}

	return a.String()
}

func clientKey(ip string) string {
	a, err := netip.ParseAddr(ip)
	if err != nil {
		return ip
	}

	a = a.Unmap()
	if a.Is6() {
		p, err := a.Prefix(64)
		if err != nil { // unreachable: 64 bits is valid for any IPv6 address
			return a.String()
		}

		return p.String()
	}

	return a.String()
}
