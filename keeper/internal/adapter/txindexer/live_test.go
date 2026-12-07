package txindexer

import (
	"context"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/jinoosss/coo/keeper/internal/config"
	"github.com/jinoosss/coo/keeper/internal/service"
)

// TestLive is a read-only sanity check against a real tx-indexer, skipped
// unless COO_LIVE_TX_INDEXER_URL is set:
//
//	COO_LIVE_TX_INDEXER_URL=https://dev.indexer.gnoswap.io COO_LIVE_CHAIN_ID=dev.gnoswap \
//	  go test ./internal/adapter/txindexer -run TestLive -v
//
// COO_LIVE_REALM (default COO_REALM, then config.DefaultRealm) and COO_LIVE_BACKFILL
// (default 2000) tune what is scanned.
func TestLive(t *testing.T) {
	url := os.Getenv("COO_LIVE_TX_INDEXER_URL")
	if url == "" {
		t.Skip("set COO_LIVE_TX_INDEXER_URL to run against a real tx-indexer")
	}

	pkg := envOr("COO_LIVE_REALM", envOr("COO_REALM", config.DefaultRealm))
	backfill := int64(2000)

	if v := os.Getenv("COO_LIVE_BACKFILL"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil {
			t.Fatal(err)
		}

		backfill = n
	}

	c, err := New(url)
	if err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()

	latest, err := c.LatestHeight(ctx)
	if err != nil || latest <= 0 {
		t.Fatalf("latestBlockHeight: %d %v", latest, err)
	}

	id, err := c.ChainID(ctx)
	if err != nil {
		t.Fatal(err)
	}

	if want := os.Getenv("COO_LIVE_CHAIN_ID"); want != "" && id != want {
		t.Fatalf("chain id %q, want %q", id, want)
	}

	t.Logf("%s: chain %s, latest height %d", c.Endpoint(), id, latest)

	ix := service.NewRangeIndexer(c, service.IndexerOptions{Realm: pkg, Backfill: backfill, MaxBlocksPerTick: 10_000})

	for i := range 3 {
		start := time.Now()

		if err = ix.Step(ctx); err != nil {
			t.Fatalf("poll %d: %v", i, err)
		}

		t.Logf("poll %d: indexed up to %d in %s", i, ix.Height(), time.Since(start).Round(time.Millisecond))

		if i < 2 {
			time.Sleep(3 * time.Second)
		}
	}

	evs, _, err := c.RangeEvents(ctx, max(1, latest-backfill+1), latest, pkg)
	if err != nil {
		t.Fatal(err)
	}

	t.Logf("%d %s events in the last %d blocks", len(evs), pkg, backfill)

	for i, e := range evs {
		if i == 5 {
			break
		}

		t.Logf("  h=%d %s tx=%s attrs=%v", e.Height, e.Type, e.TxHash, e.Attrs)
	}
}

func envOr(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}

	return def
}
