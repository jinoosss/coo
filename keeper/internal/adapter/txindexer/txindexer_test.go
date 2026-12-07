package txindexer

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jinoosss/coo/keeper/internal/service"
)

const realm = "gno.land/r/jinoosss/coo"

// fakeTx is a tx-indexer transaction as served by the fake; Events is the raw
// JSON of response.events (non-GnoEvent entries come back as {}).
type fakeTx struct {
	Height int64
	Index  int
	Hash   string
	PkgOf  []string // pkg_path of each GnoEvent, to emulate the server filter
	Events string
}

// fakeIndexer emulates the subset of the tx-indexer GraphQL API the client
// uses: latestBlockHeight, getTransactions(block_height gt/lt, index gt,
// pkg_path eq) and (aliased) getBlocks(height eq).
type fakeIndexer struct {
	mu      sync.Mutex
	latest  int64
	chainID string
	txs     []fakeTx // in chain order
	fail    bool
	queries []string
	limit   int // when > 0, getTransactions returns at most this many
}

var (
	reRange   = regexp.MustCompile(`block_height: \{gt: (-?\d+), lt: (\d+)\}`)
	reIndex   = regexp.MustCompile(`index: \{gt: (\d+)\}`)
	rePkg     = regexp.MustCompile(`pkg_path: \{eq: ("[^"]*")\}`)
	reAlias   = regexp.MustCompile(`(h\d+): getBlocks\(where: \{height: \{eq: (\d+)\}\}\)`)
	reBlockEq = regexp.MustCompile(`^\{ getBlocks\(where: \{height: \{eq: (\d+)\}\}\) \{ chain_id \} \}$`)
	reHash    = regexp.MustCompile(`^\{ getBlocks\(where: \{height: \{eq: (\d+)\}\}\) \{ hash \} \}$`)
)

// fakeHash is the base64 block hash the fake serves for a chain and height.
func fakeHash(chainID string, h int64) string {
	sum := sha256.Sum256([]byte(chainID + "/" + strconv.FormatInt(h, 10)))

	return base64.StdEncoding.EncodeToString(sum[:])
}

func blockTime(h int64) time.Time { return time.Date(2026, 12, 4, 0, 0, int(h), 0, time.UTC) }

func (f *fakeIndexer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost || r.URL.Path != DefaultPath || r.Header.Get("Content-Type") != "application/json" {
		http.Error(w, "bad request", http.StatusBadRequest)

		return
	}

	var req struct {
		Query string `json:"query"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)

		return
	}

	f.mu.Lock()
	defer f.mu.Unlock()

	f.queries = append(f.queries, req.Query)

	q := req.Query
	switch {
	case f.fail:
		fmt.Fprint(w, `{"errors":[{"message":"boom"}],"data":null}`)
	case q == `{ latestBlockHeight }`:
		fmt.Fprintf(w, `{"data":{"latestBlockHeight":%d}}`, f.latest)
	case reBlockEq.MatchString(q):
		fmt.Fprintf(w, `{"data":{"getBlocks":[{"chain_id":%q}]}}`, f.chainID)
	case reHash.MatchString(q):
		h, err := strconv.ParseInt(reHash.FindStringSubmatch(q)[1], 10, 64)
		if err != nil || h > f.latest {
			fmt.Fprint(w, `{"data":{"getBlocks":[]}}`)

			return
		}

		fmt.Fprintf(w, `{"data":{"getBlocks":[{"hash":%q}]}}`, fakeHash(f.chainID, h))
	case strings.Contains(q, "getTransactions"):
		m, p := reRange.FindStringSubmatch(q), rePkg.FindStringSubmatch(q)
		if m == nil || p == nil || !strings.Contains(q, "success: {eq: true}") ||
			!strings.Contains(q, "heightAndIndex: ASC") {
			http.Error(w, "unexpected query "+q, http.StatusBadRequest)

			return
		}

		gt, errGt := strconv.ParseInt(m[1], 10, 64)
		lt, errLt := strconv.ParseInt(m[2], 10, 64)

		var pkg string
		if errGt != nil || errLt != nil || json.Unmarshal([]byte(p[1]), &pkg) != nil {
			http.Error(w, "unexpected query "+q, http.StatusBadRequest)

			return
		}

		afterIndex := -1

		if m := reIndex.FindStringSubmatch(q); m != nil {
			n, err := strconv.Atoi(m[1])
			if err != nil {
				http.Error(w, "unexpected query "+q, http.StatusBadRequest)

				return
			}

			afterIndex = n
		}

		var out []string

		for _, tx := range f.txs {
			if tx.Height <= gt || tx.Height >= lt || tx.Index <= afterIndex || !contains(tx.PkgOf, pkg) {
				continue
			}

			if f.limit > 0 && len(out) == f.limit {
				break
			}

			out = append(out, fmt.Sprintf(`{"hash":%q,"block_height":%d,"index":%d,"response":{"events":%s}}`,
				tx.Hash, tx.Height, tx.Index, tx.Events))
		}

		if out == nil {
			fmt.Fprint(w, `{"data":{"getTransactions":null}}`)

			return
		}

		fmt.Fprintf(w, `{"data":{"getTransactions":[%s]}}`, strings.Join(out, ","))
	case strings.Contains(q, "getBlocks"):
		var parts []string

		for _, m := range reAlias.FindAllStringSubmatch(q, -1) {
			h, err := strconv.ParseInt(m[2], 10, 64)
			if err != nil {
				http.Error(w, "unexpected query "+q, http.StatusBadRequest)

				return
			}

			if h > f.latest {
				parts = append(parts, fmt.Sprintf(`%q:[]`, m[1]))

				continue
			}

			ts, err := blockTime(h).MarshalText()
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)

				return
			}

			parts = append(parts, fmt.Sprintf(`%q:[{"height":%d,"time":%q}]`, m[1], h, ts))
		}

		fmt.Fprintf(w, `{"data":{%s}}`, strings.Join(parts, ","))
	default:
		http.Error(w, "unexpected query "+q, http.StatusBadRequest)
	}
}

func contains(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}

	return false
}

func newFake(t *testing.T, f *fakeIndexer) *Client {
	t.Helper()

	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)

	c, err := New(srv.URL) // base URL: the client appends /graphql/query
	if err != nil {
		t.Fatal(err)
	}

	return c
}

// cooTx is a Coo claim tx with the event layout seen on dev.gnoswap: other
// packages' GnoEvents and non-GnoEvents ({}) mixed with the realm's.
func cooTx(h int64, idx int, hash, typ, campaignID string) fakeTx {
	events := fmt.Sprintf(`[
		{"type":"Transfer","pkg_path":"gno.land/p/nt/grc20/v0","attrs":[{"key":"value","value":"1"}]},
		{},
		{"type":%q,"pkg_path":%q,"attrs":[{"key":"campaignId","value":%q},{"key":"amount","value":"1000000"}]},
		{"type":"Claimed","pkg_path":"gno.land/r/jinoosss/coo_v2","attrs":[{"key":"campaignId","value":"9"}]}]`,
		typ, realm, campaignID)

	return fakeTx{Height: h, Index: idx, Hash: hash, PkgOf: []string{"gno.land/p/nt/grc20/v0", realm}, Events: events}
}

func TestNew_URL(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"https://dev.indexer.gnoswap.io", "https://dev.indexer.gnoswap.io/graphql/query"},
		{"https://dev.indexer.gnoswap.io/", "https://dev.indexer.gnoswap.io/graphql/query"},
		{"http://127.0.0.1:8546/graphql/query", "http://127.0.0.1:8546/graphql/query"},
		{" https://dev.indexer.gnoswap.io/graphql/query", "https://dev.indexer.gnoswap.io/graphql/query"}, // trimmed
	} {
		c, err := New(tc.in)
		if err != nil || c.Endpoint() != tc.want {
			t.Errorf("%q: %v %v", tc.in, c, err)
		}
	}

	for _, bad := range []string{"", "dev.indexer.gnoswap.io", "ws://x/graphql/query", "https://"} {
		if _, err := New(bad); err == nil {
			t.Errorf("%q: expected an error", bad)
		}
	}
}

func TestClient_LatestChainIDAndRangeEvents(t *testing.T) {
	f := &fakeIndexer{latest: 120, chainID: "dev.gnoswap", txs: []fakeTx{
		cooTx(110, 1, "B/+=", "Claimed", "2"),
		cooTx(110, 0, "A/+=", "LinksAdded", "1"), // served out of order: sorted by index
		cooTx(50, 0, "old=", "Claimed", "1"),
		{
			Height: 111, Hash: "other=", PkgOf: []string{"gno.land/r/gnoswap/gns"},
			Events: `[{"type":"MintGNS","pkg_path":"gno.land/r/gnoswap/gns","attrs":[]}]`,
		},
		cooTx(115, 0, "C/+=", "Claimed", "1"),
	}}
	c := newFake(t, f)

	ctx := context.Background()
	if h, err := c.LatestHeight(ctx); err != nil || h != 120 {
		t.Fatal(h, err)
	}

	if id, err := c.ChainID(ctx); err != nil || id != "dev.gnoswap" {
		t.Fatal(id, err)
	}

	evs, done, err := c.RangeEvents(ctx, 100, 115, realm)
	if err != nil || done != 115 {
		t.Fatal(done, err)
	}

	if len(evs) != 3 {
		t.Fatalf("%+v", evs)
	}

	want := []struct {
		h    int64
		hash string
		typ  string
		id   string
	}{{110, "A/+=", "LinksAdded", "1"}, {110, "B/+=", "Claimed", "2"}, {115, "C/+=", "Claimed", "1"}}
	for i, w := range want {
		e := evs[i]
		if e.Height != w.h || e.TxHash != w.hash || e.Type != w.typ || e.Attrs["campaignId"] != w.id ||
			e.Attrs["amount"] != "1000000" || !e.Time.Equal(blockTime(w.h)) {
			t.Fatalf("event %d: %+v", i, e)
		}
	}
	// The range is inclusive on both ends: [100, 115] → gt 99, lt 116.
	// Queries: latest, latest + chain_id (ChainID), transactions, block times.
	if !strings.Contains(f.queries[3], "block_height: {gt: 99, lt: 116}") ||
		!strings.Contains(f.queries[3], `pkg_path: {eq: "gno.land/r/jinoosss/coo"}`) {
		t.Fatalf("query: %s", f.queries[3])
	}
	// One aliased getBlocks query for the two distinct heights.
	if len(f.queries) != 5 || strings.Count(f.queries[4], "getBlocks") != 2 {
		t.Fatalf("queries: %q", f.queries)
	}

	// No match: the indexer answers null; no block lookup follows.
	n := len(f.queries)
	if evs, done, err := c.RangeEvents(ctx, 1, 40, realm); err != nil || len(evs) != 0 || done != 40 ||
		len(f.queries) != n+1 {
		t.Fatalf("%+v %v %d", evs, err, len(f.queries)-n)
	}
}

func TestClient_Errors(t *testing.T) {
	f := &fakeIndexer{latest: 10, fail: true}

	c := newFake(t, f)
	if _, err := c.LatestHeight(context.Background()); err == nil || !strings.Contains(err.Error(), "boom") {
		t.Fatalf("graphql error not surfaced: %v", err)
	}
	// A tx in a block the indexer cannot date is an error (retried), not a
	// zero time.
	f.mu.Lock()
	f.fail, f.txs = false, []fakeTx{cooTx(12, 0, "x=", "Claimed", "1")}
	f.mu.Unlock()

	if _, _, err := c.RangeEvents(context.Background(), 1, 20, realm); err == nil {
		t.Fatal("expected a missing block error")
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "<html>bad gateway</html>", http.StatusBadGateway)
	}))
	defer srv.Close()

	c2, err := New(srv.URL)
	if err != nil {
		t.Fatal(err)
	}

	if _, err := c2.LatestHeight(context.Background()); err == nil || !strings.Contains(err.Error(), "502") {
		t.Fatalf("http error not surfaced: %v", err)
	}
}

// The service indexer over the tx-indexer client: backfill window, follow,
// retry after an outage, SSE subscription.
func TestRangeIndexer_WithClient(t *testing.T) {
	f := &fakeIndexer{latest: 100, chainID: "dev.gnoswap", txs: []fakeTx{
		cooTx(80, 0, "outside=", "Claimed", "1"), // before the backfill window
		cooTx(95, 0, "h95=", "CampaignCreated", "1"),
	}}
	c := newFake(t, f)
	ix := service.NewRangeIndexer(c, service.IndexerOptions{Realm: realm, Backfill: 10})

	ctx := context.Background()
	if err := ix.Step(ctx); err != nil {
		t.Fatal(err)
	}

	got := ix.Since(1, 0, 0)
	if len(got) != 1 || got[0].TxHash != "h95=" || got[0].Type != "CampaignCreated" || ix.Height() != 100 {
		t.Fatalf("%+v h=%d", got, ix.Height())
	}

	ch, cancel := ix.Subscribe(1)
	defer cancel()

	f.mu.Lock()
	f.latest, f.fail = 130, true
	f.txs = append(f.txs, cooTx(120, 0, "h120=", "Claimed", "1"))
	f.mu.Unlock()

	if err := ix.Step(ctx); err == nil || ix.Height() != 100 {
		t.Fatalf("outage: %v h=%d", err, ix.Height())
	}

	f.mu.Lock()
	f.fail = false
	f.mu.Unlock()

	if err := ix.Step(ctx); err != nil {
		t.Fatal(err)
	}

	if e := <-ch; e.TxHash != "h120=" || !e.Time.Equal(blockTime(120)) || ix.Height() != 130 {
		t.Fatalf("%+v h=%d", e, ix.Height())
	}
}

// More transactions at one height than a query returns: that height is
// read page by page, and the range is done up to it.
func TestClient_PagesAFullHeight(t *testing.T) {
	f := &fakeIndexer{latest: 100, chainID: "dev", limit: 3}
	for i := range 7 {
		f.txs = append(f.txs, cooTx(12, i, fmt.Sprintf("t%d=", i), "Claimed", "1"))
	}

	f.txs = append(f.txs, cooTx(13, 0, "u=", "Claimed", "1"))
	c := newFake(t, f)
	c.maxTxs = 3

	ctx := context.Background()

	evs, done, err := c.RangeEvents(ctx, 12, 50, realm)
	if err != nil || done != 12 || len(evs) != 7 || evs[6].TxHash != "t6=" {
		t.Fatalf("%d events done=%d %v", len(evs), done, err)
	}

	f.mu.Lock()
	paged := strings.Contains(f.queries[1], "index: {gt: 2}") && strings.Contains(f.queries[2], "index: {gt: 5}")
	f.mu.Unlock()

	if !paged {
		t.Fatalf("queries %q", f.queries)
	}

	evs, done, err = c.RangeEvents(ctx, 13, 50, realm)
	if err != nil || done != 50 || len(evs) != 1 || evs[0].TxHash != "u=" {
		t.Fatalf("%+v done=%d %v", evs, done, err)
	}
}

// A result as large as the cut-off may be partial: its last height is left
// for the next query.
func TestClient_LargeResultLeavesItsLastHeight(t *testing.T) {
	f := &fakeIndexer{latest: 100, chainID: "dev", txs: []fakeTx{
		cooTx(10, 0, "a=", "Claimed", "1"), cooTx(12, 0, "b=", "Claimed", "1"), cooTx(12, 1, "c=", "Claimed", "1"),
	}}
	c := newFake(t, f)
	c.maxTxs = 3

	ctx := context.Background()

	evs, done, err := c.RangeEvents(ctx, 1, 50, realm)
	if err != nil || done != 11 || len(evs) != 1 || evs[0].TxHash != "a=" {
		t.Fatalf("%+v done=%d %v", evs, done, err)
	}

	// Fewer than the cut-off: taken whole.
	evs, done, err = c.RangeEvents(ctx, 12, 50, realm)
	if err != nil || done != 50 || len(evs) != 2 {
		t.Fatalf("%+v done=%d %v", evs, done, err)
	}

	// Through the indexer: the cursor never passes an unfetched height.
	ix := service.NewRangeIndexer(c, service.IndexerOptions{Realm: realm, Backfill: 100})
	for ix.Height() < 100 {
		if err := ix.Step(ctx); err != nil {
			t.Fatal(err)
		}
	}

	if got := ix.Since(1, 0, 0); len(got) != 3 {
		t.Fatalf("%+v", got)
	}
}

func TestClient_BlockHash(t *testing.T) {
	c := newFake(t, &fakeIndexer{latest: 10, chainID: "dev"})

	got, err := c.BlockHash(context.Background(), 7)

	raw, decodeErr := base64.StdEncoding.DecodeString(fakeHash("dev", 7))
	if err != nil || decodeErr != nil || got != hex.EncodeToString(raw) {
		t.Fatal(got, err, decodeErr)
	}

	if got, err := c.BlockHash(context.Background(), 11); err != nil || got != "" {
		t.Fatalf("missing block: %q %v", got, err)
	}
}
