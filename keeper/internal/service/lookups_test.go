package service

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
)

// readCounter counts the campaign and link reads.
type readCounter struct {
	*fakeChain

	campaigns, links int
}

func (c *readCounter) Campaign(ctx context.Context, id uint64) (*domain.Campaign, error) {
	c.campaigns++

	return c.fakeChain.Campaign(ctx, id)
}

func (c *readCounter) Link(ctx context.Context, id uint64, pk string) (*domain.Link, error) {
	c.links++

	return c.fakeChain.Link(ctx, id, pk)
}

func cachedSvc(chain *readCounter, sub *fakeSubmitter, clk *clock) *Claims {
	s := NewClaims(Options{ChainID: chainID, Realm: realm, LookupTTL: 3 * time.Second}, chain, sub, nil, nil)
	s.cache = newLookups(3*time.Second, clk.now)

	return s
}

// A link not found is not read again for a few seconds; registered right
// after, it is claimable once the entry expires.
func TestLookups_LinkMissIsShortLived(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	chain := &readCounter{fakeChain: activeChain()}
	registered := chain.link
	chain.link = nil
	sub := &fakeSubmitter{}
	svc := cachedSvc(chain, sub, clk)

	for range 3 {
		if _, err := svc.Submit(context.Background(), req(), noProof); domain.CodeOf(err) != domain.CodeNotFound {
			t.Fatalf("unregistered link: %v", err)
		}
	}

	if chain.links != 1 || chain.campaigns != 1 {
		t.Fatalf("reads: %d links, %d campaigns", chain.links, chain.campaigns)
	}

	chain.link = registered // registered right after the miss

	clk.add(3 * time.Second)

	if _, err := svc.Submit(context.Background(), req(), noProof); err != nil || sub.calls != 1 {
		t.Fatalf("registered link after the entry expired: %v (calls %d)", err, sub.calls)
	}
}

// Links found on chain are read for every claim: a claimed or revoked link
// is refused at once.
func TestLookups_FoundLinksAreNotCached(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	chain := &readCounter{fakeChain: activeChain()}
	sub := &fakeSubmitter{}
	svc := cachedSvc(chain, sub, clk)

	if _, err := svc.Submit(context.Background(), req(), noProof); err != nil {
		t.Fatal(err)
	}

	chain.link.Claimed = true

	if _, err := svc.Submit(context.Background(), req(), noProof); domain.CodeOf(err) != domain.CodeAlreadyClaimed {
		t.Fatalf("claimed link: %v", err)
	}

	chain.link.Claimed, chain.link.Revoked = false, true

	if _, err := svc.Submit(context.Background(), req(), noProof); domain.CodeOf(err) != domain.CodeInactive {
		t.Fatalf("revoked link: %v", err)
	}

	if chain.links != 3 || chain.campaigns != 1 || sub.calls != 1 {
		t.Fatalf("reads: %d links, %d campaigns, %d sent", chain.links, chain.campaigns, sub.calls)
	}
}

// A missing campaign is remembered briefly too, and found once created.
func TestLookups_CampaignMissIsShortLived(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	chain := &readCounter{fakeChain: activeChain()}
	created := chain.campaign
	chain.campaign = nil
	svc := cachedSvc(chain, &fakeSubmitter{}, clk)

	for range 3 {
		if _, err := svc.Submit(context.Background(), req(), noProof); domain.CodeOf(err) != domain.CodeNotFound {
			t.Fatalf("missing campaign: %v", err)
		}
	}

	chain.campaign = created

	clk.add(3 * time.Second)

	if _, err := svc.Submit(context.Background(), req(), noProof); err != nil || chain.campaigns != 2 {
		t.Fatalf("created campaign: %v (reads %d)", err, chain.campaigns)
	}
}

// Without a TTL every claim reads the chain.
func TestLookups_Off(t *testing.T) {
	chain := &readCounter{fakeChain: activeChain()}
	chain.link = nil
	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, chain, &fakeSubmitter{}, nil, nil)

	for range 2 {
		if _, err := svc.Submit(context.Background(), req(), noProof); domain.CodeOf(err) != domain.CodeNotFound {
			t.Fatal(err)
		}
	}

	if chain.links != 2 || chain.campaigns != 2 {
		t.Fatalf("reads: %d links, %d campaigns", chain.links, chain.campaigns)
	}
}

// The caches never hold more than maxLookups entries: expired ones make
// room, and while all are fresh a new one is not cached.
func TestLookups_Bounded(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	l := newLookups(3*time.Second, clk.now)

	for i := range maxLookups + 10 {
		l.putNoLink(fmt.Sprintf("1/%d", i))
		l.putCampaign(uint64(i+1), nil)
	}

	if len(l.noLinks) != maxLookups || len(l.campaigns) != maxLookups || l.noLink(fmt.Sprintf("1/%d", maxLookups)) {
		t.Fatalf("sizes %d/%d", len(l.noLinks), len(l.campaigns))
	}

	clk.add(3 * time.Second)
	l.putNoLink("fresh")

	if len(l.noLinks) != 1 || !l.noLink("fresh") {
		t.Fatalf("expired entries kept: %d", len(l.noLinks))
	}
}

// The realm configuration (the hourly limit of shared claims) is read once
// per TTL, and again once the entry expires.
func TestLookups_ConfigIsCached(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	chain := activeChain()
	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, chain, &fakeSubmitter{}, nil, nil)
	svc.cache = newLookups(3*time.Second, clk.now)

	for range 3 {
		if c, err := svc.config(context.Background()); err != nil || c.SharedClaimsPerHour != 300 {
			t.Fatalf("%+v %v", c, err)
		}
	}

	if chain.configs != 1 {
		t.Fatalf("reads: %d", chain.configs)
	}

	// The cache holds a copy: the change shows once the entry expires.
	chain.config.SharedClaimsPerHour = 10

	clk.add(3 * time.Second)

	if c, err := svc.config(context.Background()); err != nil || c.SharedClaimsPerHour != 10 || chain.configs != 2 {
		t.Fatalf("after expiry: %+v %v reads=%d", c, err, chain.configs)
	}
}
