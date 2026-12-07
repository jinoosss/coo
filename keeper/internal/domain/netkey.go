package domain

import "net/netip"

// WideKey is the wider network of a per-client limit key: the /48 of an
// IPv6 /64 key ("2001:db8:1:2::/64" -> "2001:db8:1::/48"), "" for any other
// key. One site often holds a whole /48 (65,536 /64s), so the limits counted
// per /64 get a coarser tier per /48.
func WideKey(key string) string {
	p, err := netip.ParsePrefix(key)
	if err != nil || !p.Addr().Is6() || p.Bits() != 64 {
		return ""
	}

	w, err := p.Addr().Prefix(48)
	if err != nil { // unreachable: 48 bits is valid for any IPv6 address
		return ""
	}

	return w.String()
}
