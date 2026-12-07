package gno

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/gnolang/gno/gno.land/pkg/sdk/vm"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
)

// recOutcomes records what the submitter reports (port.ClaimOutcomes).
type recOutcomes struct {
	mu       sync.Mutex
	landed   []port.CampaignRef
	failed   []port.CampaignRef
	blamed   []port.CampaignRef
	reverted int
}

func (r *recOutcomes) Landed(c port.CampaignRef) {
	r.mu.Lock()
	defer r.mu.Unlock()

	r.landed = append(r.landed, c)
}

func (r *recOutcomes) FailedOnChain(c port.CampaignRef) {
	r.mu.Lock()
	defer r.mu.Unlock()

	r.failed = append(r.failed, c)
}

func (r *recOutcomes) Blamed(c port.CampaignRef) {
	r.mu.Lock()
	defer r.mu.Unlock()

	r.blamed = append(r.blamed, c)
}

func (r *recOutcomes) BatchReverted() {
	r.mu.Lock()
	defer r.mu.Unlock()

	r.reverted++
}

// snapshot returns copies of the landed, failed and blamed reports and the
// count of reverted batches.
func (r *recOutcomes) snapshot() ([]port.CampaignRef, []port.CampaignRef, []port.CampaignRef, int) {
	r.mu.Lock()
	defer r.mu.Unlock()

	return append([]port.CampaignRef(nil), r.landed...), append([]port.CampaignRef(nil), r.failed...),
		append([]port.CampaignRef(nil), r.blamed...), r.reverted
}

// waitFor polls cond until it holds (the worker reports asynchronously).
func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()

	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}

		time.Sleep(5 * time.Millisecond)
	}
}

func newReportingSubmitter(t *testing.T, io chainIO, out port.ClaimOutcomes) *Submitter {
	t.Helper()

	s, err := newSubmitter(io, testKeeper, SubmitterOptions{
		Realm: "gno.land/r/jinoosss/coo", GasWanted: 25_000_000, MaxBatch: 8, MaxDeposit: "1000000ugnot",
		Outcomes: out,
	})
	if err != nil {
		t.Fatal(err)
	}

	return s
}

func budgetOf(id uint64, creator string) port.ClaimBudget {
	return port.ClaimBudget{Campaign: port.CampaignRef{ID: id, Creator: creator}}
}

func reqOf(id uint64, pk string) domain.ClaimRequest {
	r := claimReq(pk)
	r.CampaignID = id

	return r
}

// A requester that disconnects after its claim went out does not keep the
// claim's failure on chain off the failure budget: the worker reports it.
func TestSubmitter_DisconnectStillReportsFailureOnChain(t *testing.T) {
	io := &fakeIO{release: make(chan struct{}), started: make(chan struct{}, 10)}
	out := &recOutcomes{}
	s := newReportingSubmitter(t, io, out)

	ctx, cancel := context.WithCancel(context.Background())
	errc := make(chan error, 1)

	go func() {
		_, err := s.Claim(ctx, claimReq("late1"), budgetOf(1, "g1creator"))
		errc <- err
	}()

	<-io.started // the tx is out
	cancel()     // the requester closes its connection

	if err := <-errc; !errors.Is(err, context.Canceled) {
		t.Fatalf("requester: %v", err)
	}

	close(io.release)

	waitFor(t, "the failure report", func() bool {
		_, failed, _, _ := out.snapshot()

		return len(failed) == 1
	})

	_, failed, blamed, reverted := out.snapshot()
	if failed[0] != (port.CampaignRef{ID: 1, Creator: "g1creator"}) || len(blamed) != 0 || reverted != 0 {
		t.Fatalf("failed %v blamed %v reverted %d", failed, blamed, reverted)
	}

	// The link is held back as well.
	if _, err := s.Claim(context.Background(), claimReq("late1"), budgetOf(1, "g1creator")); domain.CodeOf(err) !=
		domain.CodeRateLimited {
		t.Fatalf("held back link: %v", err)
	}
}

// Landed claims are reported by the worker too, also when the requester
// left before the result.
func TestSubmitter_ReportsLanded(t *testing.T) {
	io := &fakeIO{release: make(chan struct{}), started: make(chan struct{}, 10)}
	out := &recOutcomes{}
	s := newReportingSubmitter(t, io, out)

	ctx, cancel := context.WithCancel(context.Background())
	errc := make(chan error, 1)

	go func() {
		_, err := s.Claim(ctx, claimReq("ok"), budgetOf(4, "g1c"))
		errc <- err
	}()

	<-io.started
	cancel()
	<-errc
	close(io.release)

	waitFor(t, "the landed report", func() bool {
		landed, _, _, _ := out.snapshot()

		return len(landed) == 1 && landed[0] == port.CampaignRef{ID: 4, Creator: "g1c"}
	})
}

// revertIO: the first tx blocks until release; every later tx of several
// claims fails on chain (state that changed back, e.g. a campaign paused
// and resumed around it), while each claim passes simulation alone.
type revertIO struct {
	mu       sync.Mutex
	n        int
	release  chan struct{}
	started  chan struct{}
	reverted int
	singles  int
}

func (f *revertIO) Simulate(_ context.Context, msgs []vm.MsgCall, _ int64) (int64, string, error) {
	return 11_000_000 + 5_500_000*int64(len(msgs)), "", nil
}

func (f *revertIO) Broadcast(_ context.Context, msgs []vm.MsgCall, _ int64) (*broadcastResult, error) {
	f.mu.Lock()
	f.n++
	n := f.n
	f.mu.Unlock()

	if n == 1 {
		f.started <- struct{}{}

		<-f.release

		return &broadcastResult{Hash: "h1", Height: 1, Amounts: map[string]int64{}}, nil
	}

	f.mu.Lock()
	defer f.mu.Unlock()

	if len(msgs) > 1 {
		f.reverted++

		return &broadcastResult{Height: 10 + int64(n), Log: "coo: inactive: campaign is paused"},
			errors.New("deliver tx failed")
	}

	f.singles++

	return &broadcastResult{Hash: "single", Height: 100 + int64(n), Amounts: map[string]int64{}}, nil
}

// A batch that fails on chain with no claim to blame is still paid for: it
// counts once against the breaker, its campaigns go one claim per
// transaction, and its claims are not batched again (one by one instead).
func TestSubmitter_RevertedBatchIsReportedAndNotRebatched(t *testing.T) {
	io := &revertIO{release: make(chan struct{}), started: make(chan struct{}, 1)}
	out := &recOutcomes{}
	s := newReportingSubmitter(t, io, out)

	var wg sync.WaitGroup

	errs := make(chan error, 4)
	submit := func(id uint64, pk string) {
		defer wg.Done()

		_, err := s.Claim(context.Background(), reqOf(id, pk), budgetOf(id, "g1creator"))
		errs <- err
	}

	wg.Add(1)

	go submit(9, "first")

	<-io.started

	for i, pk := range []string{"a", "b", "c"} {
		wg.Add(1)

		go submit(uint64(i+1), pk)
	}

	waitQueued(t, s, 3)
	close(io.release)
	wg.Wait()
	close(errs)

	for err := range errs {
		if err != nil {
			t.Fatalf("claim: %v", err)
		}
	}

	landed, failed, blamed, reverted := out.snapshot()
	if reverted != 1 || io.reverted != 1 || len(blamed) != 0 || len(failed) != 0 {
		t.Fatalf("reverted %d (txs %d), blamed %v, failed %v", reverted, io.reverted, blamed, failed)
	}

	if io.singles != 3 || len(landed) != 4 {
		t.Fatalf("after the unexplained revert: %d single txs, %d landed", io.singles, len(landed))
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	for id := uint64(1); id <= 3; id++ {
		if !s.alone(&job{req: reqOf(id, "x")}) {
			t.Fatalf("campaign %d of the reverted batch is not sent alone", id)
		}
	}
}

// A requester that leaves while its claim's batch fails on chain is still
// re-checked: its claim is blamed and held back before it is dropped.
func TestSubmitter_GoneRequesterInRevertedBatchIsBlamed(t *testing.T) {
	io := &fakeIO{release: make(chan struct{}), started: make(chan struct{}, 10)}
	out := &recOutcomes{}
	s := newReportingSubmitter(t, io, out)

	ctx, cancel := context.WithCancel(context.Background())
	io.onSim = func(n int) {
		if n > 1 { // the batch: the culprit's requester leaves meanwhile
			cancel()
		}
	}

	errs := make(chan error, 3)
	submit := func(ctx context.Context, id uint64, pk string) {
		go func() {
			_, err := s.Claim(ctx, reqOf(id, pk), budgetOf(id, "g1creator"))
			errs <- err
		}()
	}

	submit(context.Background(), 9, "first")
	<-io.started

	submit(ctx, 2, "late-leaver")
	waitQueued(t, s, 1)
	submit(context.Background(), 3, "stayer")
	waitQueued(t, s, 2)

	close(io.release)

	for range 3 {
		<-errs
	}

	waitFor(t, "the blame", func() bool {
		_, _, blamed, _ := out.snapshot()

		return len(blamed) == 1
	})

	landed, failed, blamed, reverted := out.snapshot()
	if reverted != 1 || blamed[0] != (port.CampaignRef{ID: 2, Creator: "g1creator"}) || len(failed) != 0 {
		t.Fatalf("reverted %d, blamed %v, failed %v", reverted, blamed, failed)
	}

	if len(landed) != 2 { // first, then the stayer
		t.Fatalf("landed %v", landed)
	}

	if _, err := s.Claim(context.Background(), reqOf(2, "late-leaver"), budgetOf(2, "g1creator")); domain.CodeOf(err) !=
		domain.CodeRateLimited {
		t.Fatalf("the leaver's link is not held back: %v", err)
	}
}
