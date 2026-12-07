package domain

import "testing"

func TestRedact(t *testing.T) {
	for in, want := range map[string]string{
		`Post "https://hooks.slack.com/services/T0/B0/secret": timeout`: `Post "https://hooks.slack.com/…": timeout`,
		"rpc https://user:pass@rpc.example.com:443?apikey=k failed":     "rpc https://rpc.example.com:443/… failed",
		"http://127.0.0.1:26657 and http://127.0.0.1:26657/":            "http://127.0.0.1:26657 and http://127.0.0.1:26657",
		"no url here":        "no url here",
		"broken http://[::1": "broken <url>",
	} {
		if got := Redact(in); got != want {
			t.Errorf("Redact(%q) = %q, want %q", in, got, want)
		}
	}
}
