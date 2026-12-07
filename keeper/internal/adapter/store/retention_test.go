package store

import (
	"testing"
	"time"

	"github.com/jinoosss/coo/keeper/internal/port"
)

func eventAt(campaign, seq uint64, at time.Time) port.IndexedEvent {
	e := event(campaign, seq, "Claimed")
	e.Time = at

	return e
}

// Prune drops each campaign's events older than the cutoff and nothing
// else: the cursor and seq are untouched, a client resuming from a dropped
// seq starts at the oldest event kept, and new events keep their seq.
func TestPrune_DropsOldEventsOnly(t *testing.T) {
	dir := t.TempDir()
	s := open(t, dir)
	day := 24 * time.Hour
	t0 := time.Unix(1_800_000_000, 0)

	evs := []port.IndexedEvent{
		eventAt(1, 1, t0), eventAt(2, 2, t0), eventAt(1, 3, t0.Add(day)),
		eventAt(2, 4, t0.Add(2*day)), eventAt(1, 5, t0.Add(3*day)), eventAt(3, 6, t0.Add(day)),
	}
	c := port.IndexCursor{Next: 61, Seq: 6, Anchor: port.BlockAnchor{Height: 9, Hash: "ab"}}

	if err := s.Append(evs, c); err != nil {
		t.Fatal(err)
	}

	n, err := s.Prune(t0.Add(2 * day))
	if err != nil || n != 4 { // seq 1, 2, 3, 6
		t.Fatalf("pruned %d: %v", n, err)
	}

	if got := since(t, s, 1, 0, 0); len(got) != 1 || got[0].Seq != 5 {
		t.Fatalf("campaign 1: %+v", got)
	}

	// A client resuming from a dropped seq gets the oldest event kept.
	if got := since(t, s, 2, 2, 0); len(got) != 1 || got[0].Seq != 4 {
		t.Fatalf("campaign 2 after seq 2: %+v", got)
	}

	if got := since(t, s, 3, 0, 0); len(got) != 0 {
		t.Fatalf("campaign 3: %+v", got)
	}

	if got := cursor(t, s); got != c {
		t.Fatalf("cursor changed: %+v", got)
	}

	if n, err := s.Prune(t0.Add(2 * day)); err != nil || n != 0 {
		t.Fatalf("second prune: %d %v", n, err)
	}

	// Seq keeps growing after a prune, and across a restart.
	if err := s.Append([]port.IndexedEvent{eventAt(1, 7, t0.Add(4*day))},
		port.IndexCursor{Next: 71, Seq: 7}); err != nil {
		t.Fatal(err)
	}

	s = reopen(t, s, dir)

	if got := since(t, s, 1, 0, 0); len(got) != 2 || got[0].Seq != 5 || got[1].Seq != 7 {
		t.Fatalf("after append and reopen: %+v", got)
	}
}

func TestPrune_EmptyAndClosed(t *testing.T) {
	s := open(t, t.TempDir())

	if n, err := s.Prune(time.Now()); err != nil || n != 0 {
		t.Fatalf("empty store: %d %v", n, err)
	}

	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	if _, err := s.Prune(time.Now()); err == nil {
		t.Fatal("pruned a closed store")
	}
}
