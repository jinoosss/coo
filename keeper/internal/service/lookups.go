package service

import (
	"sync"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
)

// maxLookups bounds the entries of each lookup cache.
const maxLookups = 10_000

// lookups remembers chain reads of the claim checks for a few seconds, so
// requests with made-up link keys cost one link query each instead of a
// campaign query and a link query, and repeated misses cost none:
//
//   - a campaign as read, or its absence (a campaign created right after
//     a miss is claimable once the entry expires). A stale campaign never
//     costs gas: every claim is simulated against the chain before it is
//     sent, so a pause or a change of gatekeeper still refuses it there;
//   - the absence of a link. A link registered right after a miss is
//     claimable once the entry expires. Links found on chain are never
//     cached: their claimed and revoked flags are read for every claim;
//   - the realm configuration (the hourly limit of shared claims). A
//     stale limit costs no gas either: the simulation applies the
//     current one.
//
// A nil *lookups caches nothing.
type lookups struct {
	ttl time.Duration
	now func() time.Time

	mu        sync.Mutex
	campaigns map[uint64]campaignLookup
	noLinks   map[string]time.Time // campaign/pubKey -> expiry
	cfg       *domain.RealmConfig  // nil: none cached
	cfgExp    time.Time
}

type campaignLookup struct {
	c   *domain.Campaign // nil: not found
	exp time.Time
}

// newLookups caches for ttl (<= 0: no cache).
func newLookups(ttl time.Duration, now func() time.Time) *lookups {
	if ttl <= 0 {
		return nil
	}

	if now == nil {
		now = time.Now
	}

	return &lookups{ttl: ttl, now: now, campaigns: map[uint64]campaignLookup{}, noLinks: map[string]time.Time{}}
}

// campaign returns a cached read of campaign id: ok is false when there is
// none; c is nil when the campaign was not found. c is a copy.
func (l *lookups) campaign(id uint64) (*domain.Campaign, bool) {
	if l == nil {
		return nil, false
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	e, ok := l.campaigns[id]
	if !ok {
		return nil, false
	}

	if !l.now().Before(e.exp) {
		delete(l.campaigns, id)

		return nil, false
	}

	if e.c == nil {
		return nil, true
	}

	c := *e.c

	return &c, true
}

// putCampaign caches a read of campaign id (c nil: not found).
func (l *lookups) putCampaign(id uint64, c *domain.Campaign) {
	if l == nil {
		return
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
	if _, ok := l.campaigns[id]; !ok && !roomFor(l.campaigns, now, func(e campaignLookup) time.Time { return e.exp }) {
		return
	}

	e := campaignLookup{exp: now.Add(l.ttl)}

	if c != nil {
		cp := *c
		e.c = &cp
	}

	l.campaigns[id] = e
}

// config returns a cached read of the realm configuration (nil: none).
// It is a copy.
func (l *lookups) config() *domain.RealmConfig {
	if l == nil {
		return nil
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	if l.cfg == nil || !l.now().Before(l.cfgExp) {
		l.cfg = nil

		return nil
	}

	c := *l.cfg

	return &c
}

// putConfig caches a read of the realm configuration.
func (l *lookups) putConfig(c *domain.RealmConfig) {
	if l == nil || c == nil {
		return
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	cp := *c
	l.cfg, l.cfgExp = &cp, l.now().Add(l.ttl)
}

// noLink reports whether key (campaign/pubKey) was recently not found.
func (l *lookups) noLink(key string) bool {
	if l == nil {
		return false
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	exp, ok := l.noLinks[key]
	if ok && !l.now().Before(exp) {
		delete(l.noLinks, key)

		return false
	}

	return ok
}

// putNoLink remembers that key (campaign/pubKey) was not found.
func (l *lookups) putNoLink(key string) {
	if l == nil {
		return
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
	if _, ok := l.noLinks[key]; !ok && !roomFor(l.noLinks, now, func(exp time.Time) time.Time { return exp }) {
		return
	}

	l.noLinks[key] = now.Add(l.ttl)
}

// roomFor makes room for one more entry in m (at most maxLookups): it drops
// the expired entries when m is full and reports whether there is room.
// When every entry is still fresh the new one is simply not cached.
func roomFor[K comparable, V any](m map[K]V, now time.Time, exp func(V) time.Time) bool {
	if len(m) < maxLookups {
		return true
	}

	for k, v := range m {
		if !now.Before(exp(v)) {
			delete(m, k)
		}
	}

	return len(m) < maxLookups
}
