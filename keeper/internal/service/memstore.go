package service

import (
	"sort"
	"sync"
	"time"

	"github.com/jinoosss/coo/keeper/internal/port"
)

// MemoryEventStore keeps the indexed events in memory, at most perCampaign
// per campaign. It is the store of a keeper without COO_DATA_DIR: a restart
// forgets everything and re-indexes the backfill window.
type MemoryEventStore struct {
	perCampaign int

	mu         sync.RWMutex
	cursor     port.IndexCursor
	byCampaign map[uint64][]port.IndexedEvent
}

var (
	_ port.EventStore  = (*MemoryEventStore)(nil)
	_ port.EventPruner = (*MemoryEventStore)(nil)
)

// NewMemoryEventStore keeps up to perCampaign events per campaign (<= 0: 1000).
func NewMemoryEventStore(perCampaign int) *MemoryEventStore {
	if perCampaign <= 0 {
		perCampaign = 1000
	}

	return &MemoryEventStore{perCampaign: perCampaign, byCampaign: map[uint64][]port.IndexedEvent{}}
}

// Cursor implements port.EventStore.
func (m *MemoryEventStore) Cursor() (port.IndexCursor, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	return m.cursor, nil
}

// Append implements port.EventStore.
func (m *MemoryEventStore) Append(evs []port.IndexedEvent, c port.IndexCursor) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	for _, e := range evs {
		m.byCampaign[e.CampaignID] = append(m.byCampaign[e.CampaignID], e)
		if list := m.byCampaign[e.CampaignID]; len(list) > m.perCampaign {
			m.byCampaign[e.CampaignID] = append([]port.IndexedEvent(nil), list[len(list)-m.perCampaign:]...)
		}
	}

	m.cursor = c

	return nil
}

// Since implements port.EventStore.
func (m *MemoryEventStore) Since(campaignID, after uint64, limit int) ([]port.IndexedEvent, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	list := m.byCampaign[campaignID]
	i := sort.Search(len(list), func(i int) bool { return list[i].Seq > after })

	out := list[i:]
	if limit > 0 && len(out) > limit {
		out = out[:limit]
	}

	return append([]port.IndexedEvent(nil), out...), nil
}

// Reset implements port.EventStore.
func (m *MemoryEventStore) Reset(seq uint64) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	m.cursor, m.byCampaign = port.IndexCursor{Seq: seq}, map[uint64][]port.IndexedEvent{}

	return nil
}

// Prune implements port.EventPruner.
func (m *MemoryEventStore) Prune(cutoff time.Time) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	pruned := 0

	for id, list := range m.byCampaign {
		i := 0
		for i < len(list) && list[i].Time.Before(cutoff) {
			i++
		}

		if i == 0 {
			continue
		}

		pruned += i

		if i == len(list) {
			delete(m.byCampaign, id)

			continue
		}

		m.byCampaign[id] = append([]port.IndexedEvent(nil), list[i:]...)
	}

	return pruned, nil
}
