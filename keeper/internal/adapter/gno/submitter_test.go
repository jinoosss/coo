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

// fakeIO simulates claims; pubKeys starting with "bad" fail (a realm
// panic), "poor" fail as the keeper account cannot pay the fee, and with
// simErr set the simulation request itself fails. Broadcast blocks until
// release is closed (when set), to let claims queue up.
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
	simErr  error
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

	if f.simErr != nil {
		return 0, "", f.simErr
	}

	for _, m := range msgs {
		if strings.HasPrefix(arg(m, 1), "poor") {
			return 0, "insufficient funds error\ninsufficient account funds; 10ugnot < 48000ugnot", nil
		}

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

	// The rejected claim holds back its own link only.
	if _, err := s.Claim(context.Background(), claimReq("ok3"), port.ClaimBudget{}); err != nil {
		t.Fatal(err)
	}

	if _, err := s.Claim(context.Background(), claimReq("bad"), port.ClaimBudget{}); domain.CodeOf(err) !=
		domain.CodeBadSignature || !strings.Contains(err.Error(), "try again in") {
		t.Fatalf("bad again: %v", err)
	}
}

func (f *fakeIO) simulations() int {
	f.mu.Lock()
	defer f.mu.Unlock()

	return f.sims
}

// A claim rejected in simulation holds its link back for a while: a retry
// gets the same answer without another simulation, until the hold ends.
func TestSubmitter_RejectedClaimHoldsTheLink(t *testing.T) {
	io := &fakeIO{}
	s := newTestSubmitter(t, io, 2)

	_, err := s.Claim(context.Background(), claimReq("bad"), port.ClaimBudget{})
	if domain.CodeOf(err) != domain.CodeBadSignature || errors.Is(err, port.ErrFailedOnChain) {
		t.Fatalf("first: %v", err)
	}

	for range 3 {
		_, err = s.Claim(context.Background(), claimReq("bad"), port.ClaimBudget{})
		if domain.CodeOf(err) != domain.CodeBadSignature || !strings.Contains(err.Error(), "try again in 30 seconds") {
			t.Fatalf("retry: %v", err)
		}
	}

	if n := io.simulations(); n != 1 {
		t.Fatalf("%d simulations", n)
	}

	s.mu.Lock()
	s.now = func() time.Time { return time.Now().Add(31 * time.Second) }
	s.mu.Unlock()

	if _, err := s.Claim(context.Background(), claimReq("bad"), port.ClaimBudget{}); domain.CodeOf(err) !=
		domain.CodeBadSignature || strings.Contains(err.Error(), "try again") {
		t.Fatalf("after the hold: %v", err)
	}

	if n := io.simulations(); n != 2 {
		t.Fatalf("%d simulations after the hold", n)
	}
}

// For a shared campaign the rejected claim holds back its recipient, not
// the link every recipient shares.
func TestSubmitter_RejectedSharedClaimHoldsTheRecipient(t *testing.T) {
	io := &fakeIO{}
	s := newTestSubmitter(t, io, 2)
	shared := port.ClaimBudget{Shared: true}
	other := claimReq("bad")
	other.Recipient = "g1other"

	for range 2 {
		if _, err := s.Claim(context.Background(), claimReq("bad"), shared); domain.CodeOf(err) !=
			domain.CodeBadSignature {
			t.Fatalf("recipient: %v", err)
		}
	}

	if n := io.simulations(); n != 1 {
		t.Fatalf("%d simulations for one recipient", n)
	}

	if _, err := s.Claim(context.Background(), other, shared); domain.CodeOf(err) != domain.CodeBadSignature {
		t.Fatalf("other recipient: %v", err)
	}

	if n := io.simulations(); n != 2 {
		t.Fatalf("another recipient was not simulated: %d simulations", n)
	}
}

// A simulation that fails for a reason that is not the claim's (the
// request fails, the keeper account cannot pay the fee) holds nothing.
func TestSubmitter_KeeperSideSimulationFailureHoldsNothing(t *testing.T) {
	io := &fakeIO{}
	s := newTestSubmitter(t, io, 2)

	for i := 1; i <= 2; i++ {
		if _, err := s.Claim(context.Background(), claimReq("poor"), port.ClaimBudget{}); domain.CodeOf(err) !=
			domain.CodeChain {
			t.Fatalf("keeper funds: %v", err)
		}

		if n := io.simulations(); n != i {
			t.Fatalf("keeper funds: %d simulations after %d claims", n, i)
		}
	}

	io.mu.Lock()
	io.simErr = errors.New("connection refused")
	io.mu.Unlock()

	for i := 3; i <= 4; i++ {
		if _, err := s.Claim(context.Background(), claimReq("x"), port.ClaimBudget{}); domain.CodeOf(err) !=
			domain.CodeUnavailable {
			t.Fatalf("transport: %v", err)
		}

		if n := io.simulations(); n != i {
			t.Fatalf("transport: %d simulations after %d claims", n, i)
		}
	}
}

func TestClaimRejected(t *testing.T) {
	for logs, want := range map[string]bool{
		"coo: bad_signature: no":                      true,
		"--= Error =--\nData: coo: inactive: paused":  true,
		"out of gas error\nout of gas in location: x": true,
		"insufficient funds error\n10ugnot < 48000":   false,
		"insufficient fee error\ngas price too low":   false,
		"unauthorized error\nwrong signature":         false,
		" invalid sequence error \nexpected 4, got 3": false,
	} {
		if got := claimRejected(logs); got != want {
			t.Errorf("%q: %v, want %v", logs, got, want)
		}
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

// fakeGate is a port.RelayGate whose answers the test sets.
type fakeGate struct {
	mu     sync.Mutex
	hold   error
	refuse map[uint64]error // campaign -> Admit error
	admits int
}

func (g *fakeGate) Hold() error {
	g.mu.Lock()
	defer g.mu.Unlock()

	return g.hold
}

func (g *fakeGate) Admit(b port.ClaimBudget) error {
	g.mu.Lock()
	defer g.mu.Unlock()

	g.admits++

	return g.refuse[b.Campaign.ID]
}

func (g *fakeGate) set(hold error, refuse map[uint64]error) {
	g.mu.Lock()
	defer g.mu.Unlock()

	g.hold, g.refuse = hold, refuse
}

// deny sets the campaigns Admit refuses (nil: none).
func (g *fakeGate) deny(refuse map[uint64]error) {
	g.mu.Lock()
	defer g.mu.Unlock()

	g.refuse = refuse
}

func newGatedSubmitter(t *testing.T, io chainIO, gate port.RelayGate) *Submitter {
	t.Helper()

	s, err := newSubmitter(io, testKeeper, SubmitterOptions{
		Realm: "gno.land/r/jinoosss/coo", GasWanted: 25_000_000, Gate: gate,
	})
	if err != nil {
		t.Fatal(err)
	}

	return s
}

// A claim queued behind a transaction is checked again as it leaves the
// queue: one whose campaign got paused meanwhile is answered unsent.
func TestSubmitter_GateAdmitsAsClaimsLeaveTheQueue(t *testing.T) {
	io := &fakeIO{release: make(chan struct{}), started: make(chan struct{}, 10)}
	gate := &fakeGate{}
	s := newGatedSubmitter(t, io, gate)
	errs := map[string]chan error{}

	submit := func(id uint64, pk string) {
		errc := make(chan error, 1)
		errs[pk] = errc

		go func() {
			_, err := s.Claim(context.Background(), reqOf(id, pk), budgetOf(id, "g1c"))
			errc <- err
		}()
	}

	submit(1, "first")
	<-io.started

	submit(2, "paused")
	waitQueued(t, s, 1)
	submit(3, "fine")
	waitQueued(t, s, 2)

	// Campaign 2 is refused while its claim waits.
	gate.set(nil, map[uint64]error{2: domain.RelayPaused(domain.ReasonPaused, "campaign 2 failed too often")})
	close(io.release)

	if err := <-errs["paused"]; domain.CodeOf(err) != domain.CodeRelayPaused {
		t.Fatalf("paused: %v", err)
	}

	for _, pk := range []string{"first", "fine"} {
		if err := <-errs[pk]; err != nil {
			t.Fatalf("%s: %v", pk, err)
		}
	}

	io.mu.Lock()
	defer io.mu.Unlock()

	for _, b := range io.batches {
		for _, pk := range b {
			if pk == "paused" {
				t.Fatalf("the refused claim was sent: %v", io.batches)
			}
		}
	}
}

// Claims that fall back to one transaction each after a failed batch meet
// the gate again before each is sent: one the gate now refuses is answered
// unsent.
func TestSubmitter_FallbackMeetsTheGate(t *testing.T) {
	io := &fakeIO{release: make(chan struct{}), started: make(chan struct{}, 10)}
	gate := &fakeGate{}
	s := newGatedSubmitter(t, io, gate)
	paused := domain.RelayPaused(domain.ReasonPaused, "claims failed on chain too often")
	errs := map[string]chan error{}

	io.onSim = func(n int) {
		if n > 1 { // the batch is simulated: campaign 1 gets refused meanwhile
			gate.deny(map[uint64]error{1: paused})
		}
	}

	submit := func(id uint64, pk string) {
		errc := make(chan error, 1)
		errs[pk] = errc

		go func() {
			_, err := s.Claim(context.Background(), reqOf(id, pk), budgetOf(id, "g1c"))
			errc <- err
		}()
	}

	submit(3, "first")
	<-io.started

	submit(1, "bad")
	waitQueued(t, s, 1)
	submit(2, "fine")
	waitQueued(t, s, 2)
	close(io.release)

	if err := <-errs["bad"]; domain.CodeOf(err) != domain.CodeRelayPaused || reasonOf(err) != domain.ReasonPaused {
		t.Fatalf("refused campaign: %v", err)
	}

	for _, pk := range []string{"first", "fine"} {
		if err := <-errs[pk]; err != nil {
			t.Fatalf("%s: %v", pk, err)
		}
	}

	io.mu.Lock()
	defer io.mu.Unlock()

	for _, pk := range io.singles {
		if pk == "bad" {
			t.Fatalf("the refused claim was simulated alone: %v", io.singles)
		}
	}

	if len(io.batches) != 2 || io.batches[1][0] != "fine" {
		t.Fatalf("batches %v", io.batches)
	}
}

// After a batch that failed on chain, a claim the gate now refuses is
// still re-checked alone: blamed when it fails, held back either way.
func TestSubmitter_RefusedFallbackAfterRevertIsRechecked(t *testing.T) {
	io := &fakeIO{release: make(chan struct{}), started: make(chan struct{}, 10)}
	gate := &fakeGate{}
	out := &recOutcomes{}

	s, err := newSubmitter(io, testKeeper, SubmitterOptions{
		Realm: "gno.land/r/jinoosss/coo", GasWanted: 25_000_000, Gate: gate, Outcomes: out,
	})
	if err != nil {
		t.Fatal(err)
	}

	breaker := domain.RelayPaused(domain.ReasonPaused, "breaker open")
	io.onSim = func(n int) {
		if n > 1 { // the batch passes simulation and then reverts; the breaker opens
			gate.deny(map[uint64]error{1: breaker, 2: breaker})
		}
	}

	errs := map[string]chan error{}
	submit := func(id uint64, pk string) {
		errc := make(chan error, 1)
		errs[pk] = errc

		go func() {
			_, err := s.Claim(context.Background(), reqOf(id, pk), budgetOf(id, "g1c"))
			errc <- err
		}()
	}

	submit(3, "first")
	<-io.started

	submit(1, "late")
	waitQueued(t, s, 1)
	submit(2, "ok")
	waitQueued(t, s, 2)
	close(io.release)

	for _, pk := range []string{"late", "ok"} {
		if err := <-errs[pk]; domain.CodeOf(err) != domain.CodeRelayPaused {
			t.Fatalf("%s: %v", pk, err)
		}
	}

	if err := <-errs["first"]; err != nil {
		t.Fatal(err)
	}

	// The re-checks run after the answers: wait for them.
	for deadline := time.Now().Add(2 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		out.mu.Lock()
		done := len(out.blamed) == 1
		out.mu.Unlock()

		if done || time.Now().After(deadline) {
			break
		}
	}

	out.mu.Lock()
	blamed, reverted := out.blamed, out.reverted
	out.mu.Unlock()

	if reverted != 1 || len(blamed) != 1 || blamed[0].ID != 1 {
		t.Fatalf("reverted %d, blamed %v", reverted, blamed)
	}

	gate.deny(nil)

	for _, id := range []uint64{1, 2} {
		pk := map[uint64]string{1: "late", 2: "ok"}[id]
		if _, err := s.Claim(context.Background(), reqOf(id, pk), budgetOf(id, "g1c")); domain.CodeOf(err) !=
			domain.CodeRateLimited {
			t.Fatalf("%s not held back: %v", pk, err)
		}
	}
}

// While the gate holds, queued claims are neither sent nor answered; they
// go out once it clears and the submitter is woken. A requester that gives
// up meanwhile gets the hold's error and its claim is never sent.
func TestSubmitter_GateHoldsTheQueue(t *testing.T) {
	io := &fakeIO{}
	paused := domain.RelayPaused(domain.ReasonGasPriceHigh, "the gas price is above the cap")
	gate := &fakeGate{hold: paused}
	s := newGatedSubmitter(t, io, gate)

	ctx, cancel := context.WithCancel(context.Background())
	leaver, stayer := make(chan error, 1), make(chan error, 1)

	go func() {
		_, err := s.Claim(ctx, claimReq("leaver"), port.ClaimBudget{})
		leaver <- err
	}()

	waitQueued(t, s, 1)

	go func() {
		_, err := s.Claim(context.Background(), claimReq("stayer"), port.ClaimBudget{})
		stayer <- err
	}()

	waitQueued(t, s, 2)
	time.Sleep(50 * time.Millisecond) // the worker had its chance to take them

	cancel()

	if err := <-leaver; domain.CodeOf(err) != domain.CodeRelayPaused || reasonOf(err) != domain.ReasonGasPriceHigh {
		t.Fatalf("leaver: %v", err)
	}

	io.mu.Lock()
	sims := io.sims
	io.mu.Unlock()

	if sims != 0 {
		t.Fatalf("%d simulations while held", sims)
	}

	select {
	case err := <-stayer:
		t.Fatalf("answered while held: %v", err)
	default:
	}

	gate.set(nil, nil)
	s.Wake()

	if err := <-stayer; err != nil {
		t.Fatalf("stayer: %v", err)
	}

	io.mu.Lock()
	defer io.mu.Unlock()

	if len(io.batches) != 1 || len(io.batches[0]) != 1 || io.batches[0][0] != "stayer" {
		t.Fatalf("broadcasts %v", io.batches)
	}
}

// A queued claim whose requester gives up, with nothing held, is taken out
// of the queue and answered as definitely not sent.
func TestSubmitter_WithdrawnClaimIsNotSent(t *testing.T) {
	io := &fakeIO{release: make(chan struct{}), started: make(chan struct{}, 10)}
	s := newTestSubmitter(t, io, 2)
	ctx, cancel := context.WithCancel(context.Background())
	first, queued := make(chan error, 1), make(chan error, 1)

	go func() {
		_, err := s.Claim(context.Background(), claimReq("first"), port.ClaimBudget{})
		first <- err
	}()

	<-io.started

	go func() {
		_, err := s.Claim(ctx, claimReq("queued"), port.ClaimBudget{})
		queued <- err
	}()

	waitQueued(t, s, 1)
	cancel()

	if err := <-queued; domain.CodeOf(err) != domain.CodeUnavailable {
		t.Fatalf("queued: %v", err)
	}

	s.mu.Lock()
	left := len(s.queue)
	s.mu.Unlock()

	if left != 0 {
		t.Fatalf("%d claims still queued", left)
	}

	close(io.release)

	if err := <-first; err != nil {
		t.Fatal(err)
	}
}

func reasonOf(err error) string {
	var de *domain.Error
	if !errors.As(err, &de) {
		return ""
	}

	return de.Reason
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
