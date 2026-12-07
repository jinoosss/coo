// Package store is the keeper's embedded storage on pebble (the engine and
// key layout follow gnolang/tx-indexer's storage). It keeps what the keeper
// would otherwise lose on restart: the indexed realm events with the
// indexer cursor, the shared-link bot checks and the challenge secret.
//
// Everything in it can be rebuilt from the chain or safely forgotten: the
// chain stays the source of truth for gifts, claims and campaigns. Deleting
// the directory only costs a re-index of the backfill window.
//
// Pebble locks its directory, so two keepers cannot share one store.
package store

import (
	"bytes"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"sync"
	"time"

	"github.com/cockroachdb/pebble"
	"github.com/cockroachdb/pebble/vfs"

	"github.com/jinoosss/coo/keeper/internal/port"
)

// Key layout. Numbers are big-endian so keys sort by them.
//
//	/meta/version                 schema version (uint64)
//	/meta/chain                   chainID \x00 realm the data belongs to
//	/meta/cursor                  indexer cursor: next height, last seq
//	                              [, anchor height, anchor block hash]
//	/meta/secret                  challenge HMAC secret (32 bytes)
//	/data/ev/<campaign><seq>      one indexed event (JSON)
//	/guard/ch/<challenge>         used challenge: expiry (unix seconds)
//	/guard/ip/<ip|campaign>       per-IP slot: start (unix nanos), count
//
// /closer/purge/ held the campaigns an older keeper closed and had not purged
// yet; Open drops what is left of it.
const (
	keyVersion = "/meta/version"
	keyChain   = "/meta/chain"
	keyCursor  = "/meta/cursor"
	keySecret  = "/meta/secret"

	prefixEvents     = "/data/ev/"
	prefixChallenges = "/guard/ch/"
	prefixSlots      = "/guard/ip/"
	prefixOldPurges  = "/closer/purge/"

	schemaVersion = 1
	secretLen     = 32
)

// ErrClosed is returned after Close.
var ErrClosed = errors.New("store is closed")

// Pebble is the keeper store.
type Pebble struct {
	// mu guards closed: operations hold it shared so Close waits for them
	// (an HTTP handler may still be running while the keeper shuts down).
	mu     sync.RWMutex
	closed bool
	db     *pebble.DB
}

var (
	_ port.EventStore  = (*Pebble)(nil)
	_ port.EventPruner = (*Pebble)(nil)
	_ port.GuardStore  = (*Pebble)(nil)
)

// Open opens (creating if needed) the store in dir. The files it creates
// are private to the keeper's user; MakePrivate tightens a directory that
// already exists.
func Open(dir string, log *slog.Logger) (*Pebble, error) {
	if dir == "" {
		return nil, errors.New("store directory is empty")
	}

	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}

	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("store directory: %w", err)
	}

	db, err := pebble.Open(dir, &pebble.Options{
		// The files hold the challenge secret: 0600 whatever the umask.
		FS:     privateFS{vfs.Default},
		Logger: pebbleLogger{log: log.With("component", "pebble")},
		EventListener: &pebble.EventListener{
			BackgroundError: func(err error) { log.Error("pebble background error", "err", err) },
		},
	})
	if err != nil {
		return nil, fmt.Errorf("open store %s: %w", dir, err)
	}

	s := &Pebble{db: db}
	if err := s.checkVersion(); err != nil {
		return nil, errors.Join(err, db.Close())
	}

	if err := db.DeleteRange([]byte(prefixOldPurges), prefixEnd(prefixOldPurges), pebble.NoSync); err != nil {
		return nil, errors.Join(err, db.Close())
	}

	return s, nil
}

// Close flushes and closes the store; later calls return ErrClosed.
func (s *Pebble) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.closed {
		return nil
	}

	s.closed = true

	return s.db.Close()
}

func (s *Pebble) checkVersion() error {
	v, ok, err := s.get([]byte(keyVersion))
	if err != nil {
		return err
	}

	if !ok {
		return s.db.Set([]byte(keyVersion), u64(schemaVersion), pebble.Sync)
	}

	if len(v) != 8 || binary.BigEndian.Uint64(v) != schemaVersion {
		return fmt.Errorf("store schema version %x is not %d: move the directory away to start fresh", v, schemaVersion)
	}

	return nil
}

// Bind ties the store to a chain and realm. Data of another chain or realm
// (a new COO_CHAIN_ID, a redeployed realm) is dropped, and Bind reports it.
func (s *Pebble) Bind(chainID, realm string) (bool, error) {
	if chainID == "" || realm == "" {
		return false, errors.New("chain id and realm are required")
	}

	if openErr := s.open(); openErr != nil {
		return false, openErr
	}
	defer s.mu.RUnlock()

	want := []byte(chainID + "\x00" + realm)

	got, ok, err := s.get([]byte(keyChain))
	if err != nil {
		return false, err
	}

	if ok && bytes.Equal(got, want) {
		return false, nil
	}

	b := s.db.NewBatch()
	defer b.Close()

	// Indexed events and the cursor belong to the old chain. The guard
	// state and the secret are not chain data and expire on their own.
	if err := b.DeleteRange([]byte(prefixEvents), prefixEnd(prefixEvents), nil); err != nil {
		return false, err
	}

	if err := b.Delete([]byte(keyCursor), nil); err != nil {
		return false, err
	}

	if err := b.Set([]byte(keyChain), want, nil); err != nil {
		return false, err
	}

	return ok, b.Commit(pebble.Sync)
}

// Secret returns the stored challenge secret, creating it on first use, so
// challenges stay valid across restarts without COO_CHALLENGE_SECRET.
func (s *Pebble) Secret() ([]byte, error) {
	if err := s.open(); err != nil {
		return nil, err
	}
	defer s.mu.RUnlock()

	v, ok, err := s.get([]byte(keySecret))
	if err != nil {
		return nil, err
	}

	if ok {
		if len(v) != secretLen {
			return nil, fmt.Errorf("stored secret has %d bytes, want %d", len(v), secretLen)
		}

		return v, nil
	}

	v = make([]byte, secretLen)
	if _, err := rand.Read(v); err != nil {
		return nil, err
	}

	if err := s.db.Set([]byte(keySecret), v, pebble.Sync); err != nil {
		return nil, err
	}

	return v, nil
}

// Cursor implements port.EventStore.
func (s *Pebble) Cursor() (port.IndexCursor, error) {
	if err := s.open(); err != nil {
		return port.IndexCursor{}, err
	}
	defer s.mu.RUnlock()

	v, ok, err := s.get([]byte(keyCursor))
	if err != nil || !ok {
		return port.IndexCursor{}, err
	}

	// 16 bytes; 24+ with an anchor (written by newer keepers).
	if len(v) != 16 && len(v) < 24 {
		return port.IndexCursor{}, fmt.Errorf("corrupt cursor (%d bytes)", len(v))
	}

	next, anchor := binary.BigEndian.Uint64(v[:8]), uint64(0)
	if len(v) >= 24 {
		anchor = binary.BigEndian.Uint64(v[16:24])
	}

	if next > 1<<62 || anchor > 1<<62 {
		return port.IndexCursor{}, fmt.Errorf("corrupt cursor height %d/%d", next, anchor)
	}

	c := port.IndexCursor{Next: int64(next), Seq: binary.BigEndian.Uint64(v[8:16])}
	if len(v) >= 24 {
		c.Anchor = port.BlockAnchor{Height: int64(anchor), Hash: string(v[24:])}
	}

	return c, nil
}

// cursorValue encodes a cursor: next height, seq, then the anchor if any.
// Callers refuse negative heights.
func cursorValue(c port.IndexCursor) []byte {
	v := append(u64(uint64(c.Next)), u64(c.Seq)...) //nolint:gosec // non-negative (checked by the callers)
	if c.Anchor.Height > 0 {
		v = append(append(v, u64(uint64(c.Anchor.Height))...), c.Anchor.Hash...)
	}

	return v
}

// storedEvent is the JSON value of one event (the key holds campaign and seq).
type storedEvent struct {
	Height int64             `json:"h"`
	Time   int64             `json:"t"` // unix nanos
	TxHash string            `json:"tx,omitempty"`
	Type   string            `json:"type"`
	Attrs  map[string]string `json:"attrs,omitempty"`
}

// Append implements port.EventStore: the events and the cursor in one
// synced batch.
func (s *Pebble) Append(evs []port.IndexedEvent, c port.IndexCursor) error {
	if c.Next < 0 || c.Anchor.Height < 0 {
		return fmt.Errorf("negative cursor height %d/%d", c.Next, c.Anchor.Height)
	}

	if err := s.open(); err != nil {
		return err
	}
	defer s.mu.RUnlock()

	b := s.db.NewBatch()
	defer b.Close()

	for _, e := range evs {
		if e.CampaignID == 0 || e.Seq == 0 || e.Seq > c.Seq {
			return fmt.Errorf("invalid event campaign=%d seq=%d (cursor seq %d)", e.CampaignID, e.Seq, c.Seq)
		}

		v, err := json.Marshal(storedEvent{
			Height: e.Height, Time: e.Time.UnixNano(), TxHash: e.TxHash, Type: e.Type, Attrs: e.Attrs,
		})
		if err != nil {
			return err
		}

		if err := b.Set(eventKey(e.CampaignID, e.Seq), v, nil); err != nil {
			return err
		}
	}

	if err := b.Set([]byte(keyCursor), cursorValue(c), nil); err != nil {
		return err
	}

	// Cursor-only writes come every poll; losing the last few on a crash
	// just rescans those blocks. Events are synced.
	opt := pebble.NoSync
	if len(evs) > 0 {
		opt = pebble.Sync
	}

	return b.Commit(opt)
}

// Since implements port.EventStore.
func (s *Pebble) Since(campaignID, after uint64, limit int) ([]port.IndexedEvent, error) {
	if err := s.open(); err != nil {
		return nil, err
	}
	defer s.mu.RUnlock()

	if after == ^uint64(0) {
		return nil, nil
	}

	it, err := s.db.NewIter(&pebble.IterOptions{
		LowerBound: eventKey(campaignID, after+1),
		UpperBound: prefixEnd(string(eventPrefix(campaignID))),
	})
	if err != nil {
		return nil, err
	}

	var out []port.IndexedEvent

	for ok := it.First(); ok && (limit <= 0 || len(out) < limit); ok = it.Next() {
		k := it.Key()
		if len(k) != len(prefixEvents)+16 {
			return nil, errors.Join(fmt.Errorf("corrupt event key %x", k), it.Close())
		}

		var v storedEvent
		if err := json.Unmarshal(it.Value(), &v); err != nil {
			return nil, errors.Join(fmt.Errorf("corrupt event %x: %w", k, err), it.Close())
		}

		out = append(out, port.IndexedEvent{
			Seq: binary.BigEndian.Uint64(k[len(k)-8:]), Height: v.Height, Time: time.Unix(0, v.Time),
			TxHash: v.TxHash, Type: v.Type, CampaignID: campaignID, Attrs: v.Attrs,
		})
	}

	return out, errors.Join(it.Error(), it.Close())
}

// Reset implements port.EventStore.
func (s *Pebble) Reset(seq uint64) error {
	if err := s.open(); err != nil {
		return err
	}
	defer s.mu.RUnlock()

	b := s.db.NewBatch()
	defer b.Close()

	if err := b.DeleteRange([]byte(prefixEvents), prefixEnd(prefixEvents), nil); err != nil {
		return err
	}

	if err := b.Set([]byte(keyCursor), cursorValue(port.IndexCursor{Seq: seq}), nil); err != nil {
		return err
	}

	return b.Commit(pebble.Sync)
}

// Prune implements port.EventPruner. Events are keyed by campaign, then
// seq, and a campaign's events come in chain order, so its old events are
// a prefix of its keys: each campaign costs one seek, and its old events
// one range deletion.
func (s *Pebble) Prune(cutoff time.Time) (int, error) {
	if err := s.open(); err != nil {
		return 0, err
	}
	defer s.mu.RUnlock()

	it, err := s.db.NewIter(&pebble.IterOptions{
		LowerBound: []byte(prefixEvents), UpperBound: prefixEnd(prefixEvents),
	})
	if err != nil {
		return 0, err
	}

	b := s.db.NewBatch()
	defer b.Close()

	pruned := 0

	for ok := it.First(); ok; {
		k := it.Key()
		if len(k) != len(prefixEvents)+16 {
			return 0, errors.Join(fmt.Errorf("corrupt event key %x", k), it.Close())
		}

		campaign := append([]byte(nil), k[:len(prefixEvents)+8]...)
		old := 0

		var end []byte // just past the newest old event

		for ok && bytes.HasPrefix(it.Key(), campaign) {
			var v storedEvent
			if err := json.Unmarshal(it.Value(), &v); err != nil {
				return 0, errors.Join(fmt.Errorf("corrupt event %x: %w", it.Key(), err), it.Close())
			}

			if !time.Unix(0, v.Time).Before(cutoff) {
				break
			}

			// The deletion ends right after this key, not at the end of the
			// campaign: an event appended meanwhile is never in it.
			end = append(append([]byte(nil), it.Key()...), 0)
			old++
			ok = it.Next()
		}

		if old > 0 {
			if err := b.DeleteRange(campaign, end, nil); err != nil {
				return 0, errors.Join(err, it.Close())
			}

			pruned += old
		}

		ok = it.SeekGE(prefixEnd(string(campaign))) // the next campaign
	}

	if err := errors.Join(it.Error(), it.Close()); err != nil {
		return 0, err
	}

	if pruned == 0 {
		return 0, nil
	}

	return pruned, b.Commit(pebble.Sync)
}

// LoadGuard implements port.GuardStore.
func (s *Pebble) LoadGuard() (map[string]time.Time, map[string]port.GuardSlot, error) {
	if err := s.open(); err != nil {
		return nil, nil, err
	}
	defer s.mu.RUnlock()

	used := map[string]time.Time{}

	if err := s.scan(prefixChallenges, func(k string, v []byte) error {
		if len(v) != 8 {
			return fmt.Errorf("corrupt challenge %q", k)
		}

		used[k] = time.Unix(int64(binary.BigEndian.Uint64(v)), 0) //nolint:gosec // written from a unix time

		return nil
	}); err != nil {
		return nil, nil, err
	}

	slots := map[string]port.GuardSlot{}

	if err := s.scan(prefixSlots, func(k string, v []byte) error {
		if len(v) != 16 {
			return fmt.Errorf("corrupt slot %q", k)
		}

		n := binary.BigEndian.Uint64(v[8:])
		if n > 1<<31 {
			return fmt.Errorf("corrupt slot %q count %d", k, n)
		}

		start := int64(binary.BigEndian.Uint64(v[:8])) //nolint:gosec // written from UnixNano
		slots[k] = port.GuardSlot{Start: time.Unix(0, start), N: int(n)}

		return nil
	}); err != nil {
		return nil, nil, err
	}

	return used, slots, nil
}

// UseChallenge implements port.GuardStore.
func (s *Pebble) UseChallenge(challenge string, exp time.Time, slots map[string]port.GuardSlot) error {
	if challenge == "" {
		return errors.New("empty challenge")
	}

	if err := s.open(); err != nil {
		return err
	}
	defer s.mu.RUnlock()

	b := s.db.NewBatch()
	defer b.Close()

	expiry := uint64(max(exp.Unix(), 0))
	if err := b.Set([]byte(prefixChallenges+challenge), u64(expiry), nil); err != nil {
		return err
	}

	for key, slot := range slots {
		if key == "" {
			return errors.New("empty slot key")
		}

		v, err := slotValue(slot)
		if err != nil {
			return err
		}

		if err := b.Set([]byte(prefixSlots+key), v, nil); err != nil {
			return err
		}
	}

	return b.Commit(pebble.Sync)
}

// PutSlot implements port.GuardStore.
func (s *Pebble) PutSlot(key string, slot port.GuardSlot) error {
	if key == "" {
		return errors.New("empty slot key")
	}

	v, err := slotValue(slot)
	if err != nil {
		return err
	}

	if err := s.open(); err != nil {
		return err
	}
	defer s.mu.RUnlock()

	return s.db.Set([]byte(prefixSlots+key), v, pebble.Sync)
}

// DeleteGuard implements port.GuardStore.
func (s *Pebble) DeleteGuard(challenges, slots []string) error {
	if err := s.open(); err != nil {
		return err
	}
	defer s.mu.RUnlock()

	b := s.db.NewBatch()
	defer b.Close()

	for _, k := range challenges {
		if err := b.Delete([]byte(prefixChallenges+k), nil); err != nil {
			return err
		}
	}

	for _, k := range slots {
		if err := b.Delete([]byte(prefixSlots+k), nil); err != nil {
			return err
		}
	}

	return b.Commit(pebble.NoSync) // a lost delete is redone by the next gc
}

// open takes the shared lock; on success the caller must RUnlock.
func (s *Pebble) open() error {
	s.mu.RLock()

	if s.closed {
		s.mu.RUnlock()

		return ErrClosed
	}

	return nil
}

// get returns a copy of the value of key.
func (s *Pebble) get(key []byte) ([]byte, bool, error) {
	v, c, err := s.db.Get(key)
	if errors.Is(err, pebble.ErrNotFound) {
		return nil, false, nil
	}

	if err != nil {
		return nil, false, err
	}

	out := append([]byte(nil), v...)

	return out, true, c.Close()
}

// scan calls fn for every key under prefix (key without the prefix).
func (s *Pebble) scan(prefix string, fn func(k string, v []byte) error) error {
	it, err := s.db.NewIter(&pebble.IterOptions{LowerBound: []byte(prefix), UpperBound: prefixEnd(prefix)})
	if err != nil {
		return err
	}

	for ok := it.First(); ok; ok = it.Next() {
		if err := fn(string(it.Key()[len(prefix):]), it.Value()); err != nil {
			return errors.Join(err, it.Close())
		}
	}

	return errors.Join(it.Error(), it.Close())
}

func slotValue(s port.GuardSlot) ([]byte, error) {
	if s.N < 0 {
		return nil, fmt.Errorf("negative slot count %d", s.N)
	}

	return append(u64(uint64(s.Start.UnixNano())), u64(uint64(s.N))...), nil
}

func eventPrefix(campaignID uint64) []byte {
	return append([]byte(prefixEvents), u64(campaignID)...)
}

func eventKey(campaignID, seq uint64) []byte {
	return append(eventPrefix(campaignID), u64(seq)...)
}

// prefixEnd is the smallest key above every key starting with prefix.
func prefixEnd(prefix string) []byte {
	end := []byte(prefix)
	for i := len(end) - 1; i >= 0; i-- {
		if end[i] < 0xff {
			end[i]++

			return end[:i+1]
		}
	}

	return nil // all 0xff: no upper bound
}

func u64(v uint64) []byte {
	return binary.BigEndian.AppendUint64(nil, v)
}

// pebbleLogger sends pebble's messages to slog. Fatalf ends the process as
// pebble's default logger does: pebble calls it on unrecoverable corruption.
type pebbleLogger struct{ log *slog.Logger }

func (l pebbleLogger) Infof(format string, args ...any) { l.log.Info(fmt.Sprintf(format, args...)) }

func (l pebbleLogger) Fatalf(format string, args ...any) {
	l.log.Error(fmt.Sprintf(format, args...))
	os.Exit(1)
}
