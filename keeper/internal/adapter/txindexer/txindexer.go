// Package txindexer reads Coo realm events from a gnolang tx-indexer
// (https://github.com/gnolang/tx-indexer) over its GraphQL endpoint. It is an
// alternative event source for the keeper's indexer when the chain's RPC is
// shared or slow: one query returns every Coo transaction of a block range
// instead of one RPC round trip per block.
package txindexer

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/jinoosss/coo/keeper/internal/port"
)

// DefaultPath is the tx-indexer GraphQL endpoint path.
const DefaultPath = "/graphql/query"

// blocksPerQuery bounds the aliased getBlocks lookups sent in one request.
const blocksPerQuery = 100

// MaxTxsPerRange is the result size at which a range query is taken as
// possibly cut short: only the heights below its last one are used, and
// the indexer asks for the rest next. When every transaction sits at the
// first height, that height is read in pages (by index) instead.
const MaxTxsPerRange = 1000

// maxPagesPerHeight bounds the pages read for one height.
const maxPagesPerHeight = 100

// Client is a tx-indexer GraphQL client.
type Client struct {
	endpoint string
	http     *http.Client
	maxTxs   int // see MaxTxsPerRange
}

var (
	_ port.RangeEventSource = (*Client)(nil)
	_ port.BlockHasher      = (*Client)(nil)
)

// New creates a client. rawURL is either the GraphQL endpoint or the indexer
// base URL (e.g. https://dev.indexer.gnoswap.io), in which case DefaultPath
// is appended.
func New(rawURL string) (*Client, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("tx-indexer url %q: want http(s)://host[/graphql/query]", rawURL)
	}

	if u.Path == "" || u.Path == "/" {
		u.Path = DefaultPath
	}

	return &Client{endpoint: u.String(), http: &http.Client{Timeout: 20 * time.Second}, maxTxs: MaxTxsPerRange}, nil
}

// Endpoint is the GraphQL URL queried.
func (c *Client) Endpoint() string { return c.endpoint }

// LatestHeight implements port.RangeEventSource: the last block the
// tx-indexer has processed (it may lag the chain by a few blocks).
func (c *Client) LatestHeight(ctx context.Context) (int64, error) {
	var r struct {
		LatestBlockHeight int64 `json:"latestBlockHeight"`
	}
	if err := c.query(ctx, `{ latestBlockHeight }`, &r); err != nil {
		return 0, err
	}

	return r.LatestBlockHeight, nil
}

// ChainID returns the chain id of the latest indexed block, so a keeper
// pointed at another network's indexer fails fast instead of staying silent.
func (c *Client) ChainID(ctx context.Context) (string, error) {
	h, err := c.LatestHeight(ctx)
	if err != nil {
		return "", err
	}

	var r struct {
		Blocks []struct {
			ChainID string `json:"chain_id"`
		} `json:"getBlocks"`
	}

	q := fmt.Sprintf(`{ getBlocks(where: {height: {eq: %d}}) { chain_id } }`, h)
	if err := c.query(ctx, q, &r); err != nil {
		return "", err
	}

	if len(r.Blocks) == 0 {
		return "", fmt.Errorf("tx-indexer: block %d not found", h)
	}

	return r.Blocks[0].ChainID, nil
}

type gqlTx struct {
	Hash     string `json:"hash"`
	Height   int64  `json:"block_height"`
	Index    int    `json:"index"`
	Response struct {
		// Non-GnoEvent events (bank transfers, storage deposits) decode as {}.
		Events []struct {
			Type    string `json:"type"`
			PkgPath string `json:"pkg_path"`
			Attrs   []struct {
				Key   string `json:"key"`
				Value string `json:"value"`
			} `json:"attrs"`
		} `json:"events"`
	} `json:"response"`
}

// BlockHash implements port.BlockHasher ("" when the indexer does not
// have the block).
func (c *Client) BlockHash(ctx context.Context, height int64) (string, error) {
	var r struct {
		Blocks []struct {
			Hash string `json:"hash"`
		} `json:"getBlocks"`
	}

	q := fmt.Sprintf(`{ getBlocks(where: {height: {eq: %d}}) { hash } }`, height)
	if err := c.query(ctx, q, &r); err != nil {
		return "", err
	}

	if len(r.Blocks) == 0 {
		return "", nil
	}

	return normalizeHash(r.Blocks[0].Hash), nil
}

// normalizeHash turns a base64 or hex block hash into lowercase hex.
func normalizeHash(h string) string {
	if b, err := base64.StdEncoding.DecodeString(h); err == nil && len(b) == 32 {
		return hex.EncodeToString(b)
	}

	return strings.ToLower(h)
}

// RangeEvents implements port.RangeEventSource. Tx hashes are the indexer's
// base64(sha256(tx)), the same encoding the RPC source and the submitter use.
// A result of MaxTxsPerRange transactions or more may have been cut short,
// so the heights from its last one on are left for the next call; when they
// all sit at from, the rest of from is read in pages and only from is done.
func (c *Client) RangeEvents(ctx context.Context, from, to int64, pkgPath string) ([]port.ChainEvent, int64, error) {
	if from > to {
		return nil, to, nil
	}

	pkg, quoteErr := gqlString(pkgPath)
	if quoteErr != nil {
		return nil, 0, quoteErr
	}

	txs, err := c.transactions(ctx, from, to, pkg, -1)
	if err != nil {
		return nil, 0, err
	}

	if len(txs) == 0 {
		return nil, to, nil
	}

	done := to

	if len(txs) >= c.maxTxs { // possibly cut short: the last height may be partial
		if last := txs[len(txs)-1].Height; last > from {
			done = last - 1
			txs = txs[:sort.Search(len(txs), func(i int) bool { return txs[i].Height > done })]
		} else if txs, err = c.restOfHeight(ctx, from, pkg, txs); err != nil {
			return nil, 0, err
		} else {
			done = from
		}
	}

	var heights []int64

	for i, tx := range txs {
		if tx.Height < from || tx.Height > to {
			return nil, 0, fmt.Errorf("tx-indexer: tx %s at height %d outside [%d, %d]", tx.Hash, tx.Height, from, to)
		}

		if i == 0 || tx.Height != txs[i-1].Height {
			heights = append(heights, tx.Height)
		}
	}

	times, err := c.blockTimes(ctx, heights)
	if err != nil {
		return nil, 0, err
	}

	var out []port.ChainEvent

	for _, tx := range txs {
		for _, ev := range tx.Response.Events {
			if ev.PkgPath != pkgPath {
				continue
			}

			attrs := make(map[string]string, len(ev.Attrs))
			for _, a := range ev.Attrs {
				attrs[a.Key] = a.Value
			}

			out = append(out, port.ChainEvent{
				Height: tx.Height, Time: times[tx.Height], TxHash: tx.Hash, Type: ev.Type, Attrs: attrs,
			})
		}
	}

	return out, done, nil
}

// transactions queries the successful transactions of [from, to] with an
// event of the package pkg (a quoted GraphQL string), after index afterIndex
// of their height (-1: all), in chain order.
func (c *Client) transactions(ctx context.Context, from, to int64, pkg string, afterIndex int) ([]gqlTx, error) {
	index := ""
	if afterIndex >= 0 {
		index = fmt.Sprintf("index: {gt: %d}, ", afterIndex)
	}
	// The filter matches a transaction when any of its events comes from
	// pkgPath; the response still holds all its events, filtered by the
	// caller.
	q := fmt.Sprintf(`{ getTransactions(where: {success: {eq: true}, block_height: {gt: %d, lt: %d}, %s`+
		`response: {events: {GnoEvent: {pkg_path: {eq: %s}}}}}, order: {heightAndIndex: ASC}) `+
		`{ hash block_height index response { events { ... on GnoEvent { type pkg_path attrs { key value } } } } } }`,
		from-1, to+1, index, pkg)

	var r struct {
		Txs []gqlTx `json:"getTransactions"` // null when nothing matches
	}
	if err := c.query(ctx, q, &r); err != nil {
		return nil, err
	}

	txs := r.Txs
	sort.SliceStable(txs, func(i, j int) bool {
		if txs[i].Height != txs[j].Height {
			return txs[i].Height < txs[j].Height
		}

		return txs[i].Index < txs[j].Index
	})

	return txs, nil
}

// restOfHeight reads the transactions of height after those of first (a
// result that may have been cut short, all at height), page by page.
func (c *Client) restOfHeight(ctx context.Context, height int64, pkg string, first []gqlTx) ([]gqlTx, error) {
	txs, page := first, first

	for range maxPagesPerHeight {
		if len(page) < c.maxTxs {
			return txs, nil
		}

		after := page[len(page)-1].Index

		next, err := c.transactions(ctx, height, height, pkg, after)
		if err != nil {
			return nil, err
		}

		for _, tx := range next {
			if tx.Height != height || tx.Index <= after {
				return nil, fmt.Errorf("tx-indexer: tx %s at %d/%d while paging height %d after index %d",
					tx.Hash, tx.Height, tx.Index, height, after)
			}
		}

		txs, page = append(txs, next...), next
	}

	return nil, fmt.Errorf("tx-indexer: height %d has more than %d pages of transactions", height, maxPagesPerHeight)
}

// blockTimes looks up the time of each height with aliased getBlocks queries.
func (c *Client) blockTimes(ctx context.Context, heights []int64) (map[int64]time.Time, error) {
	out := make(map[int64]time.Time, len(heights))
	for lo := 0; lo < len(heights); lo += blocksPerQuery {
		chunk := heights[lo:min(len(heights), lo+blocksPerQuery)]

		var b strings.Builder
		b.WriteString("{")

		for _, h := range chunk {
			fmt.Fprintf(&b, " h%d: getBlocks(where: {height: {eq: %d}}) { height time }", h, h)
		}

		b.WriteString(" }")

		var r map[string][]struct {
			Height int64     `json:"height"`
			Time   time.Time `json:"time"`
		}
		if err := c.query(ctx, b.String(), &r); err != nil {
			return nil, err
		}

		for _, blocks := range r {
			for _, blk := range blocks {
				out[blk.Height] = blk.Time
			}
		}

		for _, h := range chunk {
			if _, ok := out[h]; !ok {
				return nil, fmt.Errorf("tx-indexer: block %d not found", h)
			}
		}
	}

	return out, nil
}

// query posts a GraphQL query and decodes its data into out.
func (c *Client) query(ctx context.Context, q string, out any) error {
	body, err := json.Marshal(map[string]string{"query": q})
	if err != nil {
		return err
	}

	// endpoint is the operator-set COO_TX_INDEXER_URL, not request input.
	req, err := http.NewRequestWithContext( //nolint:gosec // G704: endpoint comes from config
		ctx, http.MethodPost, c.endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}

	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	resp, err := c.http.Do(req) //nolint:gosec // G704: endpoint comes from config (see above)
	if err != nil {
		return fmt.Errorf("tx-indexer: %w", err)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if err != nil {
		return fmt.Errorf("tx-indexer: %w", err)
	}

	var env struct {
		Data   json.RawMessage `json:"data"`
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return fmt.Errorf("tx-indexer: invalid response (status %d): %s", resp.StatusCode, trunc(string(raw), 200))
	}

	if len(env.Errors) > 0 {
		msgs := make([]string, len(env.Errors))
		for i, e := range env.Errors {
			msgs[i] = e.Message
		}

		return fmt.Errorf("tx-indexer: %s", trunc(strings.Join(msgs, "; "), 300))
	}

	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("tx-indexer: status %d", resp.StatusCode)
	}

	if len(env.Data) == 0 || string(env.Data) == "null" {
		return fmt.Errorf("tx-indexer: empty response")
	}

	if err := json.Unmarshal(env.Data, out); err != nil {
		return fmt.Errorf("tx-indexer: %w", err)
	}

	return nil
}

// gqlString quotes s as a GraphQL string literal (a JSON string is one).
func gqlString(s string) (string, error) {
	b, err := json.Marshal(s)
	if err != nil {
		return "", fmt.Errorf("tx-indexer: quote %q: %w", s, err)
	}

	return string(b), nil
}

func trunc(s string, n int) string {
	if len(s) <= n {
		return s
	}

	return s[:n] + "…"
}
