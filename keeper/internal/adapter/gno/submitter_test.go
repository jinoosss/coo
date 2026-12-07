package gno

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gnolang/gno/gno.land/pkg/sdk/vm"
	gnochain "github.com/gnolang/gno/gnovm/stdlibs/chain"
	abci "github.com/gnolang/gno/tm2/pkg/bft/abci/types"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
)

const testKeeper = "g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx"

// fakeIO simulates claims; pubKeys starting with "bad" fail. Broadcast
// blocks until release is closed (when set), to let claims queue up.
type fakeIO struct {
	mu       sync.Mutex
	batches  [][]string // pubKeys per broadcast
	sims     int
	release  chan struct{}
	started  chan struct{}
	unknown  bool
	notSent  bool // Broadcast fails before sending (e.g. the gas price cap)
	deposits []int64
	failed   int
	funcs    []string // Func of every broadcast message
	// lost: "late" claims that failed on chain; claimed elsewhere, they
	// fail simulation from then on.
	lost    map[string]bool
	singles []string    // pubKeys simulated alone
	onSim   func(n int) // called with the message count of each simulation
}

// arg is m.Args[i], or "" when m has fewer arguments.
func arg(m vm.MsgCall, i int) string {
	if i < len(m.Args) {
		return m.Args[i]
	}

	return ""
}

func (f *fakeIO) Simulate(_ context.Context, msgs []vm.MsgCall, _ int64) (int64, string, error) {
	if f.onSim != nil {
		f.onSim(len(msgs))
	}

	f.mu.Lock()
	defer f.mu.Unlock()

	f.sims++

	if len(msgs) == 1 {
		f.singles = append(f.singles, arg(msgs[0], 1))
	}

	for _, m := range msgs {
		if strings.HasPrefix(arg(m, 1), "bad") {
			return 0, "coo: bad_signature: signature does not match the link key", nil
		}

		if f.lost[arg(m, 1)] {
			return 0, "coo: already_claimed: link already claimed", nil
		}
	}

	return 11_000_000 + 5_500_000*int64(len(msgs)), "", nil
}

func (f *fakeIO) Broadcast(_ context.Context, msgs []vm.MsgCall, _ int64) (*broadcastResult, error) {
	if f.started != nil {
		f.started <- struct{}{}
	}

	if f.release != nil {
		<-f.release
	}

	f.mu.Lock()
	unknown := f.unknown
	f.mu.Unlock()

	if unknown {
		return nil, errors.New("connection reset")
	}

	if f.notSent {
		return nil, domain.Errorf(domain.CodeUnavailable, "gas price above the cap")
	}

	f.mu.Lock()
	defer f.mu.Unlock()

	for _, m := range msgs { // passes simulation, then fails on chain (e.g. claimed meanwhile)
		if strings.HasPrefix(arg(m, 1), "late") {
			f.failed++

			if f.lost == nil {
				f.lost = map[string]bool{}
			}

			f.lost[arg(m, 1)] = true

			return &broadcastResult{Height: 99, Log: "coo: already_claimed: link already claimed"},
				errors.New("deliver tx failed")
		}
	}

	var keys []string

	res := &broadcastResult{
		Hash: "h", Height: int64(len(f.batches) + 1), Amounts: map[string]int64{},
	}

	for _, m := range msgs {
		keys = append(keys, arg(m, 1))
		res.Amounts[arg(m, 1)+"|"+arg(m, 2)] = 7
		f.deposits = append(f.deposits, m.MaxDeposit.AmountOf("ugnot"))

		f.funcs = append(f.funcs, m.Func+"("+m.Args[0]+")")
	}

	f.batches = append(f.batches, keys)

	return res, nil
}

func newTestSubmitter(t *testing.T, io chainIO, batch int) *Submitter {
	t.Helper()

	s, err := newSubmitter(io, testKeeper, SubmitterOptions{
		Realm: "gno.land/r/jinoosss/coo", GasWanted: 25_000_000, MaxBatch: batch, MaxDeposit: "1000000ugnot",
	})
	if err != nil {
		t.Fatal(err)
	}

	return s
}

func claimReq(pk string) domain.ClaimRequest {
	return domain.ClaimRequest{
		CampaignID: 1, PubKey: pk, Recipient: "g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq", Signature: "s",
	}
}

// Claims arriving while a tx is in flight go out together in the next one.
func TestSubmitter_GroupCommit(t *testing.T) {
	io := &fakeIO{release: make(chan struct{}), started: make(chan struct{}, 10)}
	s := newTestSubmitter(t, io, 3)
	budget := port.ClaimBudget{}

	var wg sync.WaitGroup

	errs := make(chan error, 10)
	submit := func(pk string) {
		defer wg.Done()

		tx, err := s.Claim(context.Background(), claimReq(pk), budget)
		if err == nil && tx.Amount != 7 {
			err = errors.New("amount not taken from the Claimed event")
		}

		errs <- err
	}

	wg.Add(1)

	go submit("first")

	<-io.started // "first" is broadcasting; the next four queue up

	for _, pk := range []string{"a", "b", "c", "d"} {
		wg.Add(1)

		go submit(pk)
	}

	waitQueued(t, s, 4)
	close(io.release)
	wg.Wait()
	close(errs)

	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}

	got := make([]int, 0, len(io.batches))
	for _, b := range io.batches {
		got = append(got, len(b))
	}

	if len(got) != 3 || got[0] != 1 || got[1] != 3 || got[2] != 1 {
		t.Fatalf("batch sizes %v, want [1 3 1]", got)
	}

	for _, d := range io.deposits {
		if d != 1_000_000 { // the configured MaxDeposit
			t.Fatalf("deposit cap %d", d)
		}
	}
}

// Without a configured cap a Claim message names no storage deposit, so the
// chain's default applies; with one, every message carries it.
func TestSubmitter_MaxDepositIsOptional(t *testing.T) {
	for _, tc := range []struct {
		cap  string
		want string
	}{{"", ""}, {"250000ugnot", "250000ugnot"}} {
		s, err := newSubmitter(&fakeIO{}, testKeeper, SubmitterOptions{
			Realm: "gno.land/r/jinoosss/coo", GasWanted: 25_000_000, MaxDeposit: tc.cap,
		})
		if err != nil {
			t.Fatal(err)
		}

		msgs, _ := s.msgs([]*job{{req: claimReq("a")}, {req: claimReq("b")}})
		for _, m := range msgs {
			if m.MaxDeposit.String() != tc.want || (tc.cap == "" && m.MaxDeposit != nil) {
				t.Fatalf("cap %q: message deposit %q", tc.cap, m.MaxDeposit)
			}

			if err := m.ValidateBasic(); err != nil {
				t.Fatalf("cap %q: %v", tc.cap, err)
			}
		}
	}

	if _, err := newSubmitter(&fakeIO{}, testKeeper, SubmitterOptions{MaxDeposit: "lots"}); err == nil {
		t.Fatal("a malformed cap was accepted")
	}
}

// A transaction of several claims rejected in simulation falls back to one
// transaction per claim: the bad claim is answered alone, the others land.
func TestSubmitter_RejectedBatchFallsBackToSingles(t *testing.T) {
	io := &fakeIO{release: make(chan struct{}), started: make(chan struct{}, 10)}
	s := newTestSubmitter(t, io, 8)
	results := map[string]error{}

	var (
		mu sync.Mutex
		wg sync.WaitGroup
	)

	submit := func(pk string) {
		defer wg.Done()

		_, err := s.Claim(context.Background(), claimReq(pk), port.ClaimBudget{})

		mu.Lock()
		results[pk] = err
		mu.Unlock()
	}

	wg.Add(1)

	go submit("first")

	<-io.started

	for _, pk := range []string{"ok1", "bad", "ok2"} {
		wg.Add(1)

		go submit(pk)
	}

	waitQueued(t, s, 3)
	close(io.release)
	wg.Wait()

	if results["ok1"] != nil || results["ok2"] != nil || results["first"] != nil {
		t.Fatalf("%v", results)
	}

	if domain.CodeOf(results["bad"]) != domain.CodeBadSignature {
		t.Fatalf("bad: %v", results["bad"])
	}

	// first, then ok1 and ok2 alone (bad never broadcast).
	if len(io.batches) != 3 || len(io.batches[1]) != 1 || len(io.batches[2]) != 1 {
		t.Fatalf("broadcasts %v", io.batches)
	}

	// A failed simulation alone holds nothing back.
	if _, err := s.Claim(context.Background(), claimReq("ok3"), port.ClaimBudget{}); err != nil {
		t.Fatal(err)
	}
}

// An unknown outcome is a plain error (the claim may have landed).
func TestSubmitter_UnknownOutcome(t *testing.T) {
	s := newTestSubmitter(t, &fakeIO{unknown: true}, 8)
	_, err := s.Claim(context.Background(), claimReq("x"), port.ClaimBudget{})

	var de *domain.Error
	if err == nil || errors.As(err, &de) {
		t.Fatalf("want a plain error, got %v", err)
	}
}

// A claim whose outcome is unknown holds its link back for a while: it may
// still land, and a retry would pass simulation meanwhile. A retry already
// queued behind it is answered without being simulated.
func TestSubmitter_UnknownOutcomeHoldsTheLink(t *testing.T) {
	io := &fakeIO{unknown: true, release: make(chan struct{}), started: make(chan struct{}, 10)}
	s := newTestSubmitter(t, io, 8)
	first, queued := make(chan error, 1), make(chan error, 1)

	go func() {
		_, err := s.Claim(context.Background(), claimReq("x"), port.ClaimBudget{})
		first <- err
	}()

	<-io.started

	go func() {
		_, err := s.Claim(context.Background(), claimReq("x"), port.ClaimBudget{})
		queued <- err
	}()

	waitQueued(t, s, 1)
	close(io.release)

	var de *domain.Error
	if err := <-first; err == nil || errors.As(err, &de) {
		t.Fatalf("first: want a plain error, got %v", err)
	}

	if err := <-queued; domain.CodeOf(err) != domain.CodeInProgress || errors.Is(err, port.ErrFailedOnChain) {
		t.Fatalf("queued retry: %v", err)
	}

	io.mu.Lock()
	sims := io.sims
	io.mu.Unlock()

	if sims != 1 {
		t.Fatalf("the queued retry was simulated: %d simulations", sims)
	}

	if _, err := s.Claim(context.Background(), claimReq("x"), port.ClaimBudget{}); domain.CodeOf(err) !=
		domain.CodeInProgress {
		t.Fatalf("retry: %v", err)
	}

	s.mu.Lock()
	s.now = func() time.Time { return time.Now().Add(2 * time.Minute) }
	s.mu.Unlock()

	io.mu.Lock()
	io.unknown = false
	io.mu.Unlock()

	if _, err := s.Claim(context.Background(), claimReq("x"), port.ClaimBudget{}); err != nil {
		t.Fatalf("after the hold: %v", err)
	}
}

// An error raised before anything was sent is a definite failure.
func TestSubmitter_NotSent(t *testing.T) {
	s := newTestSubmitter(t, &fakeIO{notSent: true}, 8)
	_, err := s.Claim(context.Background(), claimReq("x"), port.ClaimBudget{})

	var de *domain.Error
	if !errors.As(err, &de) || de.Code != domain.CodeUnavailable {
		t.Fatalf("want unavailable, got %v", err)
	}
}

func waitQueued(t *testing.T, s *Submitter, n int) {
	t.Helper()

	for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
		s.mu.Lock()
		q := len(s.queue)
		s.mu.Unlock()

		if q >= n {
			return
		}
	}

	t.Fatalf("queue never reached %d", n)
}

// A batch that reverts on chain falls back to one transaction per claim:
// the claim that now fails is answered and held back, the rest land alone.
func TestSubmitter_RevertedBatchFallsBackToSingles(t *testing.T) {
	io := &fakeIO{release: make(chan struct{}), started: make(chan struct{}, 10)}
	s := newTestSubmitter(t, io, 8)
	results := map[string]error{}

	var (
		mu sync.Mutex
		wg sync.WaitGroup
	)

	submit := func(pk string) {
		defer wg.Done()

		_, err := s.Claim(context.Background(), claimReq(pk), port.ClaimBudget{})

		mu.Lock()
		results[pk] = err
		mu.Unlock()
	}

	wg.Add(1)

	go submit("first")

	<-io.started

	for _, pk := range []string{"ok1", "late", "ok2"} {
		wg.Add(1)

		go submit(pk)
	}

	waitQueued(t, s, 3)
	close(io.release)
	wg.Wait()

	if results["ok1"] != nil || results["ok2"] != nil || results["first"] != nil {
		t.Fatalf("%v", results)
	}

	if domain.CodeOf(results["late"]) != domain.CodeAlreadyClaimed || !errors.Is(results["late"], port.ErrFailedOnChain) {
		t.Fatalf("late: want already_claimed, failed on chain, got %v", results["late"])
	}

	// first, then ok1 and ok2 alone; late failed in simulation alone.
	if io.failed != 1 || len(io.batches) != 3 || len(io.batches[1]) != 1 || len(io.batches[2]) != 1 {
		t.Fatalf("failed broadcasts %d, batches %v", io.failed, io.batches)
	}

	// The culprit's link is held back for a while.
	_, err := s.Claim(context.Background(), claimReq("late"), port.ClaimBudget{})
	if domain.CodeOf(err) != domain.CodeRateLimited {
		t.Fatalf("held back link: %v", err)
	}

	s.mu.Lock()
	s.now = func() time.Time { return time.Now().Add(2 * time.Minute) }
	s.mu.Unlock()

	if _, err := s.Claim(context.Background(), claimReq("late"), port.ClaimBudget{}); domain.CodeOf(err) !=
		domain.CodeAlreadyClaimed {
		t.Fatalf("after the hold-back: %v", err)
	}
}

// A client giving up early neither aborts the in-flight tx nor stalls the queue.
func TestSubmitter_CancelledRequestDoesNotStallQueue(t *testing.T) {
	io := &fakeIO{release: make(chan struct{}), started: make(chan struct{}, 10)}
	s := newTestSubmitter(t, io, 8)
	ctx, cancel := context.WithCancel(context.Background())
	errs := make(chan error, 2)

	go func() {
		_, err := s.Claim(ctx, claimReq("leaver"), port.ClaimBudget{})
		errs <- err
	}()

	<-io.started

	go func() {
		_, err := s.Claim(context.Background(), claimReq("stayer"), port.ClaimBudget{})
		errs <- err
	}()

	waitQueued(t, s, 1)
	cancel()

	if err := <-errs; err == nil {
		t.Fatal("the cancelled request should return early")
	}

	close(io.release)

	if err := <-errs; err != nil {
		t.Fatalf("stayer: %v", err)
	}

	if len(io.batches) != 2 {
		t.Fatalf("broadcasts %v", io.batches)
	}
}

// After a claim of a campaign failed on chain, that campaign's claims go
// one per transaction for a while; other campaigns still batch.
func TestSubmitter_HeldBackCampaignGoesAlone(t *testing.T) {
	io := &fakeIO{}
	s := newTestSubmitter(t, io, 8)

	if _, err := s.Claim(context.Background(), claimReq("late"), port.ClaimBudget{}); !errors.Is(err,
		port.ErrFailedOnChain) {
		t.Fatalf("late must fail on chain: %v", err)
	}

	io.release, io.started = make(chan struct{}), make(chan struct{}, 10)

	var wg sync.WaitGroup

	submit := func(campaign uint64, pk string) {
		wg.Add(1)

		go func() {
			defer wg.Done()

			r := claimReq(pk)
			r.CampaignID = campaign

			if _, err := s.Claim(context.Background(), r, port.ClaimBudget{}); err != nil {
				t.Errorf("%s: %v", pk, err)
			}
		}()
	}

	submit(2, "first")
	<-io.started

	submit(1, "a1")
	waitQueued(t, s, 1)
	submit(1, "b1")
	waitQueued(t, s, 2)
	submit(2, "c2")
	waitQueued(t, s, 3)
	submit(2, "d2")
	waitQueued(t, s, 4)

	close(io.release)
	wg.Wait()

	// first | a1 | b1 | c2+d2
	sizes := make([]int, 0, len(io.batches))
	for _, b := range io.batches {
		sizes = append(sizes, len(b))
	}

	if len(sizes) != 4 || sizes[1] != 1 || sizes[2] != 1 || sizes[3] != 2 {
		t.Fatalf("batches %v", io.batches)
	}

	s.mu.Lock()
	s.now = func() time.Time { return time.Now().Add(11 * time.Minute) }
	alone := s.alone(&job{req: claimReq("x")})
	s.mu.Unlock()

	if alone {
		t.Fatal("the campaign is still held back from batching")
	}
}

// Shared claims are held back by recipient: every recipient of a shared
// campaign signs with the same link.
func TestCoolKey(t *testing.T) {
	r := claimReq("pk")
	if coolKey(r, port.ClaimBudget{}) != "1/l/pk" ||
		coolKey(r, port.ClaimBudget{Shared: true}) != "1/r/g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq" {
		t.Fatal(coolKey(r, port.ClaimBudget{}), coolKey(r, port.ClaimBudget{Shared: true}))
	}
}

// A requester that gave up while its batch failed is not simulated or sent
// again.
func TestSubmitter_FallbackSkipsGoneRequesters(t *testing.T) {
	io := &fakeIO{release: make(chan struct{}), started: make(chan struct{}, 10)}
	s := newTestSubmitter(t, io, 8)
	ctx, cancel := context.WithCancel(context.Background())
	errs := make(chan error, 4)

	var once sync.Once

	io.onSim = func(n int) {
		if n > 1 { // the batch: the leaver gives up meanwhile
			once.Do(cancel)
		}
	}

	submit := func(ctx context.Context, pk string) {
		go func() {
			_, err := s.Claim(ctx, claimReq(pk), port.ClaimBudget{})
			errs <- err
		}()
	}

	submit(context.Background(), "first")
	<-io.started

	submit(ctx, "leaver")
	waitQueued(t, s, 1)
	submit(context.Background(), "bad")
	waitQueued(t, s, 2)
	submit(context.Background(), "ok")
	waitQueued(t, s, 3)

	close(io.release)

	for range 4 {
		<-errs
	}

	io.mu.Lock()
	defer io.mu.Unlock()

	for _, pk := range io.singles {
		if pk == "leaver" {
			t.Fatalf("the leaver was simulated again: %v", io.singles)
		}
	}

	if len(io.batches) != 2 || io.batches[1][0] != "ok" {
		t.Fatalf("batches %v", io.batches)
	}
}

func TestReadEvents_OnlyTheRealm(t *testing.T) {
	const coo = "gno.land/r/jinoosss/coo"

	claimed := func(pkg string, amount string) abci.Event {
		return gnochain.Event{Type: "Claimed", PkgPath: pkg, Attributes: []gnochain.EventAttribute{
			{Key: "pubKey", Value: "pk"}, {Key: "recipient", Value: "g1r"}, {Key: "amount", Value: amount},
		}}
	}

	out := &broadcastResult{Amounts: map[string]int64{}}
	readEvents(out, []abci.Event{claimed("gno.land/r/evil/token", "999"), claimed(coo, "5")}, coo)

	if out.Amounts["pk|g1r"] != 5 {
		t.Fatalf("%v", out.Amounts)
	}
}

func TestRealmAddress(t *testing.T) {
	// ConfigJSON().address of the realm on a gnodev chain.
	if got := RealmAddress("gno.land/r/jinoosss/coo"); got != "g13s4q7t4yuwz0c4usv2746j9f7chdcl9rkedgqv" {
		t.Fatal(got)
	}

	if RealmAddress("") != "" {
		t.Fatal("empty path")
	}
}

// The realm's hourly limit of shared claims, refused in simulation or on
// chain, is rate_limited with the realm's retry time.
func TestRealmRateLimitIsRateLimited(t *testing.T) {
	logs := "--= Error =--\nData: coo: rate_limited: this shared link took its 300 claims of the hour; " +
		"try again after 1800003600\nMsg Traces:"

	for name, err := range map[string]error{
		"simulation": simulationError(logs, 40_000_000),
		"on chain":   chainError(logs),
	} {
		if domain.CodeOf(err) != domain.CodeRateLimited ||
			!strings.HasSuffix(err.Error(), "of the hour; try again after 1800003600") {
			t.Errorf("%s: %v", name, err)
		}
	}
}
