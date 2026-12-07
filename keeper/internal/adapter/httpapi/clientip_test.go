package httpapi

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strconv"
	"testing"
	"time"
)

func TestClientIPs(t *testing.T) {
	cf := netip.MustParsePrefix("173.245.48.0/20")
	local := netip.MustParsePrefix("127.0.0.1/32")

	cases := []struct {
		name   string
		ips    ClientIPs
		remote string
		hdr    map[string][]string
		want   string
	}{
		{"remote", ClientIPs{}, "1.2.3.4:5", map[string][]string{"X-Forwarded-For": {"9.9.9.9"}}, "1.2.3.4"},
		// The proxy appends the address it saw; earlier hops are client-set.
		{
			"trusted last hop",
			ClientIPs{TrustProxy: true},
			"10.0.0.1:5",
			map[string][]string{"X-Forwarded-For": {"6.6.6.6, 7.7.7.7"}},
			"7.7.7.7",
		},
		{
			"trusted multiple headers",
			ClientIPs{TrustProxy: true},
			"10.0.0.1:5",
			map[string][]string{"X-Forwarded-For": {"6.6.6.6", "8.8.8.8"}},
			"8.8.8.8",
		},
		{"trusted without header", ClientIPs{TrustProxy: true}, "1.2.3.4:5", nil, "1.2.3.4"},
		{
			"made-up hop",
			ClientIPs{TrustProxy: true},
			"10.0.0.1:5",
			map[string][]string{"X-Forwarded-For": {"not-an-ip"}},
			"10.0.0.1",
		},
		// Two proxies (Cloudflare -> nginx): skip the trusted hops.
		{
			"proxy chain",
			ClientIPs{TrustProxy: true, Proxies: []netip.Prefix{cf, local}},
			"127.0.0.1:5",
			map[string][]string{"X-Forwarded-For": {"6.6.6.6, 5.5.5.5, 173.245.48.9"}},
			"5.5.5.5",
		},
		// A peer that is not a trusted proxy forwards nothing.
		{
			"untrusted peer",
			ClientIPs{TrustProxy: true, Proxies: []netip.Prefix{local}},
			"9.9.9.9:5",
			map[string][]string{"X-Forwarded-For": {"1.1.1.1"}},
			"9.9.9.9",
		},
		{
			"client header",
			ClientIPs{TrustProxy: true, Header: "CF-Connecting-IP"},
			"10.0.0.1:5",
			map[string][]string{"Cf-Connecting-Ip": {"4.4.4.4"}, "X-Forwarded-For": {"7.7.7.7"}},
			"4.4.4.4",
		},
		{
			"bad client header",
			ClientIPs{TrustProxy: true, Header: "CF-Connecting-IP"},
			"10.0.0.1:5",
			map[string][]string{"Cf-Connecting-Ip": {"x"}},
			"10.0.0.1",
		},
		{
			"header without trust",
			ClientIPs{Header: "CF-Connecting-IP"},
			"10.0.0.1:5",
			map[string][]string{"Cf-Connecting-Ip": {"4.4.4.4"}},
			"10.0.0.1",
		},
		{"ipv6 /64", ClientIPs{}, "[2001:db8:1:2:aaaa::1]:5", nil, "2001:db8:1:2::/64"},
		{"ipv6 same /64", ClientIPs{}, "[2001:db8:1:2:bbbb::9]:5", nil, "2001:db8:1:2::/64"},
		{"mapped ipv4", ClientIPs{}, "[::ffff:1.2.3.4]:5", nil, "1.2.3.4"},
	}
	for _, c := range cases {
		r := httptest.NewRequest(http.MethodGet, "/", http.NoBody)

		r.RemoteAddr = c.remote
		for k, vs := range c.hdr {
			for _, v := range vs {
				r.Header.Add(k, v)
			}
		}

		if got := c.ips.Key(r); got != c.want {
			t.Errorf("%s: got %q want %q", c.name, got, c.want)
		}
	}

	r := httptest.NewRequest(http.MethodGet, "/", http.NoBody)
	r.RemoteAddr = "pipe"

	if got := (ClientIPs{}).Key(r); got != "pipe" {
		t.Errorf("non-IP remote: %q", got)
	}
}

func TestStreamSlots_PerIPAndGlobal(t *testing.T) {
	h := &handlers{d: Deps{MaxStreams: 3, MaxStreamsPerIP: 2}, perIP: map[string]int{}}

	first, second := h.openStream("a"), h.openStream("a")
	if !first || !second {
		t.Fatal("first two streams of a")
	}

	if h.openStream("a") {
		t.Fatal("third stream of a allowed")
	}

	if !h.openStream("b") {
		t.Fatal("first stream of b")
	}

	if h.openStream("c") {
		t.Fatal("global cap exceeded")
	}

	h.closeStream("a")

	if !h.openStream("c") {
		t.Fatal("slot not freed")
	}

	h.closeStream("a")

	if _, ok := h.perIP["a"]; ok {
		t.Fatal("empty entry kept")
	}
}

// An IPv6 client is limited per /64 and, more loosely, per /48: one site
// cannot multiply its share across its /64s.
func TestRateLimiter_IPv6WideTier(t *testing.T) {
	lim := NewRateLimiter(2, time.Minute, 2)
	a, b, c := "2001:db8:1:1::/64", "2001:db8:1:22::/64", "2001:db8:1:3::/64"

	for _, k := range []string{a, a, b, b} {
		if !lim.Allow(k) {
			t.Fatalf("%s refused below the limits", k)
		}
	}

	if lim.Allow(a) || lim.Allow(c) {
		t.Fatal("the /64 or the /48 went over its limit")
	}

	if !lim.Allow("2001:db8:2:1::/64") || !lim.Allow("203.0.113.7") {
		t.Fatal("another /48 or an IPv4 client was refused")
	}

	// A hit the /48 refused did not touch c's own bucket.
	lim.mu.Lock()
	_, allocated := lim.buckets[c]
	lim.mu.Unlock()

	if allocated {
		t.Fatal("refused hit allocated a bucket for the /64")
	}

	if !NewRateLimiter(2, time.Minute, 0).Allow(c) {
		t.Fatal("no /48 tier")
	}
}

func TestStreamSlots_IPv6WideTier(t *testing.T) {
	h := &handlers{d: Deps{MaxStreams: 100, MaxStreamsPerIP: 1, WideFactor: 2}, perIP: map[string]int{}}
	a, b, c := "2001:db8:1:1::/64", "2001:db8:1:22::/64", "2001:db8:1:3::/64"

	if !h.openStream(a) || !h.openStream(b) {
		t.Fatal("two /64s of one /48")
	}

	if h.openStream(c) {
		t.Fatal("third /64 of a full /48 allowed")
	}

	if !h.openStream("2001:db8:2:1::/64") {
		t.Fatal("another /48 refused")
	}

	h.closeStream(a)

	if !h.openStream(c) {
		t.Fatal("/48 slot not freed")
	}

	h.closeStream(b)
	h.closeStream(c)

	if len(h.perIP) != 2 { // the other /48's stream: its /64 and its /48
		t.Fatalf("entries left: %v", h.perIP)
	}
}

// A bucket allows a burst of limit, then refills at limit per window.
func TestRateLimiter_TokenBucket(t *testing.T) {
	clk := time.Unix(1_800_000_000, 0)
	lim := NewRateLimiter(3, time.Minute, 0)
	lim.now = func() time.Time { return clk }

	for i := range 3 {
		if !lim.Allow("198.51.100.1") {
			t.Fatalf("burst hit %d refused", i)
		}
	}

	if lim.Allow("198.51.100.1") {
		t.Fatal("over the burst")
	}

	clk = clk.Add(19 * time.Second) // not yet one token (one per 20s)

	if lim.Allow("198.51.100.1") {
		t.Fatal("allowed before a token refilled")
	}

	clk = clk.Add(time.Second)

	if !lim.Allow("198.51.100.1") || lim.Allow("198.51.100.1") {
		t.Fatal("one token after 20s")
	}

	// A full bucket is dropped: memory holds only recent clients.
	clk = clk.Add(time.Minute)

	if !lim.Allow("198.51.100.2") {
		t.Fatal("another client")
	}

	lim.mu.Lock()
	_, kept := lim.buckets["198.51.100.1"]
	lim.mu.Unlock()

	if kept {
		t.Fatal("a full bucket was kept")
	}
}

// At most maxKeys buckets exist. While every one is in use, a new client
// shares an overflow bucket with its network (IPv4 /24, IPv6 /32) instead
// of being refused; known clients keep their own allowance.
func TestRateLimiter_BoundedKeys(t *testing.T) {
	clk := time.Unix(1_800_000_000, 0)
	lim := NewRateLimiter(2, time.Minute, 2)
	lim.now = func() time.Time { return clk }
	lim.maxKeys = 3

	for _, k := range []string{"198.51.100.1", "198.51.100.2", "198.51.100.3"} {
		if !lim.Allow(k) {
			t.Fatalf("%s refused", k)
		}
	}

	// 198.51.100.0/24 shares 2*overflowFactor requests among its new
	// clients.
	for i := range 2 * overflowFactor {
		if !lim.Allow("198.51.100." + strconv.Itoa(10+i)) {
			t.Fatalf("new client %d of the /24 refused", i)
		}
	}

	if lim.Allow("198.51.100.200") {
		t.Fatal("the /24's overflow bucket went over its limit")
	}

	// Another network, and an IPv6 client, get overflow buckets of their own.
	if !lim.Allow("203.0.113.9") || !lim.Allow("2001:db8:1:1::/64") || !lim.Allow("2001:db8:9:1::/64") {
		t.Fatal("a new client of another network was refused")
	}

	if !lim.Allow("198.51.100.1") {
		t.Fatal("a known client lost its allowance")
	}

	lim.mu.Lock()
	n, over := len(lim.buckets), len(lim.over)
	_, v6 := lim.over["2001:db8::/32"]
	lim.mu.Unlock()

	if n != 3 || over != 3 || !v6 {
		t.Fatalf("%d buckets, %d overflow buckets", n, over)
	}

	// Once buckets are full again they make room.
	clk = clk.Add(time.Minute)

	if !lim.Allow("198.51.100.4") {
		t.Fatal("no room after the buckets refilled")
	}

	lim.mu.Lock()
	_, own := lim.buckets["198.51.100.4"]
	over = len(lim.over)
	lim.mu.Unlock()

	if !own || over != 0 {
		t.Fatalf("own bucket %v, %d overflow buckets", own, over)
	}
}

// The overflow buckets are bounded too: past maxOver networks every new
// client shares one last bucket.
func TestRateLimiter_OverflowIsBounded(t *testing.T) {
	clk := time.Unix(1_800_000_000, 0)
	lim := NewRateLimiter(1, time.Minute, 0)
	lim.now = func() time.Time { return clk }
	lim.maxKeys, lim.maxOver = 1, 2

	for _, k := range []string{"192.0.2.1", "198.51.100.1", "203.0.113.1"} {
		if !lim.Allow(k) {
			t.Fatalf("%s refused", k)
		}
	}

	for i := range overflowFactor {
		if !lim.Allow("10.0." + strconv.Itoa(i) + ".1") {
			t.Fatalf("shared bucket: client %d refused", i)
		}
	}

	if lim.Allow("10.9.9.9") || lim.Allow("not-an-ip") {
		t.Fatal("the shared bucket went over its limit")
	}

	lim.mu.Lock()
	n, over := len(lim.buckets), len(lim.over)
	lim.mu.Unlock()

	if n != 1 || over != 3 { // two networks and the shared bucket
		t.Fatalf("%d buckets, %d overflow buckets", n, over)
	}
}

func TestNetworkKey(t *testing.T) {
	for key, want := range map[string]string{
		"198.51.100.7":      "198.51.100.0/24",
		"2001:db8:1:2::/64": "2001:db8::/32",
		"::ffff:192.0.2.9":  "192.0.2.0/24",
		"203.0.113.9:443":   overflowAll,
		"":                  overflowAll,
	} {
		if got := networkKey(key); got != want {
			t.Errorf("%q: %q, want %q", key, got, want)
		}
	}
}
