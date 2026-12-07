package service

import (
	"testing"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
)

// Admit runs, as a claim leaves the queue, the checks a new claim met on
// arrival: the balance, the breaker, its campaign's failure budget and the
// claim end margin.
func TestRelay_AdmitRechecksTheBudgets(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	clock := func() time.Time { return now }
	budget := port.ClaimBudget{Campaign: port.CampaignRef{ID: 1, Creator: "g1alice"}, ClaimEnd: now.Unix() + 3600}

	failures := NewFailureBudget(FailureOptions{PerCampaign: 1, Now: clock})
	r := NewRelay(RelayOptions{Failures: failures, ClaimEndMargin: 30 * time.Second, Now: clock})

	if err := r.Admit(budget); err != nil {
		t.Fatalf("fresh: %v", err)
	}

	// The claim end came within the margin while the claim waited.
	late := budget
	late.ClaimEnd = now.Unix() + 20

	if err := r.Admit(late); domain.CodeOf(err) != domain.CodeInactive {
		t.Fatalf("claim end: %v", err)
	}

	// Another claim of the campaign failed on chain while it waited.
	failures.FailedOnChain(budget.Campaign)

	if err := r.Admit(budget); domain.CodeOf(err) != domain.CodeRelayPaused || reasonOf(err) != domain.ReasonPaused {
		t.Fatalf("campaign budget: %v", err)
	}

	other := port.ClaimBudget{Campaign: port.CampaignRef{ID: 2, Creator: "g1bob"}}
	if err := r.Admit(other); err != nil {
		t.Fatalf("another campaign: %v", err)
	}

	// The balance ran low while it waited.
	r = NewRelay(RelayOptions{Balance: lowBalance(true), Now: clock})

	if err := r.Admit(other); domain.CodeOf(err) != domain.CodeRelayPaused || reasonOf(err) != domain.ReasonLowBalance {
		t.Fatalf("low balance: %v", err)
	}
}

// The open breaker refuses every claim, new or queued, with reason paused.
func TestRelay_BreakerPausesEveryClaim(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	failures := NewFailureBudget(FailureOptions{
		BreakerFailures: 1, BreakerRatio: 1, Now: func() time.Time { return now },
	})
	r := NewRelay(RelayOptions{Failures: failures, Now: func() time.Time { return now }})

	if failures.Paused() || r.Check() != nil {
		t.Fatal("paused before any failure")
	}

	failures.BatchReverted()

	if !failures.Paused() {
		t.Fatal("the breaker did not open")
	}

	for name, err := range map[string]error{"new": r.Check(), "queued": r.Admit(port.ClaimBudget{})} {
		if domain.CodeOf(err) != domain.CodeRelayPaused || reasonOf(err) != domain.ReasonPaused {
			t.Fatalf("%s: %v", name, err)
		}
	}
}
