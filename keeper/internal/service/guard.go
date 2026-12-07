package service

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"maps"
	"math/bits"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
)

// SharedGuard protects shared (one QR, many recipients) campaigns from bots.
// The realm only accepts shared claims submitted by the campaign gatekeeper,
// so these checks cannot be bypassed by submitting directly:
//
//   - a stateless proof-of-work challenge (HMAC-signed, bound to the campaign
//     and optionally to the client network, solved for one recipient
//     address, single use),
//   - a per-IP limit of successful claims per campaign,
//   - an optional Cloudflare Turnstile token.
type SharedGuard struct {
	o GuardOptions

	mu     sync.Mutex
	used   map[string]time.Time // challenge -> expiry
	perIP  map[string]*ipSlot   // ip|campaign -> slot
	lastGC time.Time
}

type ipSlot struct {
	start time.Time
	n     int
}

// GuardOptions configure NewSharedGuard.
type GuardOptions struct {
	// Secret signs challenges; random when empty. Run a single keeper
	// instance per key: the used challenges, the per-IP slots and the
	// account sequence live in this process, so a second instance would
	// accept every challenge again and double the limits.
	Secret []byte
	// Bits is the proof-of-work difficulty in leading zero bits of
	// sha256 (18 ≈ 260k hashes, well under a second in a browser).
	Bits int
	TTL  time.Duration
	// PerIPLimit is the number of successful claims allowed per client IP
	// and campaign within PerIPWindow (0 disables the limit).
	PerIPLimit  int
	PerIPWindow time.Duration
	// WideFactor bounds an IPv6 client's /48 to WideFactor times
	// PerIPLimit per campaign, on top of the /64 limit (0: no /48 tier).
	WideFactor int
	// Store keeps the used challenges and per-IP counts across restarts;
	// nil: in memory only.
	Store port.GuardStore
	// BindIP ties a challenge to the network (ClaimProof.ClientIP) that
	// fetched it, so a solver farm cannot hand solved challenges to other
	// networks. Off by default: a phone that hops between Wi-Fi and mobile
	// data while solving would have to start over.
	BindIP bool
	// Captcha is optional; when set every shared claim needs a token.
	Captcha        port.CaptchaVerifier
	CaptchaSiteKey string
	Now            func() time.Time
}

// SharedInfo is published in GET /v1/config.
type SharedInfo struct {
	Enabled        bool
	PowBits        int
	CaptchaSiteKey string
}

// Challenge is GET /v1/challenge.
type Challenge struct {
	Value     string
	Bits      int
	ExpiresAt time.Time
}

// NewSharedGuard applies defaults (18 bits, 5 min TTL, 24 h IP window).
func NewSharedGuard(o GuardOptions) (*SharedGuard, error) {
	if len(o.Secret) == 0 {
		o.Secret = make([]byte, 32)
		if _, err := rand.Read(o.Secret); err != nil {
			return nil, err
		}
	}

	if o.Bits <= 0 {
		o.Bits = 18
	}

	if o.Bits > 32 {
		return nil, fmt.Errorf("proof-of-work bits must be <= 32")
	}

	if o.TTL <= 0 {
		o.TTL = 5 * time.Minute
	}

	if o.PerIPWindow <= 0 {
		o.PerIPWindow = 24 * time.Hour
	}

	if o.Now == nil {
		o.Now = time.Now
	}

	g := &SharedGuard{o: o, used: map[string]time.Time{}, perIP: map[string]*ipSlot{}}
	if o.Store == nil {
		return g, nil
	}

	used, slots, err := o.Store.LoadGuard()
	if err != nil {
		return nil, fmt.Errorf("guard store: %w", err)
	}

	maps.Copy(g.used, used)

	for k, s := range slots {
		g.perIP[k] = &ipSlot{start: s.Start, n: s.N}
	}

	g.gc(o.Now()) // lastGC is zero: drops what expired while stopped

	return g, nil
}

// Info describes the checks clients must pass.
func (g *SharedGuard) Info() SharedInfo {
	return SharedInfo{Enabled: true, PowBits: g.o.Bits, CaptchaSiteKey: g.o.CaptchaSiteKey}
}

// Issue creates a challenge "<campaign>.<expiry>.<bits>.<random>.<mac>" for
// a client network (only part of the MAC, with BindIP).
func (g *SharedGuard) Issue(campaignID uint64, clientIP string) Challenge {
	var r [12]byte

	_, _ = rand.Read(r[:])
	exp := g.o.Now().Add(g.o.TTL).Truncate(time.Second)
	body := fmt.Sprintf("%d.%d.%d.%s", campaignID, exp.Unix(), g.o.Bits, hex.EncodeToString(r[:]))

	return Challenge{Value: body + "." + g.mac(body, clientIP), Bits: g.o.Bits, ExpiresAt: exp}
}

func (g *SharedGuard) mac(body, clientIP string) string {
	m := hmac.New(sha256.New, g.o.Secret)
	if g.o.BindIP {
		m.Write([]byte("coo:challenge:v2|" + clientIP + "|" + body))
	} else {
		m.Write([]byte("coo:challenge:v1|" + body))
	}

	return hex.EncodeToString(m.Sum(nil)[:16])
}

// Precheck runs the checks of a shared claim that need no chain query
// (challenge MAC, expiry, not used yet, proof of work) without taking
// anything, so a forged or replayed request is refused before it costs
// chain queries or a Turnstile call.
func (g *SharedGuard) Precheck(campaignID uint64, recipient string, p domain.ClaimProof) (time.Time, error) {
	bitsReq, exp, err := g.parse(p.Challenge, campaignID, p.ClientIP)
	if err != nil {
		return time.Time{}, err
	}

	if !g.o.Now().Before(exp) {
		return time.Time{}, domain.Errorf(domain.CodeChallenge, "challenge expired, fetch a new one")
	}

	if g.isUsed(p.Challenge) {
		return time.Time{}, errChallengeUsed()
	}

	if p.Nonce == "" || len(p.Nonce) > 32 || !PowOK(p.Challenge, recipient, p.Nonce, bitsReq) {
		return time.Time{}, domain.Errorf(domain.CodeChallenge, "proof of work is not valid")
	}

	return exp, nil
}

// Check runs every bot check of one shared claim: Use (which prechecks),
// Human, then Take. The returned release func gives the per-IP slot back
// when the claim then fails.
func (g *SharedGuard) Check(
	ctx context.Context, campaignID uint64, recipient string, p domain.ClaimProof,
) (func(), error) {
	if err := g.Use(campaignID, recipient, p); err != nil {
		return nil, err
	}

	if err := g.Human(ctx, p); err != nil {
		return nil, err
	}

	return g.Take(campaignID, p)
}

// Use prechecks the challenge and uses it up, before the human
// verification: one solved challenge buys at most one Turnstile check,
// whatever happens to the claim next. The challenge stays used even when
// the claim then fails (the client fetches a new one); only the per-IP
// slot that Take adds is given back.
func (g *SharedGuard) Use(campaignID uint64, recipient string, p domain.ClaimProof) error {
	exp, err := g.Precheck(campaignID, recipient, p)
	if err != nil {
		return err
	}

	g.mu.Lock()
	defer g.mu.Unlock()

	g.gc(g.o.Now())

	if _, dup := g.used[p.Challenge]; dup {
		return errChallengeUsed()
	}

	// Stored before it takes effect: a challenge the store did not record
	// could be replayed after a restart.
	if g.o.Store != nil {
		if err := g.o.Store.UseChallenge(p.Challenge, exp, nil); err != nil {
			return domain.Errorf(domain.CodeUnavailable, "bot check state unavailable: %s", domain.Redact(err.Error()))
		}
	}

	g.used[p.Challenge] = exp

	return nil
}

// Human verifies the claim's human-verification token (no-op without a
// captcha verifier): it must have been solved for this claim's challenge
// (CaptchaData). A token is single use: call it once per claim, after Use.
func (g *SharedGuard) Human(ctx context.Context, p domain.ClaimProof) error {
	if g.o.Captcha == nil {
		return nil
	}

	if p.Captcha == "" {
		return domain.Errorf(domain.CodeChallenge, "human verification is required")
	}

	ok, err := g.o.Captcha.Verify(ctx, p.Captcha, p.RemoteIP, CaptchaData(p.Challenge))
	if err != nil {
		return domain.Errorf(domain.CodeUnavailable, "human verification unavailable: %s", domain.Redact(err.Error()))
	}

	if !ok {
		return domain.Errorf(domain.CodeChallenge, "human verification failed")
	}

	return nil
}

// Take takes a per-IP slot for a claim whose challenge Use took. The
// returned release func gives the slot back when the claim then fails.
func (g *SharedGuard) Take(campaignID uint64, p domain.ClaimProof) (func(), error) {
	now := g.o.Now()

	g.mu.Lock()
	defer g.mu.Unlock()

	g.gc(now)

	exp, used := g.used[p.Challenge]
	if !used || !now.Before(exp) {
		return nil, domain.Errorf(domain.CodeChallenge, "challenge expired, fetch a new one")
	}

	// The slots this claim takes, as they are after it: the client's, and
	// its IPv6 /48's (WideFactor times the limit).
	slots := map[string]ipSlot{}

	if g.o.PerIPLimit > 0 {
		campaign := "|" + strconv.FormatUint(campaignID, 10)
		limits := map[string]int{p.ClientIP + campaign: g.o.PerIPLimit}

		if wide := domain.WideKey(p.ClientIP); wide != "" && g.o.WideFactor > 0 {
			limits[wide+campaign] = g.o.PerIPLimit * g.o.WideFactor
		}

		for key, limit := range limits {
			slot := ipSlot{start: now}
			if s := g.perIP[key]; s != nil && now.Sub(s.start) < g.o.PerIPWindow {
				slot = *s
			}

			if slot.n >= limit {
				return nil, domain.Errorf(domain.CodeRateLimited,
					"this network already claimed %d gift(s) from this campaign", slot.n)
			}

			slot.n++
			slots[key] = slot
		}
	}

	if len(slots) == 0 {
		return func() {}, nil
	}

	// Stored before it takes effect: a restart must not reset the limit.
	if g.o.Store != nil {
		stored := make(map[string]port.GuardSlot, len(slots))
		for k, s := range slots {
			stored[k] = port.GuardSlot{Start: s.start, N: s.n}
		}

		if err := g.o.Store.UseChallenge(p.Challenge, exp, stored); err != nil {
			return nil, domain.Errorf(domain.CodeUnavailable, "bot check state unavailable: %s", domain.Redact(err.Error()))
		}
	}

	keys := make([]string, 0, len(slots))
	for k, s := range slots {
		g.perIP[k] = &s
		keys = append(keys, k)
	}

	return func() { g.giveBack(keys) }, nil
}

// isUsed reports whether a challenge was already used (read only: Use
// marks it).
func (g *SharedGuard) isUsed(challenge string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()

	_, used := g.used[challenge]

	return used
}

func errChallengeUsed() error {
	return domain.Errorf(domain.CodeChallenge, "challenge already used, fetch a new one")
}

// giveBack returns the per-IP slots a claim took (it failed).
func (g *SharedGuard) giveBack(keys []string) {
	g.mu.Lock()
	defer g.mu.Unlock()

	for _, k := range keys {
		s := g.perIP[k]
		if s == nil || s.n == 0 {
			continue
		}

		s.n--
		if g.o.Store != nil {
			// Best effort: a lost release only costs this IP one claim
			// until the window ends.
			_ = g.o.Store.PutSlot(k, port.GuardSlot{Start: s.start, N: s.n}) //nolint:errcheck // best effort
		}
	}
}

func (g *SharedGuard) parse(ch string, campaignID uint64, clientIP string) (int, time.Time, error) {
	bad := domain.Errorf(domain.CodeChallenge, "invalid challenge")

	parts := strings.Split(ch, ".")
	if len(ch) > 200 || len(parts) != 5 {
		return 0, time.Time{}, bad
	}

	body := strings.Join(parts[:4], ".")
	if !hmac.Equal([]byte(parts[4]), []byte(g.mac(body, clientIP))) {
		if g.o.BindIP {
			return 0, time.Time{}, domain.Errorf(domain.CodeChallenge,
				"invalid challenge (a challenge only works from the network that fetched it)")
		}

		return 0, time.Time{}, bad
	}

	id, err1 := strconv.ParseUint(parts[0], 10, 64)
	exp, err2 := strconv.ParseInt(parts[1], 10, 64)

	b, err3 := strconv.Atoi(parts[2])
	if err1 != nil || err2 != nil || err3 != nil {
		return 0, time.Time{}, bad
	}

	if id != campaignID {
		return 0, time.Time{}, domain.Errorf(domain.CodeChallenge, "challenge was issued for another campaign")
	}

	return b, time.Unix(exp, 0), nil
}

func (g *SharedGuard) gc(now time.Time) {
	if now.Sub(g.lastGC) < time.Minute {
		return
	}

	g.lastGC = now

	var challenges, slots []string

	for k, exp := range g.used {
		if !now.Before(exp) {
			challenges = append(challenges, k)
		}
	}

	for k, s := range g.perIP {
		if now.Sub(s.start) >= g.o.PerIPWindow {
			slots = append(slots, k)
		}
	}

	if len(challenges)+len(slots) == 0 {
		return
	}
	// Delete from the store first: what it keeps is reloaded on restart.
	// On failure the next gc (a minute later) tries again.
	if g.o.Store != nil {
		if err := g.o.Store.DeleteGuard(challenges, slots); err != nil {
			return
		}
	}

	for _, k := range challenges {
		delete(g.used, k)
	}

	for _, k := range slots {
		delete(g.perIP, k)
	}
}

// CaptchaData is the Turnstile cData a shared claim's widget must be
// rendered with: the lowercase hex SHA-256 of the exact challenge string
// (64 characters). It ties the human verification to the challenge, and so
// to the campaign, the network (with BindIP) and, through the proof of
// work, the recipient: a token solved for one claim cannot be spent on
// another.
func CaptchaData(challenge string) string {
	sum := sha256.Sum256([]byte(challenge))

	return hex.EncodeToString(sum[:])
}

// PowMessage is the string hashed by the proof of work.
func PowMessage(challenge, recipient, nonce string) string {
	return "coo:pow:v1|" + challenge + "|" + recipient + "|" + nonce
}

// PowOK reports whether sha256(PowMessage) starts with at least n zero bits.
func PowOK(challenge, recipient, nonce string, n int) bool {
	h := sha256.Sum256([]byte(PowMessage(challenge, recipient, nonce)))

	return leadingZeroBits(h[:]) >= n
}

// SolvePow finds a nonce (tests and tooling; browsers do the same in JS).
func SolvePow(challenge, recipient string, n int) string {
	for i := 0; ; i++ {
		nonce := strconv.Itoa(i)
		if PowOK(challenge, recipient, nonce, n) {
			return nonce
		}
	}
}

func leadingZeroBits(b []byte) int {
	n := 0

	for _, x := range b {
		if x == 0 {
			n += 8

			continue
		}

		return n + bits.LeadingZeros8(x)
	}

	return n
}
