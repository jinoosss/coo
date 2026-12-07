package service

import (
	"context"
	"errors"
	"math/big"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
)

const (
	chainID    = "dev"
	realm      = "gno.land/r/jinoosss/coo"
	bob        = "g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq"
	keeperAddr = "g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx"
	link1      = "2e18c3a488268dc655ce7efcfcdd78ef29fd4bcadfe6f5bf741228dac2e19811"
	sigBob     = "92c78b74124fd24773d500cc2b58c317d9ca4f20336068b8806363189668eb8a" +
		"7b2ca154ee11dac7c131344d43d382ac0140cfe8219d74bc8da3200f1d01a201"
)

type fakeChain struct {
	campaign   *domain.Campaign
	link       *domain.Link
	config     *domain.RealmConfig
	configs    int // Config reads
	hasClaimed bool
	balance    int64
	err        error
}

func (f *fakeChain) Config(context.Context) (*domain.RealmConfig, error) {
	f.configs++

	return f.config, f.err
}

func (f *fakeChain) HasClaimed(context.Context, uint64, string) (bool, error) {
	return f.hasClaimed, f.err
}

func (f *fakeChain) Balance(context.Context, string) (int64, error) { return f.balance, f.err }

func (f *fakeChain) Campaign(context.Context, uint64) (*domain.Campaign, error) {
	return f.campaign, f.err
}

func (f *fakeChain) Link(context.Context, uint64, string) (*domain.Link, error) { return f.link, f.err }

type fakeSubmitter struct {
	mu     sync.Mutex
	calls  int
	budget port.ClaimBudget // of the last call
	gate   chan struct{}
	err    error
	// outcomes, when set, hears the outcome as the real submitter reports
	// it: a failure on chain, or a landed claim.
	outcomes port.ClaimOutcomes
}

func (f *fakeSubmitter) Address() string { return keeperAddr }

func (f *fakeSubmitter) Claim(_ context.Context, _ domain.ClaimRequest, b port.ClaimBudget) (port.ClaimTx, error) {
	f.mu.Lock()
	f.calls++
	f.budget = b
	f.mu.Unlock()

	if f.gate != nil {
		<-f.gate
	}

	if f.err != nil {
		if f.outcomes != nil && errors.Is(f.err, port.ErrFailedOnChain) {
			f.outcomes.FailedOnChain(b.Campaign)
		}

		return port.ClaimTx{}, f.err
	}

	if f.outcomes != nil {
		f.outcomes.Landed(b.Campaign)
	}

	return port.ClaimTx{Hash: "aGFzaA==", Height: 42, Amount: 1000}, nil
}

func activeChain() *fakeChain {
	return &fakeChain{
		campaign: &domain.Campaign{
			ID: 1, Asset: domain.AssetNative, Mode: "fixed", AmountPerClaim: 1000, ClaimFee: 50_000, MaxClaims: 3,
			Status: "active",
		},
		link:   &domain.Link{PubKey: link1, Amount: 1000},
		config: &domain.RealmConfig{ChainID: chainID, ClaimFee: 50_000, SharedClaimsPerHour: 300},
	}
}

func req() domain.ClaimRequest {
	return domain.ClaimRequest{CampaignID: 1, PubKey: link1, Recipient: bob, Signature: sigBob}
}

func newSvc(c *fakeChain, s *fakeSubmitter, minClaimFee int64) *Claims {
	return NewClaims(Options{ChainID: chainID, Realm: realm, MinClaimFee: minClaimFee}, c, s, nil, nil)
}

var noProof = domain.ClaimProof{}

func TestSubmit_Success(t *testing.T) {
	sub := &fakeSubmitter{}

	res, err := newSvc(activeChain(), sub, 10).Submit(context.Background(), req(), noProof)
	if err != nil {
		t.Fatal(err)
	}

	if res.Amount != 1000 || res.Height != 42 || res.Recipient != bob || sub.calls != 1 {
		t.Fatalf("unexpected result %+v calls=%d", res, sub.calls)
	}
}

func TestSubmit_RejectsBeforeBroadcast(t *testing.T) {
	cases := []struct {
		name  string
		chain func() *fakeChain
		req   func() domain.ClaimRequest
		min   int64
		code  domain.Code
	}{
		{"bad format", activeChain, func() domain.ClaimRequest {
			r := req()
			r.PubKey = "x"

			return r
		}, 0, domain.CodeInvalid},
		{"recipient is keeper", activeChain, func() domain.ClaimRequest {
			r := req()
			r.Recipient = keeperAddr

			return r
		}, 0, domain.CodeInvalid},
		{"wrong signature", activeChain, func() domain.ClaimRequest {
			r := req()
			r.CampaignID = 2

			return r
		}, 0, domain.CodeBadSignature},
		{"no campaign", func() *fakeChain {
			c := activeChain()
			c.campaign = nil

			return c
		}, req, 0, domain.CodeNotFound},
		{"paused", func() *fakeChain {
			c := activeChain()
			c.campaign.Status = "paused"

			return c
		}, req, 0, domain.CodeInactive},
		{"claim fee too low", activeChain, req, 50_001, domain.CodeFeeTooLow},
		{"unknown link", func() *fakeChain {
			c := activeChain()
			c.link = nil

			return c
		}, req, 0, domain.CodeNotFound},
		{"claimed link", func() *fakeChain {
			c := activeChain()
			c.link.Claimed = true

			return c
		}, req, 0, domain.CodeAlreadyClaimed},
		{"revoked link", func() *fakeChain {
			c := activeChain()
			c.link.Revoked = true

			return c
		}, req, 0, domain.CodeInactive},
		{"shared without guard", func() *fakeChain {
			c := activeChain()
			c.campaign.Mode = "shared"
			c.campaign.Gatekeeper = keeperAddr

			return c
		}, req, 0, domain.CodeUnauthorized},
		{"rpc down", func() *fakeChain {
			c := activeChain()
			c.err = errors.New("dial tcp")

			return c
		}, req, 0, domain.CodeUnavailable},
	}
	for _, c := range cases {
		sub := &fakeSubmitter{}

		_, err := newSvc(c.chain(), sub, c.min).Submit(context.Background(), c.req(), noProof)
		if domain.CodeOf(err) != c.code {
			t.Errorf("%s: got %v, want %s", c.name, err, c.code)
		}

		if sub.calls != 0 {
			t.Errorf("%s: must not broadcast", c.name)
		}
	}
}

func TestSubmit_MapsTxErrors(t *testing.T) {
	sub := &fakeSubmitter{err: domain.Errorf(domain.CodeAlreadyClaimed, "link was already claimed")}

	_, err := newSvc(activeChain(), sub, 0).Submit(context.Background(), req(), noProof)
	if domain.CodeOf(err) != domain.CodeAlreadyClaimed {
		t.Fatalf("got %v", err)
	}

	sub = &fakeSubmitter{err: errors.New("insufficient funds")}

	_, err = newSvc(activeChain(), sub, 0).Submit(context.Background(), req(), noProof)
	if domain.CodeOf(err) != domain.CodeChain {
		t.Fatalf("got %v", err)
	}
}

func TestSubmit_ConcurrentSameLinkIsRejected(t *testing.T) {
	sub := &fakeSubmitter{gate: make(chan struct{})}
	svc := newSvc(activeChain(), sub, 0)
	first := make(chan error, 1)

	go func() {
		_, err := svc.Submit(context.Background(), req(), noProof)
		first <- err
	}()

	deadline := time.Now().Add(2 * time.Second)

	for {
		sub.mu.Lock()
		n := sub.calls
		sub.mu.Unlock()

		if n == 1 {
			break
		}

		if time.Now().After(deadline) {
			t.Fatal("first claim never reached the submitter")
		}

		time.Sleep(time.Millisecond)
	}

	if _, err := svc.Submit(context.Background(), req(), noProof); domain.CodeOf(err) != domain.CodeInProgress {
		t.Fatalf("second claim: got %v", err)
	}

	close(sub.gate)

	if err := <-first; err != nil {
		t.Fatal(err)
	}
	// The lock is released afterwards.
	if _, err := svc.Submit(context.Background(), req(), noProof); err != nil {
		t.Fatalf("after release: %v", err)
	}
}

func TestInfo(t *testing.T) {
	i := newSvc(activeChain(), &fakeSubmitter{}, 7).Info()
	if i.Keeper != keeperAddr || i.ChainID != chainID || i.Realm != realm || i.MinClaimFee != 7 {
		t.Fatalf("%+v", i)
	}
}

type lowBalance bool

func (l lowBalance) Paused() string {
	if l {
		return domain.ReasonLowBalance
	}

	return ""
}

func TestSubmit_LowBalanceRefuses(t *testing.T) {
	sub := &fakeSubmitter{}

	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, activeChain(), sub, nil, lowBalance(true))

	_, err := svc.Submit(context.Background(), req(), noProof)
	if domain.CodeOf(err) != domain.CodeRelayPaused || reasonOf(err) != domain.ReasonLowBalance || sub.calls != 0 {
		t.Fatalf("got %v calls=%d", err, sub.calls)
	}
}

// reasonOf is the reason of a relay_paused error ("" for any other).
func reasonOf(err error) string {
	var de *domain.Error
	if !errors.As(err, &de) {
		return ""
	}

	return de.Reason
}

// Without the keeper role, or above the gas price cap, a new claim is
// refused with relay_paused and the reason before any chain read.
func TestSubmit_RelayHeldRefusesNewClaims(t *testing.T) {
	roles, gas := &fakeRoles{has: true}, &fakeGas{}
	relay := NewRelay(RelayOptions{Roles: roles, Gas: gas, MaxGasPrice: big.NewRat(5, 1)})
	chain := activeChain()
	chain.err = errChainTouched
	sub := &fakeSubmitter{}
	svc := NewClaims(Options{ChainID: chainID, Realm: realm, Relay: relay}, chain, sub, nil, nil)

	gas.set("6")
	relay.CheckGas(context.Background())

	if _, err := svc.Submit(context.Background(), req(), noProof); reasonOf(err) != domain.ReasonGasPriceHigh {
		t.Fatalf("gas price: %v", err)
	}

	gas.set("5")
	relay.CheckGas(context.Background())
	roles.set(false, nil)
	relay.CheckRole(context.Background())

	if _, err := svc.Submit(context.Background(), req(), noProof); reasonOf(err) != domain.ReasonNoKeeperRole ||
		domain.CodeOf(err) != domain.CodeRelayPaused {
		t.Fatalf("keeper role: %v", err)
	}

	if sub.calls != 0 {
		t.Fatalf("%d submissions", sub.calls)
	}
}

// A campaign whose claim period ends within the margin is refused before
// anything is sent: the claim could pass simulation and land too late.
func TestSubmit_ClaimEndMargin(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)

	for _, tc := range []struct {
		left   int64
		refuse bool
	}{{left: 31, refuse: false}, {left: 30, refuse: true}, {left: 5, refuse: true}, {left: 0, refuse: true}} {
		chain := activeChain()
		chain.campaign.ClaimEnd = now.Unix() + tc.left
		sub := &fakeSubmitter{}
		relay := NewRelay(RelayOptions{ClaimEndMargin: 30 * time.Second, Now: func() time.Time { return now }})

		svc := NewClaims(Options{ChainID: chainID, Realm: realm, Relay: relay}, chain, sub, nil, nil)

		_, err := svc.Submit(context.Background(), req(), noProof)
		if tc.refuse != (err != nil) || (tc.refuse && domain.CodeOf(err) != domain.CodeInactive) {
			t.Fatalf("%ds left: %v", tc.left, err)
		}

		if tc.refuse != (sub.calls == 0) {
			t.Fatalf("%ds left: %d submissions", tc.left, sub.calls)
		}

		if !tc.refuse && sub.budget.ClaimEnd != chain.campaign.ClaimEnd {
			t.Fatalf("the budget carries claim end %d", sub.budget.ClaimEnd)
		}
	}
}

func TestSubmit_SealedAmount(t *testing.T) {
	c := activeChain()
	salt := strings.Repeat("ab", 16)
	c.campaign.Mode, c.campaign.AmountPerClaim, c.link.Amount = "sealed", 0, 0
	c.link.Sealed = domain.SealCommit(1, link1, 777, salt) + "0123456789abcdef"
	svc := NewClaims(Options{ChainID: chainID, Realm: realm}, c, &amountSubmitter{}, nil, nil)

	for name, mutate := range map[string]func(*domain.ClaimRequest){
		"no amount":    func(*domain.ClaimRequest) {},
		"wrong amount": func(r *domain.ClaimRequest) { r.Amount, r.Salt = 778, salt },
		"wrong salt":   func(r *domain.ClaimRequest) { r.Amount, r.Salt = 777, strings.Repeat("cd", 16) },
	} {
		r := req()
		mutate(&r)

		if _, err := svc.Submit(context.Background(), r, noProof); domain.CodeOf(err) != domain.CodeBadSignature {
			t.Errorf("%s: %v", name, err)
		}
	}

	r := req()
	r.Amount, r.Salt = 777, strings.ToUpper(salt)

	res, err := svc.Submit(context.Background(), r, noProof)
	if err != nil || res.Amount != 777 || res.Asset != domain.AssetNative {
		t.Fatalf("%+v %v", res, err)
	}
}

// The realm golden (z4 filetest) for SealCommit(1, link1, 600, "a"×32).
func TestSealCommit_MatchesRealm(t *testing.T) {
	got := domain.SealCommit(1, link1, 600, strings.Repeat("a", 32))
	if got != "a3c07631c1eb96fceffe9ebba7823af4" {
		t.Fatal(got)
	}
}

// amountSubmitter returns no amount (e.g. an unparsable tx result).
type amountSubmitter struct{ fakeSubmitter }

func (a *amountSubmitter) Claim(context.Context, domain.ClaimRequest, port.ClaimBudget) (port.ClaimTx, error) {
	return port.ClaimTx{Hash: "h", Height: 1}, nil
}

// A campaign paying less than COO_MIN_CLAIM_FEE is refused, whatever its
// asset, and the recipient is told to claim with their own wallet.
func TestSubmit_MinClaimFeeAppliesToEveryAsset(t *testing.T) {
	c := activeChain()
	c.campaign.Asset, c.campaign.ClaimFee = "gno.land/r/demo/defi/foo20.FOO", 39_999

	sub := &fakeSubmitter{}
	svc := NewClaims(Options{ChainID: chainID, Realm: realm, MinClaimFee: 40_000}, c, sub, nil, nil)

	_, err := svc.Submit(context.Background(), req(), noProof)
	if domain.CodeOf(err) != domain.CodeFeeTooLow || !strings.Contains(err.Error(), "own wallet") ||
		!strings.Contains(err.Error(), "39999 ugnot") || sub.calls != 0 {
		t.Fatalf("claim fee below the floor: %v calls=%d", err, sub.calls)
	}

	c.campaign.ClaimFee = 40_000

	if _, err := svc.Submit(context.Background(), req(), noProof); err != nil {
		t.Fatalf("claim fee at the floor: %v", err)
	}
}

// By default (COO_MIN_CLAIM_FEE=0) every campaign is relayed, even one
// paying no claim fee.
func TestSubmit_NoMinClaimFeeAcceptsAny(t *testing.T) {
	c := activeChain()
	c.campaign.ClaimFee = 0

	if _, err := newSvc(c, &fakeSubmitter{}, 0).Submit(context.Background(), req(), noProof); err != nil {
		t.Fatal(err)
	}
}

// A realm refusal of the hourly limit, from the simulation, reaches the
// client as rate_limited with its retry time.
func TestSubmit_MapsRealmRateLimit(t *testing.T) {
	panicLog := `VM call panic: "coo: rate_limited: this shared link took its 300 claims of the hour; ` +
		`try again after 1800003600"`
	de, _ := domain.FromRealmPanic(panicLog)
	sub := &fakeSubmitter{err: de}

	_, err := newSvc(activeChain(), sub, 0).Submit(context.Background(), req(), noProof)
	if domain.CodeOf(err) != domain.CodeRateLimited || !strings.Contains(err.Error(), "try again after 1800003600") {
		t.Fatalf("got %v", err)
	}
}

func TestSubmit_AssetAllowlist(t *testing.T) {
	c := activeChain()
	sub := &fakeSubmitter{}
	svc := NewClaims(Options{
		ChainID: chainID, Realm: realm, MinClaimFee: 10, Assets: []string{"gno.land/r/demo/defi/foo20.FOO"},
	}, c, sub, nil, nil)

	// Native gifts are always relayed.
	if _, err := svc.Submit(context.Background(), req(), noProof); err != nil {
		t.Fatalf("ugnot: %v", err)
	}

	c.campaign.Asset = "gno.land/r/demo/defi/foo20.FOO"

	if _, err := svc.Submit(context.Background(), req(), noProof); err != nil {
		t.Fatalf("listed token: %v", err)
	}

	c.campaign.Asset = "gno.land/r/evil/token.EVIL"

	_, err := svc.Submit(context.Background(), req(), noProof)
	if domain.CodeOf(err) != domain.CodeAssetNotServed || !strings.Contains(err.Error(), "own wallet") {
		t.Fatalf("unlisted token: %v", err)
	}

	if sub.calls != 2 {
		t.Fatalf("an unlisted token reached the submitter: %d calls", sub.calls)
	}

	if i := svc.Info(); len(i.Assets) != 2 || i.Assets[0] != domain.AssetNative {
		t.Fatalf("info: %v", i.Assets)
	}

	// Default: every asset, and Info says so with nil.
	all := newSvc(c, &fakeSubmitter{}, 10)
	if _, err := all.Submit(context.Background(), req(), noProof); err != nil || all.Info().Assets != nil {
		t.Fatalf("default: %v %v", err, all.Info().Assets)
	}
}

// The realm refuses gifts to itself; such a claim is refused before any
// chain query or broadcast.
func TestSubmit_RejectsTheRealmAsRecipient(t *testing.T) {
	const realmAddr = "g13s4q7t4yuwz0c4usv2746j9f7chdcl9rkedgqv" // gno.land/r/jinoosss/coo

	c := &countingChain{fakeChain: activeChain()}
	sub := &fakeSubmitter{}
	svc := NewClaims(Options{ChainID: chainID, Realm: realm, RealmAddress: realmAddr}, c, sub, nil, nil)

	r := req()
	r.Recipient = realmAddr

	_, err := svc.Submit(context.Background(), r, noProof)
	if domain.CodeOf(err) != domain.CodeInvalid || !strings.Contains(err.Error(), "realm") ||
		c.queries != 0 || sub.calls != 0 {
		t.Fatalf("%v queries=%d calls=%d", err, c.queries, sub.calls)
	}
}
