package store

import (
	"bytes"
	"context"
	"errors"
	"testing"
	"time"

	"github.com/cockroachdb/pebble"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
	"github.com/jinoosss/coo/keeper/internal/service"
)

const (
	chainID = "dev"
	realm   = "gno.land/r/jinoosss/coo"
	bob     = "g1z4hxj0nd4uhyrcu6zrl9vh8ptkddk7q8kvjl9z"
)

func open(t *testing.T, dir string) *Pebble {
	t.Helper()

	s, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}

	t.Cleanup(func() { _ = s.Close() })

	return s
}

func since(t *testing.T, s *Pebble, campaign, after uint64, limit int) []port.IndexedEvent {
	t.Helper()

	evs, err := s.Since(campaign, after, limit)
	if err != nil {
		t.Fatal(err)
	}

	return evs
}

func cursor(t *testing.T, s *Pebble) port.IndexCursor {
	t.Helper()

	c, err := s.Cursor()
	if err != nil {
		t.Fatal(err)
	}

	return c
}

func loadGuard(t *testing.T, s *Pebble) (map[string]time.Time, map[string]port.GuardSlot) {
	t.Helper()

	used, slots, err := s.LoadGuard()
	if err != nil {
		t.Fatal(err)
	}

	return used, slots
}

func reopen(t *testing.T, s *Pebble, dir string) *Pebble {
	t.Helper()

	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	return open(t, dir)
}

func event(campaign, seq uint64, typ string) port.IndexedEvent {
	return port.IndexedEvent{
		Seq: seq, Height: int64(seq) * 10, Time: time.Unix(1_700_000_000, int64(seq)), TxHash: "tx" + typ,
		Type: typ, CampaignID: campaign, Attrs: map[string]string{"campaignId": "x", "k": typ},
	}
}

func TestEvents_AppendSinceAndReopen(t *testing.T) {
	dir := t.TempDir()
	s := open(t, dir)

	if c, err := s.Cursor(); err != nil || c != (port.IndexCursor{}) {
		t.Fatalf("empty cursor: %+v %v", c, err)
	}

	evs := []port.IndexedEvent{event(1, 1, "a"), event(2, 2, "b"), event(1, 3, "c"), event(1, 4, "d")}
	if err := s.Append(evs, port.IndexCursor{Next: 41, Seq: 4}); err != nil {
		t.Fatal(err)
	}

	s = reopen(t, s, dir)

	if c, err := s.Cursor(); err != nil || c != (port.IndexCursor{Next: 41, Seq: 4}) {
		t.Fatalf("cursor: %+v %v", c, err)
	}

	got, err := s.Since(1, 0, 0)
	if err != nil || len(got) != 3 || got[0].Seq != 1 || got[2].Seq != 4 {
		t.Fatalf("since 0: %+v %v", got, err)
	}

	if e := got[1]; e.Type != "c" || e.Height != 30 || e.CampaignID != 1 || e.TxHash != "txc" ||
		!e.Time.Equal(time.Unix(1_700_000_000, 3)) || e.Attrs["k"] != "c" {
		t.Fatalf("round trip: %+v", e)
	}

	if got := since(t, s, 1, 1, 1); len(got) != 1 || got[0].Seq != 3 {
		t.Fatalf("after 1 limit 1: %+v", got)
	}

	if got := since(t, s, 1, 4, 0); len(got) != 0 {
		t.Fatalf("after last: %+v", got)
	}

	if got := since(t, s, 1, ^uint64(0), 0); len(got) != 0 {
		t.Fatalf("after max: %+v", got)
	}

	if got := since(t, s, 2, 0, 0); len(got) != 1 || got[0].Type != "b" {
		t.Fatalf("campaign 2: %+v", got)
	}

	if got := since(t, s, 3, 0, 0); len(got) != 0 {
		t.Fatalf("unknown campaign: %+v", got)
	}
}

func TestEvents_RejectsInvalid(t *testing.T) {
	s := open(t, t.TempDir())

	for _, tc := range []struct {
		evs []port.IndexedEvent
		c   port.IndexCursor
	}{
		{[]port.IndexedEvent{event(0, 1, "a")}, port.IndexCursor{Next: 1, Seq: 1}}, // no campaign
		{[]port.IndexedEvent{event(1, 0, "a")}, port.IndexCursor{Next: 1, Seq: 1}}, // no seq
		{[]port.IndexedEvent{event(1, 5, "a")}, port.IndexCursor{Next: 1, Seq: 4}}, // seq past cursor
		{nil, port.IndexCursor{Next: -1}},
	} {
		if err := s.Append(tc.evs, tc.c); err == nil {
			t.Fatalf("accepted %+v %+v", tc.evs, tc.c)
		}
	}

	// A rejected batch writes nothing.
	if c := cursor(t, s); c != (port.IndexCursor{}) {
		t.Fatalf("cursor moved: %+v", c)
	}
}

func TestEvents_ResetKeepsSeq(t *testing.T) {
	s := open(t, t.TempDir())

	evs := []port.IndexedEvent{event(1, 1, "a"), event(1, 2, "b")}
	if err := s.Append(evs, port.IndexCursor{Next: 9, Seq: 2}); err != nil {
		t.Fatal(err)
	}

	if err := s.Reset(2); err != nil {
		t.Fatal(err)
	}

	if c := cursor(t, s); c != (port.IndexCursor{Seq: 2}) {
		t.Fatalf("cursor: %+v", c)
	}

	if got := since(t, s, 1, 0, 0); len(got) != 0 {
		t.Fatalf("events left: %+v", got)
	}
}

func TestBind_DropsAnotherChainsEvents(t *testing.T) {
	dir := t.TempDir()
	s := open(t, dir)

	if reset, err := s.Bind(chainID, realm); err != nil || reset {
		t.Fatalf("first bind: %v %v", reset, err)
	}

	secret, err := s.Secret()
	if err != nil || len(secret) != secretLen {
		t.Fatalf("secret: %x %v", secret, err)
	}

	if err := s.Append([]port.IndexedEvent{event(1, 1, "a")}, port.IndexCursor{Next: 5, Seq: 1}); err != nil {
		t.Fatal(err)
	}

	if err := s.UseChallenge("ch", time.Now().Add(time.Hour), nil); err != nil {
		t.Fatal(err)
	}

	s = reopen(t, s, dir)

	if reset, err := s.Bind(chainID, realm); err != nil || reset {
		t.Fatalf("same chain: %v %v", reset, err)
	}

	if got := since(t, s, 1, 0, 0); len(got) != 1 {
		t.Fatalf("same chain lost events: %+v", got)
	}

	if again, err := s.Secret(); err != nil || !bytes.Equal(again, secret) {
		t.Fatal("secret changed across restarts")
	}

	if reset, err := s.Bind("test12", realm); err != nil || !reset {
		t.Fatalf("other chain: %v %v", reset, err)
	}

	if got := since(t, s, 1, 0, 0); len(got) != 0 {
		t.Fatalf("old chain events kept: %+v", got)
	}

	if c := cursor(t, s); c != (port.IndexCursor{}) {
		t.Fatalf("old chain cursor kept: %+v", c)
	}

	if used, _ := loadGuard(t, s); len(used) != 1 {
		t.Fatalf("guard state is not chain data: %+v", used)
	}

	if _, err := s.Bind("", realm); err == nil {
		t.Fatal("empty chain id accepted")
	}
}

func TestGuardState_RoundTrip(t *testing.T) {
	dir := t.TempDir()
	s := open(t, dir)
	exp := time.Unix(1_800_000_000, 0)
	start := time.Unix(1_700_000_000, 123)

	if err := s.UseChallenge("c1", exp, map[string]port.GuardSlot{"1.2.3.4|7": {Start: start, N: 2}}); err != nil {
		t.Fatal(err)
	}

	if err := s.UseChallenge("c2", exp, nil); err != nil {
		t.Fatal(err)
	}

	if err := s.PutSlot("5.6.7.8|7", port.GuardSlot{Start: start, N: 1}); err != nil {
		t.Fatal(err)
	}

	if err := s.PutSlot("x", port.GuardSlot{N: -1}); err == nil {
		t.Fatal("negative count accepted")
	}

	if err := s.UseChallenge("", exp, nil); err == nil {
		t.Fatal("empty challenge accepted")
	}

	s = reopen(t, s, dir)

	used, slots, err := s.LoadGuard()
	if err != nil || len(used) != 2 || !used["c1"].Equal(exp) || len(slots) != 2 {
		t.Fatalf("load: %+v %+v %v", used, slots, err)
	}

	if sl := slots["1.2.3.4|7"]; sl.N != 2 || !sl.Start.Equal(start) {
		t.Fatalf("slot: %+v", sl)
	}

	if err := s.DeleteGuard([]string{"c1"}, []string{"5.6.7.8|7", "missing"}); err != nil {
		t.Fatal(err)
	}

	used, slots = loadGuard(t, s)
	if len(used) != 1 || len(slots) != 1 {
		t.Fatalf("after delete: %+v %+v", used, slots)
	}
}

func TestClosed(t *testing.T) {
	s := open(t, t.TempDir())
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	if err := s.Close(); err != nil {
		t.Fatalf("second close: %v", err)
	}

	if _, err := s.Cursor(); !errors.Is(err, ErrClosed) {
		t.Fatalf("cursor after close: %v", err)
	}

	if err := s.PutSlot("k", port.GuardSlot{}); !errors.Is(err, ErrClosed) {
		t.Fatalf("put after close: %v", err)
	}
}

func TestOpen_LocksTheDirectory(t *testing.T) {
	dir := t.TempDir()
	open(t, dir)

	if s, err := Open(dir, nil); err == nil {
		_ = s.Close()

		t.Fatal("a second keeper opened the same store")
	}
}

func TestPrefixEnd(t *testing.T) {
	for in, want := range map[string]string{"/a/": "/a0", "a\xff": "b", "\xff\xff": ""} {
		if got := string(prefixEnd(in)); got != want {
			t.Fatalf("prefixEnd(%q) = %q, want %q", in, got, want)
		}
	}
}

// --- the services on the store, across a restart ---

type blocks struct {
	latest int64
	events map[int64][]port.ChainEvent
}

func (b *blocks) LatestHeight(context.Context) (int64, error) { return b.latest, nil }

func (b *blocks) BlockMetas(_ context.Context, from, to int64) ([]port.BlockMeta, error) {
	var out []port.BlockMeta
	for h := from; h <= to; h++ {
		out = append(out, port.BlockMeta{Height: h, NumTxs: len(b.events[h])})
	}

	return out, nil
}

func (b *blocks) RealmEvents(_ context.Context, h int64, _ string) ([]port.ChainEvent, error) {
	return b.events[h], nil
}

func chainEvent(h int64, typ string) port.ChainEvent {
	return port.ChainEvent{Height: h, Time: time.Unix(h, 0), Type: typ, Attrs: map[string]string{"campaignId": "1"}}
}

func TestIndexer_ResumesFromTheStore(t *testing.T) {
	dir := t.TempDir()
	s := open(t, dir)
	src := &blocks{latest: 50, events: map[int64][]port.ChainEvent{
		45: {chainEvent(45, "a")}, 48: {chainEvent(48, "b")},
	}}

	ix := service.NewIndexer(src, service.IndexerOptions{Realm: realm, Backfill: 10, Store: s})
	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	// Restart much later: a memory indexer would only backfill 10 blocks
	// and lose height 60; the stored one resumes at 51.
	s = reopen(t, s, dir)
	src.latest = 200
	src.events[60] = []port.ChainEvent{chainEvent(60, "c")}
	src.events[45] = []port.ChainEvent{chainEvent(45, "dup")} // must not be rescanned

	now := time.Unix(1_800_000_000, 0)
	clock := func() time.Time { return now }

	ix = service.NewIndexer(src, service.IndexerOptions{Realm: realm, Backfill: 10, Store: s, Now: clock})
	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	got := ix.Since(1, 0, 0)
	if len(got) != 3 || got[0].Type != "a" || got[1].Type != "b" || got[2].Type != "c" || got[2].Seq != 3 {
		t.Fatalf("%+v", got)
	}

	if ix.Height() != 200 {
		t.Fatalf("height %d", ix.Height())
	}

	// The chain is reset: old events go, seq keeps growing.
	src.latest, src.events = 5, map[int64][]port.ChainEvent{3: {chainEvent(3, "new")}}

	for range 2 { // confirmed once below the cursor for ResetAfter (5m)
		if err := ix.Step(context.Background()); err != nil {
			t.Fatal(err)
		}

		now = now.Add(6 * time.Minute)
	}

	if got := ix.Since(1, 0, 0); len(got) != 1 || got[0].Type != "new" || got[0].Seq != 4 {
		t.Fatalf("after reset: %+v", got)
	}
}

func solve(g *service.SharedGuard, ip string) domain.ClaimProof {
	ch := g.Issue(7, ip)

	return domain.ClaimProof{Challenge: ch.Value, Nonce: service.SolvePow(ch.Value, bob, ch.Bits), ClientIP: ip}
}

func TestGuard_SurvivesRestart(t *testing.T) {
	dir := t.TempDir()
	s := open(t, dir)

	secret, err := s.Secret()
	if err != nil {
		t.Fatal(err)
	}

	o := service.GuardOptions{Secret: secret, Bits: 4, PerIPLimit: 2, Store: s}

	g, err := service.NewSharedGuard(o)
	if err != nil {
		t.Fatal(err)
	}

	first := solve(g, "1.2.3.4")
	if _, err = g.Check(context.Background(), 7, bob, first); err != nil {
		t.Fatal(err)
	}

	// A failed claim gives its slot back, and that is stored too.
	release, err := g.Check(context.Background(), 7, bob, solve(g, "1.2.3.4"))
	if err != nil {
		t.Fatal(err)
	}

	release()

	s = reopen(t, s, dir)
	o.Store = s

	g, err = service.NewSharedGuard(o)
	if err != nil {
		t.Fatal(err)
	}

	if _, err = g.Check(context.Background(), 7, bob, first); domain.CodeOf(err) != domain.CodeChallenge {
		t.Fatalf("replayed challenge after restart: %v", err)
	}

	if _, err = g.Check(context.Background(), 7, bob, solve(g, "1.2.3.4")); err != nil {
		t.Fatalf("second slot: %v", err)
	}

	_, err = g.Check(context.Background(), 7, bob, solve(g, "1.2.3.4"))
	if domain.CodeOf(err) != domain.CodeRateLimited {
		t.Fatalf("per-IP limit reset by the restart: %v", err)
	}

	if _, err := g.Check(context.Background(), 7, bob, solve(g, "5.6.7.8")); err != nil {
		t.Fatalf("other IP: %v", err)
	}
}

func TestGuard_DropsExpiredOnLoad(t *testing.T) {
	s := open(t, t.TempDir())
	now := time.Unix(1_800_000_000, 0)

	stale := port.GuardSlot{Start: now.Add(-48 * time.Hour), N: 3}
	if err := s.UseChallenge("old", now.Add(-time.Minute), map[string]port.GuardSlot{"ip|1": stale}); err != nil {
		t.Fatal(err)
	}

	if err := s.UseChallenge("live", now.Add(time.Minute), nil); err != nil {
		t.Fatal(err)
	}

	if _, err := service.NewSharedGuard(service.GuardOptions{
		Secret: []byte("k"), PerIPLimit: 1, Store: s, Now: func() time.Time { return now },
	}); err != nil {
		t.Fatal(err)
	}

	used, slots := loadGuard(t, s)
	if len(used) != 1 || used["live"].IsZero() || len(slots) != 0 {
		t.Fatalf("expired state kept: %+v %+v", used, slots)
	}
}

func TestCursor_Anchor(t *testing.T) {
	dir := t.TempDir()
	s := open(t, dir)

	c := port.IndexCursor{Next: 300, Seq: 7, Anchor: port.BlockAnchor{Height: 236, Hash: "ab01"}}
	if err := s.Append(nil, c); err != nil {
		t.Fatal(err)
	}

	s = reopen(t, s, dir)
	if got := cursor(t, s); got != c {
		t.Fatalf("%+v", got)
	}

	// A cursor written before anchors existed (16 bytes) still reads.
	if err := s.db.Set([]byte(keyCursor), append(u64(9), u64(2)...), nil); err != nil {
		t.Fatal(err)
	}

	if got := cursor(t, s); got != (port.IndexCursor{Next: 9, Seq: 2}) {
		t.Fatalf("legacy: %+v", got)
	}

	if err := s.Reset(7); err != nil || cursor(t, s) != (port.IndexCursor{Seq: 7}) {
		t.Fatalf("reset: %v %+v", err, cursor(t, s))
	}
}

// Open drops the campaigns an older keeper left to purge.
func TestOpenDropsOldPurgeList(t *testing.T) {
	dir := t.TempDir()
	s := open(t, dir)

	key := append([]byte(prefixOldPurges), u64(9)...)
	if err := s.db.Set(key, nil, pebble.Sync); err != nil {
		t.Fatal(err)
	}

	s = reopen(t, s, dir)

	if _, found, err := s.get(key); err != nil || found {
		t.Fatalf("old purge entry kept: %v %v", found, err)
	}
}
