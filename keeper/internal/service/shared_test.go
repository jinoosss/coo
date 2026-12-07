package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"testing"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
)

const (
	captchaToken = "tok"
	carol        = "g1mny27n0npx8glqd5gphvp7fan0y0ypzs0kzy8f"
	sigCarol     = "d1d2a010218a49952d997da55047b5b96d0e9bec9d00ec8f97e7ffae0e2630ec" +
		"104ad64f5db961b4cb96fdba396c9ff4b24b3ea9c96935c72f26458ff4471d03"
)

type fakeCaptcha struct {
	ok     bool
	calls  int
	remote string // the remote IP of the last call
	cdata  string // the cData of the last call
}

func (f *fakeCaptcha) Verify(_ context.Context, _, remoteIP, cdata string) (bool, error) {
	f.calls++
	f.remote, f.cdata = remoteIP, cdata

	return f.ok, nil
}

func sharedChain() *fakeChain {
	c := activeChain()
	c.campaign.Mode, c.campaign.Gatekeeper = "shared", keeperAddr
	c.link.Shared = true

	return c
}

func newGuard(t *testing.T, o GuardOptions) *SharedGuard {
	t.Helper()

	if o.Bits == 0 {
		o.Bits = 8
	}

	g, err := NewSharedGuard(o)
	if err != nil {
		t.Fatal(err)
	}

	return g
}

func solved(g *SharedGuard, campaign uint64, recipient, ip string) domain.ClaimProof {
	ch := g.Issue(campaign, ip)

	return domain.ClaimProof{Challenge: ch.Value, Nonce: SolvePow(ch.Value, recipient, ch.Bits), ClientIP: ip}
}

func TestShared_HappyPathAndPerIPLimit(t *testing.T) {
	g := newGuard(t, GuardOptions{PerIPLimit: 1})
	sub := &fakeSubmitter{}
	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, sharedChain(), sub, g, nil)

	if _, err := svc.Submit(context.Background(), req(), solved(g, 1, bob, "1.2.3.4")); err != nil {
		t.Fatal(err)
	}

	carolReq := domain.ClaimRequest{CampaignID: 1, PubKey: link1, Recipient: carol, Signature: sigCarol}

	_, err := svc.Submit(context.Background(), carolReq, solved(g, 1, carol, "1.2.3.4"))
	if domain.CodeOf(err) != domain.CodeRateLimited {
		t.Fatalf("same IP twice: got %v", err)
	}

	if _, err := svc.Submit(context.Background(), carolReq, solved(g, 1, carol, "5.6.7.8")); err != nil {
		t.Fatalf("other IP: %v", err)
	}

	if sub.calls != 2 {
		t.Fatalf("calls=%d", sub.calls)
	}
}

// IPv6 clients are limited per /64 and per /48 (WideFactor times the
// limit); a failed claim gives both slots back.
func TestShared_IPv6WideTier(t *testing.T) {
	g := newGuard(t, GuardOptions{PerIPLimit: 1, WideFactor: 2})
	take := func(recipient, ip string) (func(), error) {
		return g.Check(context.Background(), 1, recipient, solved(g, 1, recipient, ip))
	}

	if _, err := take(bob, "2001:db8:1:1::/64"); err != nil {
		t.Fatal(err)
	}

	release, err := take(carol, "2001:db8:1:2::/64")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := take(carol, "2001:db8:1:3::/64"); domain.CodeOf(err) != domain.CodeRateLimited {
		t.Fatalf("third /64 of one /48: %v", err)
	}

	if _, err := take(carol, "2001:db8:2:1::/64"); err != nil {
		t.Fatalf("another /48: %v", err)
	}

	release()

	if _, err := take(carol, "2001:db8:1:3::/64"); err != nil {
		t.Fatalf("after a slot was given back: %v", err)
	}

	if _, err := take(carol, "2001:db8:1:2::/64"); domain.CodeOf(err) != domain.CodeRateLimited {
		t.Fatalf("the /48 is full again: %v", err)
	}
}

func TestShared_Rejections(t *testing.T) {
	g := newGuard(t, GuardOptions{})

	cases := []struct {
		name  string
		chain func() *fakeChain
		proof func() domain.ClaimProof
		code  domain.Code
	}{
		{
			"not gatekeeper", func() *fakeChain {
				c := sharedChain()
				c.campaign.Gatekeeper = bob

				return c
			},
			func() domain.ClaimProof { return solved(g, 1, bob, "ip") }, domain.CodeUnauthorized,
		},
		{
			"all taken", func() *fakeChain {
				c := sharedChain()
				c.campaign.Claimed = 3

				return c
			},
			func() domain.ClaimProof { return solved(g, 1, bob, "ip") }, domain.CodeAlreadyClaimed,
		},
		{
			"address claimed", func() *fakeChain {
				c := sharedChain()
				c.hasClaimed = true

				return c
			},
			func() domain.ClaimProof { return solved(g, 1, bob, "ip") }, domain.CodeAlreadyClaimed,
		},
		{"no proof", sharedChain, func() domain.ClaimProof { return domain.ClaimProof{} }, domain.CodeChallenge},
		{"tampered challenge", sharedChain, func() domain.ClaimProof {
			p := solved(g, 1, bob, "ip")
			p.Challenge = strings.Replace(p.Challenge, "1.", "2.", 1)

			return p
		}, domain.CodeChallenge},
		{"other campaign", sharedChain, func() domain.ClaimProof { return solved(g, 2, bob, "ip") }, domain.CodeChallenge},
		{"solved for another recipient", sharedChain, func() domain.ClaimProof {
			ch := g.Issue(1, "")

			return domain.ClaimProof{Challenge: ch.Value, Nonce: SolvePow(ch.Value, carol, ch.Bits)}
		}, domain.CodeChallenge},
	}
	for _, c := range cases {
		sub := &fakeSubmitter{}

		svc := NewClaims(Options{ChainID: chainID, Realm: realm}, c.chain(), sub, g, nil)

		_, err := svc.Submit(context.Background(), req(), c.proof())
		if domain.CodeOf(err) != c.code || sub.calls != 0 {
			t.Errorf("%s: got %v calls=%d, want %s", c.name, err, sub.calls, c.code)
		}
	}
}

func TestShared_ChallengeSingleUseAndExpiry(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	g := newGuard(t, GuardOptions{Now: func() time.Time { return now }})

	p := solved(g, 1, bob, "ip")
	if _, err := g.Check(context.Background(), 1, bob, p); err != nil {
		t.Fatal(err)
	}

	if _, err := g.Check(context.Background(), 1, bob, p); domain.CodeOf(err) != domain.CodeChallenge {
		t.Fatalf("reuse: %v", err)
	}

	p = solved(g, 1, bob, "ip")
	now = now.Add(6 * time.Minute)

	if _, err := g.Check(context.Background(), 1, bob, p); err == nil || !strings.Contains(err.Error(), "expired") {
		t.Fatalf("expired: %v", err)
	}
}

func TestShared_FailedBroadcastGivesSlotBack(t *testing.T) {
	g := newGuard(t, GuardOptions{PerIPLimit: 1})
	sub := &fakeSubmitter{err: domain.Errorf(domain.CodeChain, "boom")}

	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, sharedChain(), sub, g, nil)
	if _, err := svc.Submit(context.Background(), req(), solved(g, 1, bob, "ip")); domain.CodeOf(err) != domain.CodeChain {
		t.Fatal(err)
	}

	sub.err = nil
	if _, err := svc.Submit(context.Background(), req(), solved(g, 1, bob, "ip")); err != nil {
		t.Fatalf("slot was not released: %v", err)
	}
}

func TestShared_Captcha(t *testing.T) {
	captcha := &fakeCaptcha{}
	g := newGuard(t, GuardOptions{Captcha: captcha, CaptchaSiteKey: "site", PerIPLimit: 1})

	p := solved(g, 1, bob, "ip")
	if _, err := g.Check(context.Background(), 1, bob, p); err == nil || !strings.Contains(err.Error(), "required") {
		t.Fatalf("missing token: %v", err)
	}

	p = solved(g, 1, bob, "ip")

	p.Captcha = captchaToken
	if _, err := g.Check(context.Background(), 1, bob, p); err == nil || captcha.calls != 1 {
		t.Fatalf("bad token: %v", err)
	}

	captcha.ok = true
	p = solved(g, 1, bob, "ip")

	p.Captcha = captchaToken
	if _, err := g.Check(context.Background(), 1, bob, p); err != nil {
		t.Fatalf("good token (slots released on failures): %v", err)
	}

	if g.Info().CaptchaSiteKey != "site" {
		t.Fatal("site key not published")
	}
}

// One solved challenge buys one Turnstile check at most: it is used up
// before the check, so resending it after a failed (or unreachable) check
// is refused without another call.
func TestShared_ChallengeUsedBeforeTurnstile(t *testing.T) {
	captcha := &fakeCaptcha{}
	g := newGuard(t, GuardOptions{Captcha: captcha, CaptchaSiteKey: "site", PerIPLimit: 1})
	sub := &fakeSubmitter{}
	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, sharedChain(), sub, g, nil)

	p := solved(g, 1, bob, "1.2.3.4")
	p.Captcha = captchaToken

	if _, err := svc.Submit(context.Background(), req(), p); domain.CodeOf(err) != domain.CodeChallenge ||
		!strings.Contains(err.Error(), "human verification failed") {
		t.Fatalf("failed check: %v", err)
	}

	for range 3 {
		_, err := svc.Submit(context.Background(), req(), p)
		if domain.CodeOf(err) != domain.CodeChallenge || !strings.Contains(err.Error(), "already used") {
			t.Fatalf("resent: %v", err)
		}
	}

	if captcha.calls != 1 || sub.calls != 0 {
		t.Fatalf("turnstile calls %d, claims sent %d", captcha.calls, sub.calls)
	}

	// The failed check took no per-IP slot: a new challenge from the same
	// network still claims.
	captcha.ok = true
	p = solved(g, 1, bob, "1.2.3.4")
	p.Captcha = captchaToken

	if _, err := svc.Submit(context.Background(), req(), p); err != nil || captcha.calls != 2 || sub.calls != 1 {
		t.Fatalf("new challenge: %v, turnstile calls %d, claims sent %d", err, captcha.calls, sub.calls)
	}
}

// A claim refused after its challenge was used up (here: the address
// already claimed) leaves the challenge used and takes no per-IP slot; a
// claim that definitely did not land gives its slot back.
func TestShared_SlotOnlyForClaimsThatMayLand(t *testing.T) {
	g := newGuard(t, GuardOptions{PerIPLimit: 1})
	chain := sharedChain()
	chain.hasClaimed = true
	sub := &fakeSubmitter{}
	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, chain, sub, g, nil)

	p := solved(g, 1, bob, "1.2.3.4")
	if _, err := svc.Submit(context.Background(), req(), p); domain.CodeOf(err) != domain.CodeAlreadyClaimed {
		t.Fatalf("claimed: %v", err)
	}

	chain.hasClaimed = false

	if _, err := svc.Submit(context.Background(), req(), p); domain.CodeOf(err) != domain.CodeChallenge {
		t.Fatalf("challenge reused: %v", err)
	}

	sub.err = domain.Errorf(domain.CodeChain, "rejected")

	if _, err := svc.Submit(context.Background(), req(), solved(g, 1, bob, "1.2.3.4")); domain.CodeOf(err) !=
		domain.CodeChain {
		t.Fatalf("rejected: %v", err)
	}

	sub.err = nil

	if _, err := svc.Submit(context.Background(), req(), solved(g, 1, bob, "1.2.3.4")); err != nil {
		t.Fatalf("the network's slot was not free: %v", err)
	}

	if _, err := svc.Submit(context.Background(), req(), solved(g, 1, bob, "1.2.3.4")); domain.CodeOf(err) !=
		domain.CodeRateLimited {
		t.Fatalf("per-IP limit: %v", err)
	}
}

// Take only follows Use: a challenge that was never used up takes no slot.
func TestShared_TakeNeedsAUsedChallenge(t *testing.T) {
	g := newGuard(t, GuardOptions{PerIPLimit: 1})

	if _, err := g.Take(1, solved(g, 1, bob, "1.2.3.4")); domain.CodeOf(err) != domain.CodeChallenge {
		t.Fatalf("unused challenge: %v", err)
	}
}

func TestPow_LeadingZeroBits(t *testing.T) {
	if leadingZeroBits([]byte{0, 0x0f}) != 12 || leadingZeroBits([]byte{0x80}) != 0 ||
		leadingZeroBits([]byte{0, 0}) != 16 {
		t.Fatal("leadingZeroBits")
	}
	// Cross-check vector for the web client (sha256 of the PoW message).
	if !PowOK("1.2.8.aa.bb", bob, SolvePow("1.2.8.aa.bb", bob, 8), 8) {
		t.Fatal("SolvePow")
	}
}

// When the outcome is unknown (timeout, client gone after broadcast) the
// claim may still land, so the per-IP slot stays used.
func TestShared_UnknownOutcomeKeepsSlot(t *testing.T) {
	g := newGuard(t, GuardOptions{PerIPLimit: 1})
	sub := &fakeSubmitter{err: context.DeadlineExceeded}

	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, sharedChain(), sub, g, nil)
	if _, err := svc.Submit(context.Background(), req(), solved(g, 1, bob, "ip")); domain.CodeOf(err) != domain.CodeChain {
		t.Fatal(err)
	}

	sub.err = nil

	_, err := svc.Submit(context.Background(), req(), solved(g, 1, bob, "ip"))
	if domain.CodeOf(err) != domain.CodeRateLimited {
		t.Fatalf("slot was released after an unknown outcome: %v", err)
	}
}

func TestShared_BindIP(t *testing.T) {
	sub := &fakeSubmitter{}
	g := newGuard(t, GuardOptions{BindIP: true})
	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, sharedChain(), sub, g, nil)

	// Solved on one network, sent from another.
	p := solved(g, 1, bob, "1.2.3.4")
	p.ClientIP = "5.6.7.8"

	_, err := svc.Submit(context.Background(), req(), p)
	if domain.CodeOf(err) != domain.CodeChallenge || !strings.Contains(err.Error(), "network that fetched it") {
		t.Fatalf("moved challenge: %v", err)
	}

	if _, err := svc.Submit(context.Background(), req(), solved(g, 1, bob, "1.2.3.4")); err != nil {
		t.Fatalf("same network: %v", err)
	}

	// Without BindIP the network does not matter.
	loose := newGuard(t, GuardOptions{})
	p = solved(loose, 1, bob, "1.2.3.4")
	p.ClientIP = "5.6.7.8"

	svc = NewClaims(Options{ChainID: chainID, Realm: realm}, sharedChain(), &fakeSubmitter{}, loose, nil)
	if _, err := svc.Submit(context.Background(), req(), p); err != nil {
		t.Fatalf("unbound: %v", err)
	}
}

// A forged challenge is refused before any chain query.
func TestShared_PrecheckBeforeChainQueries(t *testing.T) {
	g := newGuard(t, GuardOptions{})
	c := &countingChain{fakeChain: sharedChain()}
	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, c, &fakeSubmitter{}, g, nil)

	p := solved(g, 1, bob, "ip")
	p.Nonce = "0"

	if _, err := svc.Submit(context.Background(), req(), p); domain.CodeOf(err) != domain.CodeChallenge {
		t.Fatalf("bad proof of work: %v", err)
	}

	if c.queries != 0 {
		t.Fatalf("%d chain queries before the proof of work was checked", c.queries)
	}
}

// A challenge already used is refused before any chain query or Turnstile
// call: one proof of work cannot be replayed to make the keeper spend them.
func TestShared_UsedChallengeBeforeChainQueries(t *testing.T) {
	captcha := &fakeCaptcha{ok: true}
	g := newGuard(t, GuardOptions{Captcha: captcha})
	c := &countingChain{fakeChain: sharedChain()}
	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, c, &fakeSubmitter{}, g, nil)

	p := solved(g, 1, bob, "ip")
	p.Captcha = captchaToken

	if _, err := svc.Submit(context.Background(), req(), p); err != nil {
		t.Fatal(err)
	}

	queries, calls := c.queries, captcha.calls

	_, err := svc.Submit(context.Background(), req(), p)
	if domain.CodeOf(err) != domain.CodeChallenge || !strings.Contains(err.Error(), "already used") {
		t.Fatalf("replay: %v", err)
	}

	if c.queries != queries || captcha.calls != calls {
		t.Fatalf("replay cost %d chain queries and %d captcha calls", c.queries-queries, captcha.calls-calls)
	}
}

func TestShared_CaptchaGetsTheRemoteIP(t *testing.T) {
	captcha := &fakeCaptcha{ok: true}
	g := newGuard(t, GuardOptions{Captcha: captcha})
	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, sharedChain(), &fakeSubmitter{}, g, nil)

	p := solved(g, 1, bob, "2001:db8:1:2::/64")
	p.RemoteIP, p.Captcha = "2001:db8:1:2::7", "token"

	if _, err := svc.Submit(context.Background(), req(), p); err != nil || captcha.remote != "2001:db8:1:2::7" {
		t.Fatalf("%v remote=%q", err, captcha.remote)
	}
}

// The Turnstile token is checked against the claim's challenge: its cData
// must be the lowercase hex SHA-256 of the challenge string.
func TestShared_CaptchaIsBoundToTheChallenge(t *testing.T) {
	captcha := &fakeCaptcha{ok: true}
	g := newGuard(t, GuardOptions{Captcha: captcha})
	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, sharedChain(), &fakeSubmitter{}, g, nil)

	p := solved(g, 1, bob, "ip")
	p.Captcha = captchaToken

	if _, err := svc.Submit(context.Background(), req(), p); err != nil {
		t.Fatal(err)
	}

	sum := sha256.Sum256([]byte(p.Challenge))
	if want := hex.EncodeToString(sum[:]); captcha.cdata != want || CaptchaData(p.Challenge) != want ||
		len(want) != 64 {
		t.Fatalf("cdata %q, want %q", captcha.cdata, want)
	}

	// A token the verifier refuses (cData of another challenge) fails the
	// claim with challenge_failed.
	captcha.ok = false
	p = solved(g, 1, carol, "ip")
	p.Captcha = captchaToken

	if _, err := svc.Submit(context.Background(), domain.ClaimRequest{
		CampaignID: 1, PubKey: link1, Recipient: carol, Signature: sigCarol,
	}, p); domain.CodeOf(err) != domain.CodeChallenge {
		t.Fatalf("refused token: %v", err)
	}
}

type countingChain struct {
	*fakeChain
	queries int
}

func (c *countingChain) Campaign(ctx context.Context, id uint64) (*domain.Campaign, error) {
	c.queries++

	return c.fakeChain.Campaign(ctx, id)
}

func (c *countingChain) Link(ctx context.Context, id uint64, pubKey string) (*domain.Link, error) {
	c.queries++

	return c.fakeChain.Link(ctx, id, pubKey)
}

func (c *countingChain) HasClaimed(ctx context.Context, id uint64, addr string) (bool, error) {
	c.queries++

	return c.fakeChain.HasClaimed(ctx, id, addr)
}

// A shared claim without a challenge, or failing human verification, costs
// one chain query (the campaign), not the link and recipient lookups.
func TestShared_BotChecksBeforeLinkQueries(t *testing.T) {
	captcha := &fakeCaptcha{}
	g := newGuard(t, GuardOptions{Captcha: captcha})

	for name, proof := range map[string]func() domain.ClaimProof{
		"no challenge": func() domain.ClaimProof { return domain.ClaimProof{} },
		"no captcha":   func() domain.ClaimProof { return solved(g, 1, bob, "ip") },
		"bad captcha": func() domain.ClaimProof {
			p := solved(g, 1, bob, "ip")
			p.Captcha = captchaToken

			return p
		},
	} {
		c := &countingChain{fakeChain: sharedChain()}
		sub := &fakeSubmitter{}
		svc := NewClaims(Options{ChainID: chainID, Realm: realm}, c, sub, g, nil)

		_, err := svc.Submit(context.Background(), req(), proof())
		if domain.CodeOf(err) != domain.CodeChallenge || c.queries != 1 || sub.calls != 0 {
			t.Fatalf("%s: %v queries=%d calls=%d", name, err, c.queries, sub.calls)
		}
	}

	// A valid claim: one captcha call, then the link and recipient lookups.
	captcha.ok, captcha.calls = true, 0
	c := &countingChain{fakeChain: sharedChain()}
	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, c, &fakeSubmitter{}, g, nil)

	p := solved(g, 1, bob, "ip")
	p.Captcha = captchaToken

	if _, err := svc.Submit(context.Background(), req(), p); err != nil || c.queries != 3 || captcha.calls != 1 {
		t.Fatalf("%v queries=%d captcha=%d", err, c.queries, captcha.calls)
	}
}

// Shared claims tell the submitter so a failure on chain holds back the
// recipient too.
func TestShared_BudgetMarksSharedClaims(t *testing.T) {
	g := newGuard(t, GuardOptions{})
	sub := &fakeSubmitter{}
	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, sharedChain(), sub, g, nil)

	if _, err := svc.Submit(context.Background(), req(), solved(g, 1, bob, "ip")); err != nil || !sub.budget.Shared {
		t.Fatalf("%v %+v", err, sub.budget)
	}
}

// A shared campaign whose claim window already holds the realm's hourly
// limit is refused with rate_limited and the window's end, before the
// human verification, the per-IP slot and the submitter.
func TestShared_HourlyLimitWindowFull(t *testing.T) {
	const start = 1_800_000_000

	captcha := &fakeCaptcha{ok: true}
	g := newGuard(t, GuardOptions{Captcha: captcha, PerIPLimit: 1})
	c := sharedChain()
	c.config.SharedClaimsPerHour = 2
	c.campaign.WindowStart, c.campaign.WindowClaims = start, 2
	sub := &fakeSubmitter{}
	now := time.Unix(start+domain.ClaimWindowSeconds-1, 0)
	svc := NewClaims(Options{ChainID: chainID, Realm: realm, Now: func() time.Time { return now }}, c, sub, g, nil)

	p := solved(g, 1, bob, "ip")
	p.Captcha = captchaToken

	_, err := svc.Submit(context.Background(), req(), p)
	if domain.CodeOf(err) != domain.CodeRateLimited || !strings.Contains(err.Error(), "its 2 claims of the hour") ||
		!strings.Contains(err.Error(), "try again after 1800003600") {
		t.Fatalf("full window: %v", err)
	}

	if sub.calls != 0 || captcha.calls != 0 || c.configs != 1 {
		t.Fatalf("calls=%d captcha=%d configs=%d", sub.calls, captcha.calls, c.configs)
	}

	// The window ends: the same challenge and IP still pass (neither was
	// spent by the refusal).
	now = time.Unix(start+domain.ClaimWindowSeconds, 0)

	if _, err := svc.Submit(context.Background(), req(), p); err != nil || sub.calls != 1 {
		t.Fatalf("window over: %v calls=%d", err, sub.calls)
	}
}

// Room left in the window, an expired window or an empty one pass; only a
// window with claims reads the realm configuration.
func TestShared_HourlyLimitRoomLeft(t *testing.T) {
	const start = 1_800_000_000

	for _, tc := range []struct {
		name          string
		claims, limit int64
		now           int64
		configs       int
	}{
		{"room left", 299, 300, start + 60, 1},
		{"window expired", 300, 300, start + domain.ClaimWindowSeconds, 0},
		{"no window yet", 0, 300, start, 0},
	} {
		g := newGuard(t, GuardOptions{})
		c := sharedChain()
		c.config.SharedClaimsPerHour = tc.limit
		c.campaign.WindowStart, c.campaign.WindowClaims = start, tc.claims
		sub := &fakeSubmitter{}
		now := time.Unix(tc.now, 0)
		svc := NewClaims(Options{ChainID: chainID, Realm: realm, Now: func() time.Time { return now }}, c, sub, g, nil)

		if _, err := svc.Submit(context.Background(), req(), solved(g, 1, bob, "ip")); err != nil ||
			sub.calls != 1 || c.configs != tc.configs {
			t.Errorf("%s: %v calls=%d configs=%d", tc.name, err, sub.calls, c.configs)
		}
	}
}

// The hourly limit applies to shared campaigns only: a fixed campaign with
// window fields set is relayed without reading the configuration.
func TestShared_HourlyLimitOnlyForShared(t *testing.T) {
	const start = 1_800_000_000

	c := activeChain()
	c.config.SharedClaimsPerHour = 1
	c.campaign.WindowStart, c.campaign.WindowClaims = start, 5
	svc := NewClaims(Options{
		ChainID: chainID, Realm: realm, Now: func() time.Time { return time.Unix(start+1, 0) },
	}, c, &fakeSubmitter{}, nil, nil)

	if _, err := svc.Submit(context.Background(), req(), noProof); err != nil || c.configs != 0 {
		t.Fatalf("%v configs=%d", err, c.configs)
	}
}

// A configuration that cannot be read fails the claim as unavailable.
func TestShared_HourlyLimitConfigUnreadable(t *testing.T) {
	const start = 1_800_000_000

	g := newGuard(t, GuardOptions{})
	c := sharedChain()
	c.config = nil
	c.campaign.WindowStart, c.campaign.WindowClaims = start, 1
	sub := &fakeSubmitter{}
	svc := NewClaims(Options{
		ChainID: chainID, Realm: realm, Now: func() time.Time { return time.Unix(start+1, 0) },
	}, c, sub, g, nil)

	_, err := svc.Submit(context.Background(), req(), solved(g, 1, bob, "ip"))
	if domain.CodeOf(err) != domain.CodeUnavailable || sub.calls != 0 {
		t.Fatalf("%v calls=%d", err, sub.calls)
	}
}
