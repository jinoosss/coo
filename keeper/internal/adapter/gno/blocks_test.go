package gno

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Responses recorded from gnodev (trimmed).
const (
	blockJSON = `{"jsonrpc":"2.0","id":"","result":{"block":{"header":{"time":"2026-12-03T17:31:31.862096Z"},` +
		`"data":{"txs":["dHgx","dHgy"]}}}}`
	resultsJSON = `{"jsonrpc":"2.0","id":"","result":{"height":"21","results":{"deliver_tx":[
	 {"ResponseBase":{"Error":null,"Events":[
	   {"@type":"/bank.TransferEvent","from":"g1a","to":"g1b","coins":"1ugnot"},
	   {"@type":"/tm.Event","type":"Claimed","attrs":[{"key":"campaignId","value":"1"},` +
		`{"key":"amount","value":"1000000"}],"pkg_path":"gno.land/r/jinoosss/coo"},
	   {"@type":"/tm.Event","type":"Transfer","attrs":[],"pkg_path":"gno.land/r/demo/defi/foo20"},
	   {"@type":"/tm.StorageDepositEvent","bytes_delta":"211","pkg_path":"gno.land/r/jinoosss/coo"}]}},
	 {"ResponseBase":{"Error":{"@type":"/vm.VMError"},"Events":[
	   {"@type":"/tm.Event","type":"Claimed","attrs":[{"key":"campaignId","value":"2"}],` +
		`"pkg_path":"gno.land/r/jinoosss/coo"}]}}]}}}`
	statusJSON = `{"jsonrpc":"2.0","id":"","result":{"sync_info":{"latest_block_height":"64"}}}`
	metasJSON  = `{"jsonrpc":"2.0","id":"","result":{"last_height":"64","block_metas":[` +
		`{"block_id":{"hash":"7x55fIRi82VBWyRdxrow9qYO9YMZVM3Nrot/ZBR3AkM="},` +
		`"header":{"height":"21","num_txs":"1","time":"2026-12-03T17:31:31.862096Z"}},` +
		`{"header":{"height":"20","num_txs":"0","time":"2026-12-03T17:31:31.759930Z"}}]}}`
	balanceJSON = `{"jsonrpc":"2.0","id":"","result":{"response":{"ResponseBase":` +
		`{"Error":null,"Data":"Ijk5OTk5OTg5ODg5MDB1Z25vdCI=","Log":""}}}}`
)

// writeBody sends a canned response; a failed write fails the test.
func writeBody(t *testing.T, w http.ResponseWriter, body string) {
	t.Helper()

	if _, err := io.WriteString(w, body); err != nil {
		t.Errorf("write response: %v", err)
	}
}

func fakeNode(t *testing.T) *RPC {
	t.Helper()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/block":
			writeBody(t, w, blockJSON)
		case "/block_results":
			writeBody(t, w, resultsJSON)
		case "/status":
			writeBody(t, w, statusJSON)
		case "/blockchain":
			writeBody(t, w, metasJSON)
		case "/abci_query":
			writeBody(t, w, balanceJSON)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	return NewRPC(srv.URL)
}

func TestBlocks(t *testing.T) {
	b := NewBlocks(fakeNode(t))

	ctx := context.Background()
	if h, err := b.LatestHeight(ctx); err != nil || h != 64 {
		t.Fatalf("%d %v", h, err)
	}

	metas, err := b.BlockMetas(ctx, 20, 21)
	if err != nil || len(metas) != 2 || metas[0].Height != 21 || metas[0].NumTxs != 1 {
		t.Fatalf("%+v %v", metas, err)
	}

	evs, err := b.RealmEvents(ctx, 21, "gno.land/r/jinoosss/coo")
	if err != nil {
		t.Fatal(err)
	}

	sum := sha256.Sum256([]byte("tx1"))
	if len(evs) != 1 || evs[0].Type != "Claimed" || evs[0].Attrs["amount"] != "1000000" ||
		evs[0].TxHash != base64.StdEncoding.EncodeToString(sum[:]) || evs[0].Time.IsZero() {
		t.Fatalf("%+v", evs)
	}
}

// Results are matched to txs by index: a block whose result count differs
// is refused rather than indexed with wrong hashes.
func TestBlocks_ResultCountMismatch(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/block" {
			writeBody(t, w, strings.Replace(blockJSON, `"dHgx","dHgy"`, `"dHgx","dHgy","dHgz"`, 1))

			return
		}

		writeBody(t, w, resultsJSON)
	}))
	t.Cleanup(srv.Close)

	_, err := NewBlocks(NewRPC(srv.URL)).RealmEvents(context.Background(), 21, "gno.land/r/jinoosss/coo")
	if err == nil || !strings.Contains(err.Error(), "2 tx results for 3 txs") {
		t.Fatalf("got %v", err)
	}
}

func TestBalanceAndParseBool(t *testing.T) {
	if bal, err := fakeNode(t).Balance(context.Background(), "g1x"); err != nil || bal != 9999998988900 {
		t.Fatalf("%d %v", bal, err)
	}

	if v, err := ParseBool("(true bool)\n"); err != nil || !v {
		t.Fatal(v, err)
	}

	if _, err := ParseBool(`("true" string)`); err == nil {
		t.Fatal("string is not bool")
	}
}

func TestBlocks_BlockHash(t *testing.T) {
	b := NewBlocks(fakeNode(t))

	const want = "ef1e797c8462f365415b245dc6ba30f6a60ef5831954cdcdae8b7f6414770243" // base64 7x55fIRi…
	if h, err := b.BlockHash(context.Background(), 21); err != nil || h != want {
		t.Fatalf("%q %v", h, err)
	}

	// The node answered without that height: unknown, not an error.
	if h, err := b.BlockHash(context.Background(), 30); err != nil || h != "" {
		t.Fatalf("%q %v", h, err)
	}
}
