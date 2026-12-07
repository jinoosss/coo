package domain

import "testing"

func TestWideKey(t *testing.T) {
	cases := map[string]string{
		"2001:db8:1:2::/64":  "2001:db8:1::/48",
		"2001:db8:1:ff::/64": "2001:db8:1::/48",
		"203.0.113.7":        "",
		"2001:db8::1":        "",
		"2001:db8::/48":      "",
		"10.0.0.0/8":         "",
		"":                   "",
	}
	for in, want := range cases {
		if got := WideKey(in); got != want {
			t.Errorf("WideKey(%q) = %q, want %q", in, got, want)
		}
	}
}
