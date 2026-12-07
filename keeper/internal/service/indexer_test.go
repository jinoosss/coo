package service

import (
	"context"
	"errors"
	"strconv"
	"testing"
	"time"

	"github.com/jinoosss/coo/keeper/internal/port"
)

type fakeBlocks struct {
	latest int64
	events map[int64][]port.ChainEvent
	fail   map[int64]bool
	metaQ  [][2]int64
	pruned map[int64]bool // heights left out of BlockMetas
}

func (f *fakeBlocks) LatestHeight(context.Context) (int64, error) { return f.latest, nil }

func (f *fakeBlocks) BlockMetas(_ context.Context, from, to int64) ([]port.BlockMeta, error) {
	f.metaQ = append(f.metaQ, [2]int64{from, to})

	var out []port.BlockMeta

	for h := to; h >= from; h-- {
		if !f.pruned[h] {
			out = append(out, port.BlockMeta{Height: h, NumTxs: len(f.events[h])})
		}
	}

	return out, nil
}

func (f *fakeBlocks) RealmEvents(_ context.Context, h int64, _ string) ([]port.ChainEvent, error) {
	if f.fail[h] {
		return nil, errors.New("rpc")
	}

	return f.events[h], nil
}

func ev(h int64, typ, id string) port.ChainEvent {
	return port.ChainEvent{Height: h, Time: time.Unix(h, 0), Type: typ, Attrs: map[string]string{"campaignId": id}}
}

func TestIndexer_BackfillFollowAndSubscribe(t *testing.T) {
	src := &fakeBlocks{latest: 50, events: map[int64][]port.ChainEvent{
		5:  {ev(5, "Claimed", "1")}, // outside the backfill window
		45: {ev(45, "LinksAdded", "1"), ev(45, "Claimed", "2")},
		48: {ev(48, "Claimed", "1"), {Type: "ConfigChanged", Attrs: map[string]string{}}},
	}, fail: map[int64]bool{}}

	ix := NewIndexer(src, IndexerOptions{Realm: realm, Backfill: 10})
	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	got := ix.Since(1, 0, 0)
	if len(got) != 2 || got[0].Type != "LinksAdded" || got[1].Height != 48 || ix.Height() != 50 {
		t.Fatalf("%+v h=%d", got, ix.Height())
	}

	if len(src.metaQ) != 1 || src.metaQ[0] != [2]int64{41, 50} {
		t.Fatalf("meta queries %v", src.metaQ)
	}

	ch, cancel := ix.Subscribe(1)
	defer cancel()

	src.latest = 75
	src.events[60] = []port.ChainEvent{ev(60, "Claimed", "1")}
	src.events[70] = []port.ChainEvent{ev(70, "CampaignClosed", "1")}
	src.fail[70] = true

	if err := ix.Step(context.Background()); err == nil {
		t.Fatal("expected the failing block to surface")
	}

	if e := <-ch; e.Height != 60 || ix.Height() != 69 {
		t.Fatalf("%+v h=%d", e, ix.Height())
	}

	src.fail[70] = false

	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	if e := <-ch; e.Type != "CampaignClosed" || ix.Height() != 75 {
		t.Fatalf("%+v", e)
	}

	if after := ix.Since(1, got[1].Seq, 1); len(after) != 1 || after[0].Height != 60 {
		t.Fatalf("paging: %+v", after)
	}
}

func TestIndexer_BoundsPerCampaign(t *testing.T) {
	src := &fakeBlocks{latest: 3, events: map[int64][]port.ChainEvent{
		1: {ev(1, "a", "1")}, 2: {ev(2, "b", "1")}, 3: {ev(3, "c", "1")},
	}}
	ix := NewIndexer(src, IndexerOptions{Realm: realm, Backfill: 100, PerCampaign: 2})

	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	if got := ix.Since(1, 0, 0); len(got) != 2 || got[0].Type != "b" {
		t.Fatalf("%+v", got)
	}
}

// typeNew marks the events of a chain that replaced the indexed one.
const typeNew = "new"

// clock is a settable test clock.
type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

func (c *clock) add(d time.Duration) { c.t = c.t.Add(d) }

func TestIndexer_ChainResetReindexes(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	src := &fakeBlocks{latest: 100, events: map[int64][]port.ChainEvent{100: {ev(100, "old", "1")}}}
	ix := NewIndexer(src, IndexerOptions{Realm: realm, Backfill: 10, Now: clk.now})

	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	src.latest = 5
	src.events = map[int64][]port.ChainEvent{3: {ev(3, typeNew, "1")}}

	// Without block hashes, a source below the cursor is waited out for
	// ResetAfter (default 5m).
	for range 3 {
		if err := ix.Step(context.Background()); err != nil {
			t.Fatal(err)
		}

		if got := ix.Since(1, 0, 0); len(got) != 1 || got[0].Type != "old" || ix.Height() != 100 {
			t.Fatalf("reset too early: %+v h=%d", got, ix.Height())
		}

		clk.add(2 * time.Minute)
	}

	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	if got := ix.Since(1, 0, 0); len(got) != 1 || got[0].Type != typeNew || ix.Height() != 5 {
		t.Fatalf("%+v h=%d", got, ix.Height())
	}
}

type fakeRange struct {
	latest int64
	events []port.ChainEvent
	ranges [][2]int64
	fail   bool
}

func (f *fakeRange) LatestHeight(context.Context) (int64, error) { return f.latest, nil }

func (f *fakeRange) RangeEvents(_ context.Context, from, to int64, _ string) ([]port.ChainEvent, int64, error) {
	f.ranges = append(f.ranges, [2]int64{from, to})
	if f.fail {
		return nil, 0, errors.New("indexer down")
	}

	var out []port.ChainEvent

	for _, e := range f.events {
		if e.Height >= from && e.Height <= to {
			out = append(out, e)
		}
	}

	return out, to, nil
}

func TestRangeIndexer_BackfillChunksRetryAndReset(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	src := &fakeRange{latest: 50, events: []port.ChainEvent{
		ev(5, "Claimed", "1"), ev(45, "Claimed", "1"), ev(48, "Claimed", "2"),
	}}
	ix := NewRangeIndexer(src, IndexerOptions{Realm: realm, Backfill: 10, MaxBlocksPerTick: 6, Now: clk.now})

	ctx := context.Background()
	if err := ix.Step(ctx); err != nil || ix.Height() != 46 {
		t.Fatalf("%v h=%d", err, ix.Height())
	}

	if err := ix.Step(ctx); err != nil || ix.Height() != 50 {
		t.Fatalf("%v h=%d", err, ix.Height())
	}

	if len(src.ranges) != 2 || src.ranges[0] != [2]int64{41, 46} || src.ranges[1] != [2]int64{47, 50} {
		t.Fatalf("ranges %v", src.ranges)
	}

	if got := ix.Since(1, 0, 0); len(got) != 1 || got[0].Height != 45 {
		t.Fatalf("%+v", got)
	}

	src.latest, src.fail = 52, true
	src.events = append(src.events, ev(51, "Claimed", "1"))

	if err := ix.Step(ctx); err == nil || ix.Height() != 50 {
		t.Fatalf("outage must not advance: %v h=%d", err, ix.Height())
	}

	src.fail = false

	if err := ix.Step(ctx); err != nil || len(ix.Since(1, 0, 0)) != 2 {
		t.Fatalf("%v %+v", err, ix.Since(1, 0, 0))
	}

	src.latest, src.events = 3, []port.ChainEvent{ev(2, typeNew, "1")}

	for range 2 {
		if err := ix.Step(ctx); err != nil {
			t.Fatal(err)
		}

		clk.add(6 * time.Minute)
	}

	if got := ix.Since(1, 0, 0); len(got) != 1 || got[0].Type != typeNew || ix.Height() != 3 {
		t.Fatalf("%+v h=%d", got, ix.Height())
	}
}

func TestIndexer_DropsMalformedCards(t *testing.T) {
	good := ev(3, "Claimed", "1")
	good.Attrs["card"] = "QUJDREVG...."
	bad := ev(4, "Claimed", "1")
	bad.Attrs["card"] = "<img src=x onerror=alert(1)>"
	bad.Attrs["recipient"] = "g1x"

	src := &fakeBlocks{latest: 5, events: map[int64][]port.ChainEvent{3: {good}, 4: {bad}}, fail: map[int64]bool{}}

	ix := NewIndexer(src, IndexerOptions{Realm: realm, Backfill: 10})
	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	got := ix.Since(1, 0, 0)
	if len(got) != 2 || got[0].Attrs["card"] != "QUJDREVG...." {
		t.Fatalf("%+v", got)
	}

	if got[1].Attrs["card"] != "" || got[1].Attrs["recipient"] != "g1x" {
		t.Fatalf("malformed card kept: %+v", got[1].Attrs)
	}

	if bad.Attrs["card"] == "" {
		t.Fatal("the source event was modified")
	}
}

// A subscriber that falls behind is closed instead of silently missing
// events; it resyncs from the store on reconnect.
func TestIndexer_ClosesLaggingSubscribers(t *testing.T) {
	src := &fakeBlocks{latest: 1, events: map[int64][]port.ChainEvent{}, fail: map[int64]bool{}}

	ix := NewIndexer(src, IndexerOptions{Realm: realm, Backfill: 10, PerCampaign: 1000})
	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	ch, cancel := ix.Subscribe(1)
	defer cancel()

	var burst []port.ChainEvent
	for i := 0; i < 70; i++ {
		burst = append(burst, ev(2, "Claimed", "1"))
	}

	src.latest, src.events[2] = 2, burst

	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	got := 0
	for range ch {
		got++
	}

	if got != 64 || len(ix.Since(1, 0, 0)) != 70 {
		t.Fatalf("delivered %d before closing, stored %d", got, len(ix.Since(1, 0, 0)))
	}

	cancel() // safe after the indexer closed the channel
}

// A source that reports height 0 (a syncing node, a tx-indexer that lost its
// data) or dips below the cursor for less than ResetAfter keeps the store.
func TestIndexer_NoResetOnZeroOrBriefDip(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	src := &fakeRange{latest: 20, events: []port.ChainEvent{ev(15, "Claimed", "1")}}
	ix := NewRangeIndexer(src, IndexerOptions{Realm: realm, Backfill: 10, Now: clk.now})

	ctx := context.Background()
	if err := ix.Step(ctx); err != nil {
		t.Fatal(err)
	}

	src.latest = 0

	for range 5 {
		if err := ix.Step(ctx); !errors.Is(err, errNoHeight) {
			t.Fatalf("got %v", err)
		}
	}

	src.latest = 10 // four minutes below the cursor, then back

	for range 3 {
		if err := ix.Step(ctx); err != nil {
			t.Fatal(err)
		}

		clk.add(2 * time.Minute)
	}

	src.latest = 22

	if err := ix.Step(ctx); err != nil {
		t.Fatal(err)
	}

	src.latest = 10 // the wait restarted: four more minutes are not enough

	for range 3 {
		if err := ix.Step(ctx); err != nil {
			t.Fatal(err)
		}

		clk.add(2 * time.Minute)
	}

	if got := ix.Since(1, 0, 0); len(got) != 1 || ix.Height() != 22 {
		t.Fatalf("store dropped: %+v h=%d", got, ix.Height())
	}
}

// Missing block metas stop the scan instead of skipping those blocks.
func TestIndexer_RefusesMissingMetas(t *testing.T) {
	src := &fakeBlocks{
		latest: 30, events: map[int64][]port.ChainEvent{25: {ev(25, "Claimed", "1")}},
		pruned: map[int64]bool{25: true},
	}
	ix := NewIndexer(src, IndexerOptions{Realm: realm, Backfill: 10})

	ctx := context.Background()
	if err := ix.Step(ctx); err == nil || ix.Height() != 20 {
		t.Fatalf("pruned metas accepted: %v h=%d", err, ix.Height())
	}

	src.pruned = nil

	if err := ix.Step(ctx); err != nil {
		t.Fatal(err)
	}

	if got := ix.Since(1, 0, 0); len(got) != 1 || ix.Height() != 30 {
		t.Fatalf("%+v h=%d", got, ix.Height())
	}
}

// A failed scan halves the next range; successes double it back.
func TestRangeIndexer_ShrinksRangeOnError(t *testing.T) {
	src := &fakeRange{latest: 1000, fail: true}
	ix := NewRangeIndexer(src, IndexerOptions{Realm: realm, Backfill: 1000, MaxBlocksPerTick: 400})

	ctx := context.Background()
	for range 3 {
		if err := ix.Step(ctx); err == nil {
			t.Fatal("want error")
		}
	}

	src.fail = false

	for range 3 {
		if err := ix.Step(ctx); err != nil {
			t.Fatal(err)
		}
	}

	want := [][2]int64{{1, 400}, {1, 200}, {1, 100}, {1, 50}, {51, 150}, {151, 350}}
	if len(src.ranges) != len(want) {
		t.Fatalf("ranges %v", src.ranges)
	}

	for i, r := range want {
		if src.ranges[i] != r {
			t.Fatalf("ranges %v, want %v", src.ranges, want)
		}
	}

	if err := ix.Step(ctx); err != nil || src.ranges[6] != [2]int64{351, 750} {
		t.Fatalf("%v ranges %v", err, src.ranges)
	}
}

// hashedBlocks is a block source that reports block hashes: chain names
// the chain the source serves now.
type hashedBlocks struct {
	*fakeBlocks
	chain  string
	hashes int
}

func (h *hashedBlocks) BlockHash(_ context.Context, height int64) (string, error) {
	h.hashes++

	if height > h.latest {
		return "", nil
	}

	return h.chain + "-" + strconv.FormatInt(height, 10), nil
}

func newHashed(latest int64) *hashedBlocks {
	return &hashedBlocks{
		fakeBlocks: &fakeBlocks{latest: latest, events: map[int64][]port.ChainEvent{}, fail: map[int64]bool{}},
		chain:      "a",
	}
}

// With block hashes, a source below the cursor that serves another chain
// is re-indexed at once, and one that serves the same chain is waited for
// however long it lags.
func TestIndexer_BlockHashTellsResetFromLag(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	src := newHashed(300)
	src.events[290] = []port.ChainEvent{ev(290, "old", "1")}
	ix := NewIndexer(src, IndexerOptions{Realm: realm, Backfill: 100, Now: clk.now, AnchorLag: 10})

	ctx := context.Background()
	if err := ix.Step(ctx); err != nil || ix.anchor.Height != 290 {
		t.Fatalf("%v anchor %+v", err, ix.anchor)
	}

	// The same chain, lagging: kept even after ResetAfter.
	src.latest = 295

	for range 4 {
		if err := ix.Step(ctx); err != nil {
			t.Fatal(err)
		}

		clk.add(3 * time.Minute)
	}

	if got := ix.Since(1, 0, 0); len(got) != 1 || ix.Height() != 300 {
		t.Fatalf("lagging source wiped the store: %+v h=%d", got, ix.Height())
	}

	// Another chain at the same heights: re-indexed on the next step.
	src.chain = "b"
	src.events = map[int64][]port.ChainEvent{294: {ev(294, typeNew, "1")}}

	if err := ix.Step(ctx); err != nil {
		t.Fatal(err)
	}

	if got := ix.Since(1, 0, 0); len(got) != 1 || got[0].Type != typeNew || ix.Height() != 295 {
		t.Fatalf("%+v h=%d", got, ix.Height())
	}
}

// A chain replaced while the keeper was stopped is caught on the first
// step, even when the new chain is already above the old cursor.
func TestIndexer_DetectsResetWhileStopped(t *testing.T) {
	store := NewMemoryEventStore(0)
	src := newHashed(300)
	src.events[295] = []port.ChainEvent{ev(295, "old", "1")}

	ix := NewIndexer(src, IndexerOptions{Realm: realm, Backfill: 100, Store: store, AnchorLag: 10})
	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	src.chain, src.latest = "b", 400
	src.events = map[int64][]port.ChainEvent{399: {ev(399, typeNew, "1")}}

	restarted := NewIndexer(src, IndexerOptions{Realm: realm, Backfill: 10, Store: store, AnchorLag: 10})
	if err := restarted.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	got := restarted.Since(1, 0, 0)
	if len(got) != 1 || got[0].Type != typeNew || got[0].Seq != 2 || restarted.Height() != 400 {
		t.Fatalf("%+v h=%d", got, restarted.Height())
	}

	// The same chain after a restart is resumed, checked once.
	src.hashes = 0
	src.latest = 401
	again := NewIndexer(src, IndexerOptions{Realm: realm, Backfill: 10, Store: store, AnchorLag: 10})

	for range 3 {
		if err := again.Step(context.Background()); err != nil {
			t.Fatal(err)
		}
	}

	if len(again.Since(1, 0, 0)) != 1 || again.Height() != 401 || src.hashes != 1 {
		t.Fatalf("h=%d hash lookups %d", again.Height(), src.hashes)
	}
}

// A chain replaced while the indexer kept running (its source was away
// meanwhile and came back above the cursor, so it is never seen behind) is
// caught when the recorded block is read again, before the anchor moves.
func TestIndexer_DetectsResetWhileRunning(t *testing.T) {
	src := newHashed(300)
	src.events[295] = []port.ChainEvent{ev(295, "old", "1")}

	ix := NewIndexer(src, IndexerOptions{Realm: realm, Backfill: 100, AnchorLag: 10})

	ctx := context.Background()
	if err := ix.Step(ctx); err != nil || ix.anchor.Height != 290 {
		t.Fatalf("%v anchor %+v", err, ix.anchor)
	}

	src.chain, src.latest = "b", 400
	src.events = map[int64][]port.ChainEvent{399: {ev(399, typeNew, "1")}}

	for range 3 {
		if err := ix.Step(ctx); err != nil {
			t.Fatal(err)
		}
	}

	got := ix.Since(1, 0, 0)
	if len(got) != 1 || got[0].Type != typeNew || ix.Height() != 400 {
		t.Fatalf("old chain's events kept: %+v h=%d", got, ix.Height())
	}

	if ix.anchor.Hash != "b-390" {
		t.Fatalf("anchor %+v", ix.anchor)
	}
}

// cappedRange returns at most the heights up to done (a source cutting a
// large result short).
type cappedRange struct {
	*fakeRange
	upTo int64
}

func (c *cappedRange) RangeEvents(ctx context.Context, from, to int64, pkg string) ([]port.ChainEvent, int64, error) {
	evs, _, err := c.fakeRange.RangeEvents(ctx, from, min(to, c.upTo), pkg)

	return evs, min(to, c.upTo), err
}

// A range cut short moves the cursor only past what was returned.
func TestRangeIndexer_PartialRange(t *testing.T) {
	src := &cappedRange{fakeRange: &fakeRange{latest: 100, events: []port.ChainEvent{
		ev(30, "Claimed", "1"), ev(70, "Claimed", "1"),
	}}, upTo: 40}
	ix := NewRangeIndexer(src, IndexerOptions{Realm: realm, Backfill: 100})

	ctx := context.Background()
	if err := ix.Step(ctx); err != nil || ix.Height() != 40 || len(ix.Since(1, 0, 0)) != 1 {
		t.Fatalf("%v h=%d", err, ix.Height())
	}

	src.upTo = 1000

	if err := ix.Step(ctx); err != nil {
		t.Fatal(err)
	}

	for ix.Height() < 100 {
		if err := ix.Step(ctx); err != nil {
			t.Fatal(err)
		}
	}

	if got := ix.Since(1, 0, 0); len(got) != 2 || got[1].Height != 70 {
		t.Fatalf("%+v", got)
	}

	if src.ranges[1][0] != 41 || src.ranges[1][1] != 80 { // the next range starts after 40, sized like the last
		t.Fatalf("ranges %v", src.ranges)
	}
}

// With a retention the indexer drops old events; seq numbers keep growing,
// and a reader resuming from a dropped seq starts at the oldest kept.
func TestIndexer_RetentionDropsOldEvents(t *testing.T) {
	src := &fakeBlocks{latest: 3, events: map[int64][]port.ChainEvent{
		1: {ev(1, "a", "1")}, 2: {ev(2, "b", "1")}, 3: {ev(3, "c", "1")},
	}}
	ix := NewIndexer(src, IndexerOptions{Realm: realm, Backfill: 10, Retention: 24 * time.Hour})

	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	all := ix.Since(1, 0, 0)
	if len(all) != 3 {
		t.Fatalf("indexed %d", len(all))
	}

	blockTime := all[0].Time // the fake source's block time
	if n, err := ix.Prune(blockTime.Add(24 * time.Hour)); err != nil || n != 0 {
		t.Fatalf("nothing old yet: %d %v", n, err)
	}

	if n, err := ix.Prune(blockTime.Add(25 * time.Hour)); err != nil || n != 3 {
		t.Fatalf("old events: %d %v", n, err)
	}

	src.latest = 4
	src.events[4] = []port.ChainEvent{ev(4, "d", "1")}

	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	if got := ix.Since(1, 1, 0); len(got) != 1 || got[0].Seq != 4 || got[0].Type != "d" {
		t.Fatalf("after the prune: %+v", got)
	}

	off := NewIndexer(src, IndexerOptions{Realm: realm})
	if n, err := off.Prune(time.Now().Add(1000 * time.Hour)); err != nil || n != 0 {
		t.Fatalf("no retention: %d %v", n, err)
	}
}
