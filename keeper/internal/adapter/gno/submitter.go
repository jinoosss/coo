package gno

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gnolang/gno/gno.land/pkg/gnoclient"
	"github.com/gnolang/gno/gno.land/pkg/gnoland"
	"github.com/gnolang/gno/gno.land/pkg/sdk/vm"
	"github.com/gnolang/gno/tm2/pkg/amino"
	abci "github.com/gnolang/gno/tm2/pkg/bft/abci/types"
	rpcclient "github.com/gnolang/gno/tm2/pkg/bft/rpc/client"
	ctypes "github.com/gnolang/gno/tm2/pkg/bft/rpc/core/types"
	"github.com/gnolang/gno/tm2/pkg/bft/types"
	"github.com/gnolang/gno/tm2/pkg/crypto"
	"github.com/gnolang/gno/tm2/pkg/std"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
)

// Submitter signs coo.Claim with the keeper key and broadcasts claims in
// batches ("group commit"): one worker sends transactions one at a time (the
// account sequence must stay consistent), and the claims that queue up while
// a transaction is in flight go out together in the next one, up to MaxBatch
// messages per transaction (2 by default). An idle keeper sends each claim
// at once; under load a batch amortizes the per-transaction overhead
// (measured on gnodev: 16.4M gas for one claim, 21.8M for two).
//
// A transaction of several claims that fails (in simulation, or on chain)
// says nothing of which claim failed it, so its claims fall back to one
// transaction each. Simulation only sees committed state, so a claim can
// pass it and still fail on chain (its link claimed by another transaction
// of the same block, the campaign paused); the fee of a failed transaction
// is paid in full. After such a failure the claim's link (for a shared
// campaign, its recipient) is held back for a minute and its campaign's
// claims go one per transaction for ten minutes, so one link cannot keep
// reverting whole batches. Its error wraps port.ErrFailedOnChain.
//
// A batch that fails on chain counts once against the failure breaker and
// puts every campaign in it on one claim per transaction for ten minutes.
// Each of its claims then goes alone: one that fails in simulation is
// blamed for the batch, one that fails on chain pays its own transaction.
//
// Outcomes (landed, failed on chain, blamed for a failed batch, a failed
// batch) are reported to SubmitterOptions.Outcomes by the worker itself,
// whether or not the requester still waits: leaving early does not keep a
// failure off the failure budget. Claims whose requester left are still
// re-checked after a failed batch and held back before they are dropped.
//
// A claim whose outcome is unknown (sent, but no result before the
// timeout) holds its link (shared: its recipient) back for a minute too:
// while it may still sit in the mempool, a retry would pass simulation and
// one of the two would fail on chain.
//
// A claim rejected in simulation for a reason of its own (a realm panic, a
// deposit or gas need above the keeper's caps) holds its link (shared: its
// recipient) back for 30 seconds: a retry meanwhile gets the same answer
// without another simulation, so one failing claim cannot keep costing
// simulations or break up batches. Failures that are not the claim's (the
// RPC is unreachable, the keeper account cannot pay the fee) hold nothing.
//
// Claims that fall back to one transaction each are checked by the gate
// again before each is sent, as when they left the queue: a failed batch
// may have opened the breaker or exhausted a campaign's failure budget.
type Submitter struct {
	io         chainIO
	addr       string
	caller     crypto.Address
	realm      string
	gasWanted  int64 // native (ugnot) gifts
	gasToken   int64 // GRC20 gifts (transfer through grc20reg)
	maxDeposit std.Coins
	maxBatch   int
	timeout    time.Duration
	log        *slog.Logger
	outcomes   port.ClaimOutcomes // nil: outcomes are not reported
	gate       port.RelayGate     // nil: nothing is held or re-checked

	// cooldown holds back a link (shared: a recipient) whose claim failed
	// on chain or has an unknown outcome, rejectFor one whose claim was
	// rejected in simulation; soloFor sends a failed claim's campaign's
	// claims one per transaction.
	cooldown  time.Duration
	rejectFor time.Duration
	soloFor   time.Duration
	now       func() time.Time

	mu    sync.Mutex
	queue []*job
	wake  chan struct{}
	cool  map[string]hold      // link or recipient key -> held back until
	solo  map[uint64]time.Time // campaign -> its claims go alone until
}

// hold holds back a link or recipient until a time: its last claim failed
// on chain, (unknown) may still land, or (rejected) was rejected in
// simulation with that error.
type hold struct {
	until    time.Time
	unknown  bool
	rejected *domain.Error
}

var _ port.Submitter = (*Submitter)(nil)

// DefaultMaxBatch is the most Claim messages per transaction when
// SubmitterOptions.MaxBatch is unset.
const DefaultMaxBatch = 2

// SubmitterOptions configure NewSubmitter.
type SubmitterOptions struct {
	RPCURL, ChainID, Mnemonic, Realm string
	GasWanted                        int64
	// GasWantedToken is used for GRC20 gifts (defaults to GasWanted).
	GasWantedToken int64
	// GasFee is a fixed fee per transaction ("50000ugnot") or "auto" (gas
	// price × 1.2).
	GasFee string
	// MaxGasPrice caps the auto gas price, in ugnot per 1000 gas (nil: no
	// cap). Above it the keeper sends nothing: claims fail as unavailable
	// and recipients can claim with their own wallet.
	MaxGasPrice *big.Rat
	// MaxDeposit is a coin ("1000000ugnot") capping each message's storage
	// deposit. A shared claim locks ~4,000 ugnot (the recipient joins the
	// campaign's claimants); a GRC20 gift to an address new to the token
	// locks ~0.2 GNOT for the new balance entry. Empty sends the messages
	// without a cap, so the chain's default deposit limit applies.
	MaxDeposit string
	// MaxBatch is the most Claim messages per transaction (default
	// DefaultMaxBatch; 1 disables batching).
	MaxBatch int
	// Outcomes hears what happened on chain to each claim (the failure
	// budget); nil: nothing is reported.
	Outcomes port.ClaimOutcomes
	// Gate holds the queue while no claim may be sent and re-checks each
	// claim as it leaves the queue; nil sends whatever is queued. Call
	// Wake when it stops holding.
	Gate port.RelayGate
	Log  *slog.Logger
}

// KeeperAddress is the address of the keeper key NewSubmitter derives from
// mnemonic (BIP39, account 0 index 0).
func KeeperAddress(mnemonic string) (string, error) {
	signer, err := gnoclient.SignerFromBip39(mnemonic, "", "", 0, 0)
	if err != nil {
		return "", err
	}

	info, err := signer.Info()
	if err != nil {
		return "", err
	}

	return crypto.AddressToBech32(info.GetAddress()), nil
}

// NewSubmitter derives the keeper key (BIP39, account 0 index 0) and
// starts the broadcast worker.
func NewSubmitter(o SubmitterOptions) (*Submitter, error) {
	signer, err := gnoclient.SignerFromBip39(o.Mnemonic, o.ChainID, "", 0, 0)
	if err != nil {
		return nil, err
	}

	info, err := signer.Info()
	if err != nil {
		return nil, err
	}

	rc, err := rpcclient.NewHTTPClient(o.RPCURL)
	if err != nil {
		return nil, err
	}

	io := &gnoIO{
		signer: signer, addr: info.GetAddress(), node: rc, rpc: NewRPC(o.RPCURL), gasFee: o.GasFee,
		maxGasPrice: o.MaxGasPrice, poll: 500 * time.Millisecond, realm: o.Realm,
	}

	return newSubmitter(io, crypto.AddressToBech32(info.GetAddress()), o)
}

func newSubmitter(io chainIO, addr string, o SubmitterOptions) (*Submitter, error) {
	var maxDeposit std.Coins

	if o.MaxDeposit != "" {
		var err error
		if maxDeposit, err = std.ParseCoins(o.MaxDeposit); err != nil {
			return nil, fmt.Errorf("max deposit: %w", err)
		}
	}

	caller, err := crypto.AddressFromString(addr)
	if err != nil {
		return nil, fmt.Errorf("keeper address: %w", err)
	}

	if o.MaxBatch <= 0 {
		o.MaxBatch = DefaultMaxBatch
	}

	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}

	s := &Submitter{
		io: io, addr: addr, caller: caller, realm: o.Realm,
		gasWanted: o.GasWanted, gasToken: max(o.GasWantedToken, o.GasWanted),
		maxDeposit: maxDeposit, maxBatch: o.MaxBatch, timeout: 60 * time.Second, log: o.Log, outcomes: o.Outcomes,
		gate:     o.Gate,
		wake:     make(chan struct{}, 1),
		cooldown: time.Minute, rejectFor: 30 * time.Second, soloFor: 10 * time.Minute, now: time.Now,
		cool: map[string]hold{}, solo: map[uint64]time.Time{},
	}
	go s.run()

	return s, nil
}

// Address is the keeper address that claim signatures must name.
func (s *Submitter) Address() string { return s.addr }

type job struct {
	ctx    context.Context
	req    domain.ClaimRequest
	budget port.ClaimBudget
	done   chan result
	// left is set (under Submitter.mu) once the job left the queue: taken
	// by the worker, or withdrawn by its requester.
	left bool
}

type result struct {
	tx  port.ClaimTx
	err error
}

// Claim queues the claim for the broadcast worker and waits for its result,
// as long as ctx allows: the wait in the queue counts against ctx, and the
// transaction itself is bounded by its own 60s, counted from when it leaves
// the queue. A claim is simulated before it is broadcast, so one the realm
// would reject in the current state costs the keeper no gas (one that fails
// on chain anyway is paid for: see Submitter).
//
// Errors: *domain.Error when the claim definitely did not land (rejected in
// simulation, CheckTx or DeliverTx, or held back after a failure on chain or
// an unknown outcome), wrapped with port.ErrFailedOnChain when it failed on
// chain; a plain error when the outcome is unknown (network failure,
// timeout, cancelled after broadcast).
func (s *Submitter) Claim(ctx context.Context, req domain.ClaimRequest, b port.ClaimBudget) (port.ClaimTx, error) {
	if err := ctx.Err(); err != nil {
		return port.ClaimTx{}, err
	}

	if err := s.heldBack(req, b); err != nil {
		return port.ClaimTx{}, err
	}

	r := s.enqueue(ctx, &job{ctx: ctx, req: req, budget: b, done: make(chan result, 1)})

	return r.tx, r.err
}

// coolKey is the hold-back key of a failed claim: its recipient for a
// shared campaign (all its recipients share one link), else its link.
func coolKey(req domain.ClaimRequest, b port.ClaimBudget) string {
	id := strconv.FormatUint(req.CampaignID, 10)
	if b.Shared {
		return id + "/r/" + req.Recipient
	}

	return id + "/l/" + req.PubKey
}

// heldBack refuses a claim whose link or recipient is held back.
func (s *Submitter) heldBack(req domain.ClaimRequest, b port.ClaimBudget) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	return s.heldLocked(req, b)
}

// heldLocked is heldBack with s.mu held.
func (s *Submitter) heldLocked(req domain.ClaimRequest, b port.ClaimBudget) error {
	key := coolKey(req, b)

	h, ok := s.cool[key]
	if !ok {
		return nil
	}

	wait := h.until.Sub(s.now())
	if wait <= 0 {
		delete(s.cool, key)

		return nil
	}

	secs := int(wait.Seconds()) + 1
	if h.rejected != nil {
		return &domain.Error{
			Code: h.rejected.Code, Reason: h.rejected.Reason,
			Message: fmt.Sprintf("%s (this claim was just rejected; try again in %d seconds)", h.rejected.Message, secs),
		}
	}

	if h.unknown {
		return domain.Errorf(domain.CodeInProgress,
			"the last claim of this link may still land; check it, or try again in %d seconds", secs)
	}

	return domain.Errorf(domain.CodeRateLimited,
		"the last claim of this link failed on chain; try again in %d seconds", secs)
}

// failedOnChain records claims whose own transaction failed on chain: they
// are held back (hold) and reported as failed. It returns err marked as
// failed on chain.
func (s *Submitter) failedOnChain(err error, jobs ...*job) error {
	s.hold(jobs...)

	if s.outcomes != nil {
		for _, j := range jobs {
			s.outcomes.FailedOnChain(j.budget.Campaign)
		}
	}

	return fmt.Errorf("%w: %w", port.ErrFailedOnChain, err)
}

// blamed records claims that failed alone right after a batch with them
// failed on chain: they are held back (hold) and reported as to blame (the
// batch's fee was reported by reverted). It returns err marked as failed on
// chain.
func (s *Submitter) blamed(err error, jobs ...*job) error {
	s.blame(jobs...)

	return fmt.Errorf("%w: %w", port.ErrFailedOnChain, err)
}

// blame holds back jobs and reports them as to blame for a failed batch.
func (s *Submitter) blame(jobs ...*job) {
	s.hold(jobs...)

	if s.outcomes != nil {
		for _, j := range jobs {
			s.outcomes.Blamed(j.budget.Campaign)
		}
	}
}

// hold holds back the links (shared: recipients) of jobs and sends their
// campaigns' claims one per transaction for a while.
func (s *Submitter) hold(jobs ...*job) {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now()

	for _, j := range jobs {
		s.cool[coolKey(j.req, j.budget)] = hold{until: now.Add(s.cooldown)}
		s.solo[j.req.CampaignID] = now.Add(s.soloFor)
		s.log.Warn("claim failed on chain or was in a failed batch; holding back its link and batching of its campaign",
			"campaign", j.req.CampaignID, "pubKey", j.req.PubKey, "recipient", j.req.Recipient)
	}

	s.gcHolds(now)
}

// reverted handles a batch that failed on chain: its fee is reported once,
// and every campaign in it goes one claim per transaction for a while, so
// whoever reverted it next pays with a transaction of its own.
func (s *Submitter) reverted(batch []*job) {
	if s.outcomes != nil {
		s.outcomes.BatchReverted()
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now()
	for _, j := range batch {
		s.solo[j.req.CampaignID] = now.Add(s.soloFor)
	}

	s.gcHolds(now)
}

// landed reports claims that reached a block and succeeded.
func (s *Submitter) landed(jobs []*job) {
	if s.outcomes == nil {
		return
	}

	for _, j := range jobs {
		s.outcomes.Landed(j.budget.Campaign)
	}
}

// holdUnknown holds back the links or recipients of claims that were sent
// but whose outcome is unknown: they may still land.
func (s *Submitter) holdUnknown(jobs ...*job) {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now()

	for _, j := range jobs {
		s.cool[coolKey(j.req, j.budget)] = hold{until: now.Add(s.cooldown), unknown: true}
	}

	s.gcHolds(now)
}

// holdRejected holds back the links or recipients of claims rejected in
// simulation (err) for a reason of their own: a retry gets err again until
// the hold ends, without a simulation.
func (s *Submitter) holdRejected(err error, jobs ...*job) {
	var de *domain.Error
	if !errors.As(err, &de) {
		return
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now()

	for _, j := range jobs {
		s.cool[coolKey(j.req, j.budget)] = hold{until: now.Add(s.rejectFor), rejected: de}
	}

	s.gcHolds(now)
}

// gcHolds drops expired holds once there are many (s.mu held).
func (s *Submitter) gcHolds(now time.Time) {
	if len(s.cool)+len(s.solo) < 1024 {
		return
	}

	for k, h := range s.cool {
		if !now.Before(h.until) {
			delete(s.cool, k)
		}
	}

	for id, until := range s.solo {
		if !now.Before(until) {
			delete(s.solo, id)
		}
	}
}

// alone reports whether j must go in a transaction of its own (s.mu held).
func (s *Submitter) alone(j *job) bool {
	until, ok := s.solo[j.req.CampaignID]
	if ok && !s.now().Before(until) {
		delete(s.solo, j.req.CampaignID)

		return false
	}

	return ok
}

func (s *Submitter) enqueue(ctx context.Context, j *job) result {
	s.mu.Lock()
	s.queue = append(s.queue, j)
	s.mu.Unlock()

	s.Wake()

	// The worker answers every job it takes within a few transaction
	// timeouts; ctx bounds the wait in the queue.
	select {
	case <-ctx.Done():
		return s.withdraw(j, ctx.Err())
	case r := <-j.done:
		return r
	}
}

// withdraw ends the wait of a job whose requester gave up (err). A job
// still queued is taken out, so it is definitely not sent: it gets the
// gate's hold error when the queue is held, else unavailable. A job the
// worker already took may still land: err tells the caller the outcome is
// unknown (it sees the claim via LinkJSON), unless its answer is ready.
func (s *Submitter) withdraw(j *job, err error) result {
	s.mu.Lock()

	if j.left {
		s.mu.Unlock()

		select {
		case r := <-j.done:
			return r
		default:
			return result{err: err}
		}
	}

	j.left = true
	if i := slices.Index(s.queue, j); i >= 0 {
		s.queue = slices.Delete(s.queue, i, i+1)
	}

	s.mu.Unlock()

	if s.gate != nil {
		if holdErr := s.gate.Hold(); holdErr != nil {
			return result{err: holdErr}
		}
	}

	return result{err: domain.Errorf(domain.CodeUnavailable, "request cancelled before broadcast")}
}

// Wake makes the worker look at the queue again (the gate stopped holding
// it, or a claim arrived).
func (s *Submitter) Wake() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *Submitter) run() {
	for range s.wake {
		for {
			batch := s.take()
			if len(batch) == 0 {
				break
			}

			s.process(batch)
		}
	}
}

// take removes the next transaction's jobs from the queue, dropping
// cancelled ones and answering those whose link or recipient got held back
// while they waited, or that the gate no longer admits: up to maxBatch
// claims, or one claim that goes alone (its campaign is held back from
// batching). While the gate holds, it takes nothing.
func (s *Submitter) take() []*job {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.gate != nil && s.gate.Hold() != nil {
		return nil
	}

	var out []*job
	for len(s.queue) > 0 && len(out) < s.maxBatch {
		j := s.queue[0]

		alone := s.alone(j)
		if alone && len(out) > 0 {
			break // it goes alone, in the next transaction
		}

		s.queue = s.queue[1:]
		j.left = true

		if gone(j) {
			continue
		}

		if err := s.heldLocked(j.req, j.budget); err != nil {
			j.done <- result{err: err}

			continue
		}

		if s.gate != nil {
			if err := s.gate.Admit(j.budget); err != nil {
				j.done <- result{err: err}

				continue
			}
		}

		out = append(out, j)

		if alone {
			break
		}
	}

	return out
}

// gone answers a job whose requester gave up before it was broadcast.
func gone(j *job) bool {
	if j.ctx.Err() == nil {
		return false
	}

	j.done <- result{err: domain.Errorf(domain.CodeUnavailable, "request cancelled before broadcast")}

	return true
}

// process sends a batch as one transaction. When a transaction of several
// claims fails, in simulation or on chain, its claims fall back to one
// transaction each: the transaction does not say which claim failed it, and
// alone each claim meets its own outcome. After a failure on chain
// (suspect) a claim that fails alone is blamed for it.
func (s *Submitter) process(batch []*job) {
	suspect := false // a batch failed on chain: what fails now is to blame

	if len(batch) > 1 {
		switch s.send(batch, false, false) {
		case sent:
			return
		case reverted:
			suspect = true

			s.log.Warn("claims transaction failed on chain; sending its claims one per transaction",
				"claims", len(batch))
			s.reverted(batch)
		case rejected:
			s.log.Info("claims transaction rejected; sending its claims one per transaction", "claims", len(batch))
		}
	}

	// Each claim meets the gate again before its own transaction: the
	// failed batch may have opened the breaker or used up its campaign's
	// failure budget, or the keeper's state changed while it was in flight.
	for _, j := range batch {
		if s.dropGone(j, suspect) {
			continue
		}

		if err := s.admit(j); err != nil {
			j.done <- result{err: err}

			if suspect {
				s.recheck(j)
			}

			continue
		}

		s.send([]*job{j}, true, suspect)
	}
}

// admit asks the gate whether j may be sent now (nil without a gate).
func (s *Submitter) admit(j *job) error {
	if s.gate == nil {
		return nil
	}

	if err := s.gate.Hold(); err != nil {
		return err
	}

	return s.gate.Admit(j.budget)
}

// dropGone answers a job whose requester gave up before it was broadcast.
// After a failed batch (suspect) the claim is still re-checked (recheck).
func (s *Submitter) dropGone(j *job, suspect bool) bool {
	if !gone(j) {
		return false
	}

	if suspect {
		s.recheck(j)
	}

	return true
}

// recheck settles a claim of a batch that failed on chain and that will
// not be sent alone (its requester left, or the gate refused it): it is
// simulated alone, so a failure it caused is counted (blamed), and its
// link is held back either way, so it is not free to try again at once.
func (s *Submitter) recheck(j *job) {
	ctx, cancel := context.WithTimeout(context.Background(), s.timeout)
	defer cancel()

	msgs, limit := s.msgs([]*job{j})
	if _, logs, err := s.io.Simulate(ctx, msgs, limit); err == nil && logs != "" {
		s.blame(j)

		return
	}

	s.hold(j)
}

// outcome of send.
type outcome int

const (
	sent     outcome = iota // every job was answered
	rejected                // not final: refused before reaching a block; nothing answered
	reverted                // not final: the transaction failed on chain; nothing answered
)

// msgs builds the messages of jobs and their summed gas limit.
func (s *Submitter) msgs(jobs []*job) ([]vm.MsgCall, int64) {
	msgs := make([]vm.MsgCall, len(jobs))

	var limit int64

	for i, j := range jobs {
		lim := s.gasWanted
		if j.budget.TokenGift {
			lim = s.gasToken
		}

		limit += lim
		msgs[i] = vm.MsgCall{
			Caller: s.caller, PkgPath: s.realm, Func: "Claim", MaxDeposit: s.maxDeposit,
			Args: []string{
				strconv.FormatUint(j.req.CampaignID, 10), j.req.PubKey, j.req.Recipient, s.addr, j.req.Signature,
				strconv.FormatInt(j.req.Amount, 10), j.req.Salt,
			},
		}
	}

	return msgs, limit
}

// send simulates and broadcasts jobs as one transaction and answers each
// job. When final is false and the transaction definitely did not land
// (rejected in simulation or CheckTx, or failed on chain), nothing is
// answered and send says which, so the caller can re-check the claims.
// suspect holds back claims that fail in simulation (a batch with them
// just failed on chain); a claim failing on chain is always held back.
func (s *Submitter) send(jobs []*job, final, suspect bool) outcome {
	fail := func(err error) outcome {
		for _, j := range jobs {
			j.done <- result{err: err}
		}

		return sent
	}
	// The transaction serves several requests, so it must not die with any
	// one of them: it runs on its own context.
	ctx, cancel := context.WithTimeout(context.Background(), s.timeout)
	defer cancel()

	msgs, limit := s.msgs(jobs)

	used, logs, err := s.io.Simulate(ctx, msgs, limit)
	if err != nil {
		if suspect {
			// Not re-checked: it must not retry at once either.
			s.hold(jobs...)
		}

		return fail(transportError(err))
	}

	if logs != "" {
		if !final {
			return rejected
		}

		simErr := simulationError(logs, limit)

		switch {
		case suspect:
			simErr = s.blamed(simErr, jobs...)
		case claimRejected(logs):
			s.holdRejected(simErr, jobs...)
		}

		return fail(simErr)
	}

	gas := GasWithMargin(used, limit)

	res, err := s.io.Broadcast(ctx, msgs, gas)
	if err != nil {
		if res == nil {
			var de *domain.Error
			if errors.As(err, &de) {
				return fail(de) // nothing was sent
			}

			s.holdUnknown(jobs...) // it may still land

			return fail(errors.New(firstLine(err.Error())))
		}

		switch {
		case !final && res.committed():
			return reverted // the whole batch reverted; nothing landed
		case !final:
			return rejected
		case res.committed():
			return fail(s.failedOnChain(chainError(err.Error()+"\n"+res.Log), jobs...))
		}

		return fail(chainError(err.Error() + "\n" + res.Log))
	}

	s.landed(jobs)

	if len(jobs) > 1 {
		s.log.Info("claims batched",
			"claims", len(jobs), "gasWanted", gas, "gasPerClaim", gas/int64(len(jobs)), "tx", res.Hash)
	}

	for _, j := range jobs {
		j.done <- result{tx: port.ClaimTx{
			Hash: res.Hash, Height: res.Height, Amount: res.Amounts[j.req.PubKey+"|"+j.req.Recipient],
		}}
	}

	return sent
}

// transportError maps a failed simulation request (not a failed claim).
func transportError(err error) error {
	var de *domain.Error
	if errors.As(err, &de) {
		return de
	}

	return domain.Errorf(domain.CodeUnavailable, "simulate: %s", domain.Redact(firstLine(err.Error())))
}

// keeperFailures are the first lines of failed simulations that are not
// the claim's doing: the keeper account or its transaction is at fault
// (std errors of the ante handler), and another claim would fail alike.
var keeperFailures = map[string]bool{
	"insufficient funds error": true, "insufficient fee error": true, "insufficient coins error": true,
	"unauthorized error": true, "invalid sequence error": true, "unknown address error": true,
	"invalid pubkey error": true, "tx decode error": true, "no signatures error": true,
	"too many signatures error": true, "memo too large error": true, "invalid gas wanted": true,
	"gas overflow error": true, "query timeout": true,
}

// claimRejected reports whether a failed simulation (logs) is the claim's
// own doing, as opposed to the keeper's (keeperFailures).
func claimRejected(logs string) bool {
	first, _, _ := strings.Cut(logs, "\n")

	return !keeperFailures[strings.TrimSpace(first)]
}

// simulationError maps a failed simulation to a domain error.
func simulationError(logs string, limit int64) error {
	if strings.Contains(logs, "not enough deposit") {
		return domain.Errorf(domain.CodeFeeTooLow,
			"this claim needs a larger storage deposit than this keeper puts up; claim with your own wallet")
	}

	if strings.Contains(strings.ToLower(logs), "out of gas") {
		return domain.Errorf(domain.CodeChain,
			"this claim needs more than %d gas, above what this keeper pays; claim with your own wallet", limit)
	}

	return chainError(logs)
}

// GasWithMargin is the simulated usage + 20% + 500k, capped at limit.
func GasWithMargin(used, limit int64) int64 {
	return min(limit, used+used/5+500_000)
}

// chainError maps a definite on-chain rejection to a domain error.
func chainError(logs string) error {
	if de, ok := domain.FromRealmPanic(logs); ok {
		return de
	}

	return domain.Errorf(domain.CodeChain, "%s", firstLine(logs))
}

// chainIO is the chain access of the Submitter (faked in tests).
type chainIO interface {
	// Simulate runs msgs as one tx. logs is non-empty when a message failed;
	// err is a transport failure.
	Simulate(ctx context.Context, msgs []vm.MsgCall, gas int64) (used int64, logs string, err error)
	// Broadcast signs and commits msgs as one tx. With err != nil: res is
	// nil and err a *domain.Error when nothing was sent, res is nil and err
	// a plain error when the outcome is unknown, and res is set when the tx
	// was refused or failed.
	Broadcast(ctx context.Context, msgs []vm.MsgCall, gas int64) (res *broadcastResult, err error)
}

type broadcastResult struct {
	Hash string
	// Height of the block that holds the tx; 0 when CheckTx refused it.
	Height int64
	Log    string
	// Amounts paid per claim, keyed "pubKey|recipient" (Claimed events).
	Amounts map[string]int64
}

// committed reports whether the tx made it into a block (its fee is paid,
// even when it failed).
func (r *broadcastResult) committed() bool { return r.Height > 0 }

// node is the tm2 RPC that gnoIO uses (*rpcclient.RPCClient; faked in tests).
type node interface {
	ABCIQuery(ctx context.Context, path string, data []byte) (*ctypes.ResultABCIQuery, error)
	BroadcastTxSync(ctx context.Context, tx types.Tx) (*ctypes.ResultBroadcastTx, error)
	Tx(ctx context.Context, hash []byte) (*ctypes.ResultTx, error)
}

// account is the keeper account as this keeper uses it: seq is the sequence
// of its next transaction, counting the ones still in the mempool.
type account struct{ num, seq uint64 }

// gnoIO is chainIO over the tm2 RPC. A transaction goes out with
// broadcast_tx_sync (CheckTx only) and its result is then looked up by hash
// until it is committed or ctx ends, so the context bounds the whole call.
// The sequence is tracked locally: a transaction whose result is unknown
// still holds its sequence, and the next one does not reuse it.
type gnoIO struct {
	signer gnoclient.Signer
	addr   crypto.Address
	node   node
	rpc    *RPC
	gasFee string // fixed fee, or "auto" to price from auth/gasprice
	// maxGasPrice caps the auto price, ugnot per 1000 gas (nil: no cap).
	maxGasPrice *big.Rat
	poll        time.Duration // tx result polling interval
	realm       string        // events of other packages are ignored

	// acct is nil until loaded and after the chain refused a sequence.
	// Only the submitter worker uses it.
	acct *account
}

func (g *gnoIO) fee(ctx context.Context, gas int64) (string, error) {
	if g.gasFee != "auto" {
		return g.gasFee, nil
	}

	price, err := g.rpc.GasPrice(ctx)
	if err != nil {
		return "", err
	}

	if err := price.check(g.maxGasPrice); err != nil {
		return "", err
	}

	return gasFeeFor(gas, price.Gas, price.Price)
}

// account returns the keeper account, loading it from the chain when unknown.
func (g *gnoIO) account(ctx context.Context) (*account, error) {
	if g.acct != nil {
		return g.acct, nil
	}

	res, err := g.node.ABCIQuery(ctx, "auth/accounts/"+crypto.AddressToBech32(g.addr), nil)
	if err != nil {
		return nil, fmt.Errorf("query keeper account: %w", err)
	}

	if res.Response.Error != nil {
		return nil, fmt.Errorf("query keeper account: %s", firstLine(res.Response.Log))
	}

	data := res.Response.Data
	if len(data) == 0 || string(data) == jsonNull {
		return nil, domain.Errorf(domain.CodeUnavailable, "the keeper account %s has no funds on chain", g.addr)
	}

	var acc gnoland.GnoAccount
	if err := amino.UnmarshalJSON(data, &acc); err != nil {
		return nil, fmt.Errorf("decode keeper account: %w", err)
	}

	g.acct = &account{num: acc.AccountNumber, seq: acc.Sequence}

	return g.acct, nil
}

// sign builds and signs msgs as one tx for acc and returns its bytes.
func (g *gnoIO) sign(msgs []vm.MsgCall, fee string, gas int64, acc *account) ([]byte, error) {
	tx, err := gnoclient.NewCallTx(gnoclient.BaseTxCfg{GasFee: fee, GasWanted: gas}, msgs...)
	if err != nil {
		return nil, err
	}

	signed, err := g.signer.Sign(gnoclient.SignCfg{UnsignedTX: *tx, AccountNumber: acc.num, SequenceNumber: acc.seq})
	if err != nil {
		return nil, fmt.Errorf("sign: %w", err)
	}

	return amino.Marshal(signed)
}

func (g *gnoIO) Simulate(ctx context.Context, msgs []vm.MsgCall, gas int64) (int64, string, error) {
	fee, err := g.fee(ctx, gas)
	if err != nil {
		return 0, "", err
	}

	if _, txErr := gnoclient.NewCallTx(gnoclient.BaseTxCfg{GasFee: fee, GasWanted: gas}, msgs...); txErr != nil {
		// The msgs cannot form a tx: report it as a failed simulation.
		return 0, txErr.Error(), nil //nolint:nilerr // per chainIO, logs carry message failures; err is transport only
	}

	acc, err := g.account(ctx)
	if err != nil {
		return 0, "", err
	}
	// Simulation skips signature checks for calls; the sequence need not
	// match the committed one.
	bz, err := g.sign(msgs, fee, gas, acc)
	if err != nil {
		return 0, "", err
	}

	q, err := g.node.ABCIQuery(ctx, ".app/simulate", bz)
	if err != nil {
		return 0, "", fmt.Errorf("simulate: %w", err)
	}

	if q.Response.Error != nil {
		return 0, "", fmt.Errorf("simulate: %w", q.Response.Error)
	}

	var res abci.ResponseDeliverTx
	if err := amino.Unmarshal(q.Response.Value, &res); err != nil {
		return 0, "", fmt.Errorf("simulate: %w", err)
	}

	if res.Error != nil {
		return res.GasUsed, res.Error.Error() + "\n" + res.Log, nil //nolint:nilerr // a reverted simulation goes in logs
	}

	return res.GasUsed, "", nil
}

func (g *gnoIO) Broadcast(ctx context.Context, msgs []vm.MsgCall, gas int64) (*broadcastResult, error) {
	fee, feeErr := g.fee(ctx, gas)
	if feeErr != nil {
		return nil, notSent(feeErr)
	}

	var hash []byte

	for retried := false; ; retried = true {
		acc, err := g.account(ctx)
		if err != nil {
			return nil, notSent(err)
		}

		bz, err := g.sign(msgs, fee, gas, acc)
		if err != nil {
			return nil, notSent(err)
		}

		sum := sha256.Sum256(bz)
		hash = sum[:]

		res, err := g.node.BroadcastTxSync(ctx, bz)
		if err != nil {
			// The node may have taken it: keep its sequence. If it did not,
			// the next tx is refused once and the account reloaded.
			acc.seq++

			return nil, fmt.Errorf("broadcast tx %s: %w", b64(hash), err)
		}

		if res.Error == nil {
			acc.seq++

			break
		}

		var unauthorized std.UnauthorizedError
		if errors.As(res.Error, &unauthorized) {
			// A stale sequence (a tx of ours dropped from the mempool, or
			// the key used elsewhere) fails the signature check.
			g.acct = nil

			if !retried {
				continue
			}
		}

		return &broadcastResult{Hash: b64(hash), Log: res.Log}, fmt.Errorf("check transaction failed: %w", res.Error)
	}

	r, err := g.await(ctx, hash)
	if err != nil {
		return nil, fmt.Errorf("tx %s sent, result unknown: %w", b64(hash), err)
	}

	out := &broadcastResult{
		Hash: b64(hash), Height: r.Height, Log: r.TxResult.Log, Amounts: map[string]int64{},
	}
	if r.TxResult.IsErr() {
		return out, fmt.Errorf("deliver transaction failed: %w", r.TxResult.Error)
	}

	readEvents(out, r.TxResult.Events, g.realm)

	return out, nil
}

// await polls the tx result by hash until it is committed or ctx ends.
func (g *gnoIO) await(ctx context.Context, hash []byte) (*ctypes.ResultTx, error) {
	t := time.NewTicker(g.poll)
	defer t.Stop()

	for {
		// Not found yet is an error too: keep polling.
		if r, err := g.node.Tx(ctx, hash); err == nil && r != nil {
			return r, nil
		}

		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-t.C:
		}
	}
}

// readEvents collects the Claimed amounts of a tx, from the events of the
// realm at pkgPath (a token realm may emit events of the same name).
func readEvents(out *broadcastResult, events []abci.Event, pkgPath string) {
	for _, ev := range events {
		var e struct {
			Type    string `json:"type"`
			PkgPath string `json:"pkg_path"`
			Attrs   []struct {
				Key   string `json:"key"`
				Value string `json:"value"`
			} `json:"attrs"`
		}

		// Events that do not round-trip as a GnoEvent are not ours: skip them.
		raw, marshalErr := json.Marshal(ev)
		if marshalErr != nil || json.Unmarshal(raw, &e) != nil || e.PkgPath != pkgPath || e.Type != "Claimed" {
			continue
		}

		a := map[string]string{}
		for _, kv := range e.Attrs {
			a[kv.Key] = kv.Value
		}

		if v, err := strconv.ParseInt(a["amount"], 10, 64); err == nil {
			out.Amounts[a["pubKey"]+"|"+a["recipient"]] = v
		}
	}
}

// notSent marks an error raised before anything was broadcast: the claim
// definitely did not land.
func notSent(err error) error {
	var de *domain.Error
	if errors.As(err, &de) {
		return de
	}

	return domain.Errorf(domain.CodeUnavailable, "%s", domain.Redact(firstLine(err.Error())))
}

func b64(b []byte) string { return base64.StdEncoding.EncodeToString(b) }
