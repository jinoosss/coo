package gno

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/gnolang/gno/gno.land/pkg/gnoclient"
	"github.com/gnolang/gno/gno.land/pkg/gnoland"
	"github.com/gnolang/gno/gno.land/pkg/sdk/vm"
	"github.com/gnolang/gno/tm2/pkg/amino"
	abci "github.com/gnolang/gno/tm2/pkg/bft/abci/types"
	ctypes "github.com/gnolang/gno/tm2/pkg/bft/rpc/core/types"
	"github.com/gnolang/gno/tm2/pkg/bft/types"
	"github.com/gnolang/gno/tm2/pkg/std"

	"github.com/jinoosss/coo/keeper/internal/domain"
)

// The dev keeper key (config/dev-accounts.json); never funded off dev.
const testMnemonic = "final frame manage dog drip reduce term leave earn scene become dream victory husband " +
	"initial mansion rent rack decide glow wish evidence fantasy neck"

// txNode checks each tx's signature against the account's next sequence
// (committed + mempool), like CheckTx, and commits the mempool on lookups.
type txNode struct {
	mu        sync.Mutex
	chainID   string
	num       uint64
	committed uint64 // the account sequence on chain
	pending   [][]byte
	results   map[string]*ctypes.ResultTx
	height    int64

	hold       bool // lookups find nothing: the tx stays in the mempool
	dropNext   bool // the next accepted tx is evicted from the mempool
	sendErr    bool // the next broadcast is accepted but the reply is lost
	deliverErr bool // committed txs fail
	accountQs  int
	broadcasts int
}

func (f *txNode) ABCIQuery(_ context.Context, path string, _ []byte) (*ctypes.ResultABCIQuery, error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	res := &ctypes.ResultABCIQuery{}

	switch path {
	case ".app/simulate":
		res.Response.Value = amino.MustMarshal(abci.ResponseDeliverTx{GasUsed: 1_000_000})
	default:
		f.accountQs++
		acc := gnoland.GnoAccount{BaseAccount: std.BaseAccount{AccountNumber: f.num, Sequence: f.committed}}
		res.Response.Data = amino.MustMarshalJSON(acc)
	}

	return res, nil
}

func (f *txNode) BroadcastTxSync(_ context.Context, bz types.Tx) (*ctypes.ResultBroadcastTx, error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	f.broadcasts++

	var tx std.Tx
	if err := amino.Unmarshal(bz, &tx); err != nil {
		return nil, err
	}

	sb, err := tx.GetSignBytes(f.chainID, f.num, f.committed+uint64(len(f.pending)))
	if err != nil {
		return nil, err
	}

	if !tx.Signatures[0].PubKey.VerifyBytes(sb, tx.Signatures[0].Signature) {
		return &ctypes.ResultBroadcastTx{Error: std.UnauthorizedError{}, Log: "signature verification failed"}, nil
	}

	switch {
	case f.dropNext:
		f.dropNext = false
	default:
		f.pending = append(f.pending, bz)
	}

	if f.sendErr {
		f.sendErr = false

		return nil, errors.New("connection reset")
	}

	return &ctypes.ResultBroadcastTx{}, nil
}

func (f *txNode) Tx(_ context.Context, hash []byte) (*ctypes.ResultTx, error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	if !f.hold && len(f.pending) > 0 {
		f.height++

		for _, bz := range f.pending {
			sum := sha256.Sum256(bz)
			r := &ctypes.ResultTx{Hash: sum[:], Height: f.height}

			if f.deliverErr {
				r.TxResult.Error = std.OutOfGasError{}
				r.TxResult.Log = "out of gas"
			}

			f.results[hex.EncodeToString(sum[:])] = r
			f.committed++
		}

		f.pending = nil
	}

	if r, ok := f.results[hex.EncodeToString(hash)]; ok {
		return r, nil
	}

	return nil, errors.New("tx not found")
}

func newTestIO(t *testing.T) (*gnoIO, *txNode) {
	t.Helper()

	signer, err := gnoclient.SignerFromBip39(testMnemonic, "dev", "", 0, 0)
	if err != nil {
		t.Fatal(err)
	}

	info, err := signer.Info()
	if err != nil {
		t.Fatal(err)
	}

	n := &txNode{chainID: "dev", num: 7, committed: 3, results: map[string]*ctypes.ResultTx{}}

	return &gnoIO{
		signer: signer, addr: info.GetAddress(), node: n, gasFee: "1000ugnot", poll: time.Millisecond,
	}, n
}

func testMsgs(t *testing.T, g *gnoIO) []vm.MsgCall {
	t.Helper()

	return []vm.MsgCall{{Caller: g.addr, PkgPath: "gno.land/r/jinoosss/coo", Func: "Claim", Args: []string{"1"}}}
}

func shortCtx(t *testing.T) context.Context {
	t.Helper()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	t.Cleanup(cancel)

	return ctx
}

func TestGnoIO_TracksTheSequenceLocally(t *testing.T) {
	g, n := newTestIO(t)
	ctx := context.Background()

	if used, logs, err := g.Simulate(ctx, testMsgs(t, g), 5_000_000); err != nil || logs != "" || used != 1_000_000 {
		t.Fatalf("simulate: %d %q %v", used, logs, err)
	}

	for i := range 3 {
		res, err := g.Broadcast(ctx, testMsgs(t, g), 5_000_000)
		if err != nil || res.Height != int64(i+1) || res.Hash == "" {
			t.Fatalf("broadcast %d: %+v %v", i, res, err)
		}
	}

	if n.accountQs != 1 || n.committed != 6 {
		t.Fatalf("account queried %d times, sequence %d", n.accountQs, n.committed)
	}
}

// A tx whose result is unknown keeps its sequence: the next tx does not
// collide with it in the mempool.
func TestGnoIO_UnknownOutcomeKeepsItsSequence(t *testing.T) {
	g, n := newTestIO(t)
	n.hold = true

	res, err := g.Broadcast(shortCtx(t), testMsgs(t, g), 5_000_000)

	var de *domain.Error
	if res != nil || err == nil || errors.As(err, &de) {
		t.Fatalf("want an unknown outcome: %+v %v", res, err)
	}

	n.hold = false

	if _, err := g.Broadcast(context.Background(), testMsgs(t, g), 5_000_000); err != nil {
		t.Fatal(err)
	}

	if n.accountQs != 1 || n.committed != 5 || n.broadcasts != 2 {
		t.Fatalf("queries %d committed %d broadcasts %d", n.accountQs, n.committed, n.broadcasts)
	}
}

// A lost broadcast reply is an unknown outcome; the tx did reach the mempool
// and the next one follows it.
func TestGnoIO_LostReply(t *testing.T) {
	g, n := newTestIO(t)
	n.sendErr = true

	if res, err := g.Broadcast(context.Background(), testMsgs(t, g), 5_000_000); res != nil || err == nil {
		t.Fatalf("%+v %v", res, err)
	}

	if _, err := g.Broadcast(context.Background(), testMsgs(t, g), 5_000_000); err != nil {
		t.Fatal(err)
	}

	if n.accountQs != 1 || n.committed != 5 {
		t.Fatalf("queries %d committed %d", n.accountQs, n.committed)
	}
}

// A tx evicted from the mempool leaves the local sequence ahead: the next
// tx is refused once, the account reloaded and the tx re-signed.
func TestGnoIO_ResyncsAfterAnEvictedTx(t *testing.T) {
	g, n := newTestIO(t)
	n.dropNext = true

	if _, err := g.Broadcast(shortCtx(t), testMsgs(t, g), 5_000_000); err == nil {
		t.Fatal("an evicted tx cannot have a result")
	}

	res, err := g.Broadcast(context.Background(), testMsgs(t, g), 5_000_000)
	if err != nil || res.Height == 0 {
		t.Fatalf("%+v %v", res, err)
	}

	if n.accountQs != 2 || n.broadcasts != 3 || n.committed != 4 {
		t.Fatalf("queries %d broadcasts %d committed %d", n.accountQs, n.broadcasts, n.committed)
	}
}

// A sequence refused twice is a definite failure, reported with the log.
func TestGnoIO_RefusedTwice(t *testing.T) {
	g, n := newTestIO(t)
	g.signer = mustSigner(t, "other") // signs for another chain: never verifies

	res, err := g.Broadcast(context.Background(), testMsgs(t, g), 5_000_000)
	if err == nil || res == nil || res.Log == "" {
		t.Fatalf("%+v %v", res, err)
	}

	if n.broadcasts != 2 {
		t.Fatalf("broadcasts %d", n.broadcasts)
	}
}

func TestGnoIO_DeliverFailure(t *testing.T) {
	g, n := newTestIO(t)
	n.deliverErr = true

	res, err := g.Broadcast(context.Background(), testMsgs(t, g), 5_000_000)
	if err == nil || res == nil || res.Log != "out of gas" || res.Height != 1 {
		t.Fatalf("%+v %v", res, err)
	}
}

func mustSigner(t *testing.T, chainID string) gnoclient.Signer {
	t.Helper()

	s, err := gnoclient.SignerFromBip39(testMnemonic, chainID, "", 0, 0)
	if err != nil {
		t.Fatal(err)
	}

	return s
}
