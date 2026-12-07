package domain

import (
	"strings"
	"testing"
)

// The window count mirrors the realm (campaign.windowClaimsAt): claims
// count while now < WindowStart+ClaimWindowSeconds.
func TestCampaign_WindowClaimsAt(t *testing.T) {
	const start = 1_800_000_000

	c := Campaign{Mode: ModeShared, WindowStart: start, WindowClaims: 5}
	for _, tc := range []struct {
		now, want int64
	}{
		{start - 1, 0},
		{start, 5},
		{start + ClaimWindowSeconds - 1, 5},
		{start + ClaimWindowSeconds, 0},
	} {
		if got := c.WindowClaimsAt(tc.now); got != tc.want {
			t.Errorf("now=start%+d: got %d, want %d", tc.now-start, got, tc.want)
		}
	}

	if (&Campaign{Mode: ModeShared, WindowStart: start}).WindowClaimsAt(start) != 0 {
		t.Error("an empty window counts claims")
	}
}

func TestCampaign_CheckClaimWindow(t *testing.T) {
	const start = 1_800_000_000

	c := Campaign{Mode: ModeShared, WindowStart: start, WindowClaims: 3}

	err := c.CheckClaimWindow(start+10, 3)
	if CodeOf(err) != CodeRateLimited || !strings.Contains(err.Error(), "its 3 claims of the hour") ||
		!strings.Contains(err.Error(), "try again after 1800003600") {
		t.Fatalf("full window: %v", err)
	}

	if err := c.CheckClaimWindow(start+10, 4); err != nil {
		t.Fatalf("room left: %v", err)
	}

	if err := c.CheckClaimWindow(start+ClaimWindowSeconds, 3); err != nil {
		t.Fatalf("window over: %v", err)
	}

	if err := c.CheckClaimWindow(start+10, 0); err != nil {
		t.Fatalf("no limit known: %v", err)
	}

	c.Mode = ModeFixed
	if err := c.CheckClaimWindow(start+10, 3); err != nil {
		t.Fatalf("fixed campaigns have no window: %v", err)
	}
}
