package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
)

var errChainTouched = errors.New("chain queried")

type chanAlerter struct {
	mu   sync.Mutex
	msgs []string
	sent chan struct{}
}

func (a *chanAlerter) Alert(_ context.Context, text string) error {
	a.mu.Lock()
	a.msgs = append(a.msgs, text)
	a.mu.Unlock()

	a.sent <- struct{}{}

	return nil
}

func campaignOf(id uint64, creator string) *domain.Campaign {
	return &domain.Campaign{ID: id, Creator: creator, Mode: domain.ModeFixed}
}

// ref names c as the submitter reports it.
func ref(c *domain.Campaign) port.CampaignRef {
	return port.CampaignRef{ID: c.ID, Creator: c.Creator}
}

// A campaign whose claims keep failing on chain is refused for the
// cooldown; the creator's campaigns too once they add up.
func TestFailureBudget_CampaignAndCreator(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	b := NewFailureBudget(FailureOptions{PerCampaign: 3, PerCreator: 4, Now: clk.now})
	alice, other := campaignOf(1, "g1alice"), campaignOf(9, "g1bob")

	for range 2 {
		b.FailedOnChain(ref(alice))
	}

	if err := b.CheckCampaign(alice); err != nil {
		t.Fatalf("two failures: %v", err)
	}

	// Failures older than the window do not count.
	clk.add(61 * time.Minute)
	b.FailedOnChain(ref(alice))

	if err := b.CheckCampaign(alice); err != nil {
		t.Fatalf("old failures counted: %v", err)
	}

	b.FailedOnChain(ref(alice))
	b.FailedOnChain(ref(alice))

	err := b.CheckCampaign(alice)
	if domain.CodeOf(err) != domain.CodeRelayPaused || !strings.Contains(err.Error(), "own wallet") {
		t.Fatalf("three failures in the window: %v", err)
	}

	if err := b.CheckCampaign(other); err != nil {
		t.Fatalf("another creator's campaign: %v", err)
	}

	// Another campaign of the same creator: the fourth failure within the
	// window blocks every campaign of that creator.
	second := campaignOf(2, "g1alice")
	if err := b.CheckCampaign(second); err != nil {
		t.Fatalf("creator blocked too early: %v", err)
	}

	b.FailedOnChain(ref(second))

	if err := b.CheckCampaign(second); domain.CodeOf(err) != domain.CodeRelayPaused {
		t.Fatalf("creator not blocked: %v", err)
	}

	// A shared campaign cannot be claimed with one's own wallet.
	shared := campaignOf(3, "g1alice")
	shared.Mode = domain.ModeShared

	if err := b.CheckCampaign(shared); domain.CodeOf(err) != domain.CodeRelayPaused ||
		strings.Contains(err.Error(), "own wallet") {
		t.Fatalf("shared: %v", err)
	}

	clk.add(time.Hour)

	if err := b.CheckCampaign(alice); err != nil {
		t.Fatalf("after the cooldown: %v", err)
	}

	if err := b.CheckCampaign(second); err != nil {
		t.Fatalf("creator after the cooldown: %v", err)
	}
}

// The breaker pauses every claim when failures are both many and a large
// share of what reached a block; it alerts once.
func TestFailureBudget_Breaker(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	alerts := &chanAlerter{sent: make(chan struct{}, 4)}
	b := NewFailureBudget(FailureOptions{
		BreakerFailures: 4, BreakerRatio: 0.5, Alerter: alerts, Address: keeperAddr, Label: "test", Now: clk.now,
	})

	// Busy and mostly fine: 4 failures among 20 claims stay below the ratio.
	for i := range 16 {
		b.Landed(port.CampaignRef{})

		if i%4 == 0 {
			b.FailedOnChain(ref(campaignOf(uint64(i+1), fmt.Sprintf("g1c%d", i))))
		}
	}

	if err := b.CheckRelay(); err != nil {
		t.Fatalf("tripped below the ratio: %v", err)
	}

	// Later, failures dominate.
	clk.add(11 * time.Minute)
	b.Landed(port.CampaignRef{})

	for i := range 4 {
		b.FailedOnChain(ref(campaignOf(uint64(100+i), fmt.Sprintf("g1d%d", i))))
	}

	err := b.CheckRelay()
	if domain.CodeOf(err) != domain.CodeRelayPaused {
		t.Fatalf("breaker: %v", err)
	}

	select {
	case <-alerts.sent:
	case <-time.After(5 * time.Second):
		t.Fatal("no alert")
	}

	alerts.mu.Lock()
	msg := alerts.msgs[0]
	alerts.mu.Unlock()

	if !strings.Contains(msg, "4 of 5 claims failed on chain") || !strings.Contains(msg, keeperAddr) {
		t.Fatalf("alert %q", msg)
	}

	clk.add(5 * time.Minute)

	if err := b.CheckRelay(); err != nil {
		t.Fatalf("after the pause: %v", err)
	}
}

// Zero limits and a nil budget check nothing.
func TestFailureBudget_Off(t *testing.T) {
	var nilBudget *FailureBudget

	nilBudget.FailedOnChain(ref(campaignOf(1, "g1a")))
	nilBudget.Landed(port.CampaignRef{})

	if nilBudget.CheckRelay() != nil || nilBudget.CheckCampaign(campaignOf(1, "g1a")) != nil {
		t.Fatal("nil budget refused")
	}

	b := NewFailureBudget(FailureOptions{})
	for range 50 {
		b.FailedOnChain(ref(campaignOf(1, "g1a")))
	}

	if b.CheckRelay() != nil || b.CheckCampaign(campaignOf(1, "g1a")) != nil {
		t.Fatal("zero limits refused")
	}
}

// A batch that failed on chain counts once against the breaker, whoever is
// blamed; a claim blamed for it counts against its campaign and creator
// only, so the batch's fee is not counted twice.
func TestFailureBudget_BatchRevertedAndBlamed(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	b := NewFailureBudget(FailureOptions{
		PerCampaign: 2, PerCreator: 10, BreakerFailures: 2, BreakerRatio: 1, Now: clk.now,
	})
	c := campaignOf(3, "g1carol")

	b.Blamed(ref(c))
	b.Blamed(ref(c))

	if err := b.CheckRelay(); err != nil {
		t.Fatalf("blames tripped the breaker: %v", err)
	}

	if err := b.CheckCampaign(c); domain.CodeOf(err) != domain.CodeRelayPaused {
		t.Fatalf("blamed campaign: %v", err)
	}

	b.BatchReverted()

	if err := b.CheckRelay(); err != nil {
		t.Fatalf("one reverted batch tripped the breaker: %v", err)
	}

	b.BatchReverted()

	if err := b.CheckRelay(); domain.CodeOf(err) != domain.CodeRelayPaused {
		t.Fatalf("two reverted batches: %v", err)
	}

	if err := b.CheckCampaign(campaignOf(4, "g1dave")); err != nil {
		t.Fatalf("a reverted batch blamed a campaign: %v", err)
	}
}

// Through the claim service: the submitter reports claims that failed on
// chain (here the fake, as the real one does from its worker) for the
// campaign and creator the service names, and the campaign is then refused
// before any link query or broadcast.
func TestSubmit_FailureBudgetRefusesCampaign(t *testing.T) {
	chain := activeChain()
	chain.campaign.Creator = "g1creator"
	budget := NewFailureBudget(FailureOptions{PerCampaign: 2})
	sub := &fakeSubmitter{err: fmt.Errorf("%w: %w", port.ErrFailedOnChain,
		domain.Errorf(domain.CodeAlreadyClaimed, "link already claimed")), outcomes: budget}
	svc := NewClaims(Options{ChainID: chainID, Realm: realm, Failures: budget}, chain, sub, nil, nil)

	for range 2 {
		_, err := svc.Submit(context.Background(), req(), noProof)
		if domain.CodeOf(err) != domain.CodeAlreadyClaimed {
			t.Fatalf("got %v", err)
		}
	}

	_, err := svc.Submit(context.Background(), req(), noProof)
	if domain.CodeOf(err) != domain.CodeRelayPaused || sub.calls != 2 {
		t.Fatalf("third claim: %v (calls %d)", err, sub.calls)
	}

	if want := (port.CampaignRef{ID: 1, Creator: "g1creator"}); sub.budget.Campaign != want {
		t.Fatalf("campaign named to the submitter: %+v, want %+v", sub.budget.Campaign, want)
	}

	// Rejections in simulation cost nothing and are not counted.
	chain2 := activeChain()
	chain2.campaign.ID = 7
	sub2 := &fakeSubmitter{err: domain.Errorf(domain.CodeAlreadyClaimed, "link already claimed")}
	svc2 := NewClaims(Options{ChainID: chainID, Realm: realm, Failures: NewFailureBudget(FailureOptions{
		PerCampaign: 1,
	})}, chain2, sub2, nil, nil)

	for range 3 {
		if _, err := svc2.Submit(context.Background(), req(), noProof); domain.CodeOf(err) != domain.CodeAlreadyClaimed {
			t.Fatalf("simulation rejection: %v", err)
		}
	}
}

// An open breaker refuses claims before any chain query.
func TestSubmit_BreakerRefusesFirst(t *testing.T) {
	budget := NewFailureBudget(FailureOptions{BreakerFailures: 1, BreakerRatio: 1})
	budget.FailedOnChain(ref(campaignOf(5, "g1x")))

	chain := activeChain()
	chain.err = errChainTouched
	sub := &fakeSubmitter{}

	_, err := NewClaims(Options{ChainID: chainID, Realm: realm, Failures: budget}, chain, sub, nil, nil).
		Submit(context.Background(), req(), noProof)
	if domain.CodeOf(err) != domain.CodeRelayPaused || sub.calls != 0 {
		t.Fatalf("got %v", err)
	}
}
