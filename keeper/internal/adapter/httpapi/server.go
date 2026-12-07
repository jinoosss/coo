// Package httpapi is the public keeper API used by the Coo claim page.
package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"math"
	"mime"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/service"
)

// Claims is the service surface used by the handlers.
type Claims interface {
	Info() service.Info
	Challenge(campaignID uint64, clientIP string) (service.Challenge, error)
	Submit(ctx context.Context, req domain.ClaimRequest, proof domain.ClaimProof) (domain.ClaimResult, error)
}

// Health reports the keeper balance (nil: always healthy).
type Health interface {
	Status() service.BalanceStatus
}

// Relay reports whether claims are relayed right now (nil: always).
type Relay interface {
	Status() service.RelayStatus
}

// Events serves indexed realm events (nil disables the endpoints).
type Events interface {
	Since(campaignID, after uint64, limit int) []service.Event
	Subscribe(campaignID uint64) (<-chan service.Event, func())
	Height() int64
}

// Deps of the HTTP server.
type Deps struct {
	Claims Claims
	Health Health
	Relay  Relay
	Events Events
	Log    *slog.Logger
	// Limiter throttles claims and challenges per client IP (nil disables
	// it); ReadLimiter throttles event reads and stream connects.
	Limiter     *RateLimiter
	ReadLimiter *RateLimiter
	// IPs finds the client address behind proxies.
	IPs ClientIPs
	// CORSOrigins lists allowed browser origins; "*" allows any.
	CORSOrigins []string
	// ClaimTimeout bounds one claim request (chain reads + broadcast).
	ClaimTimeout time.Duration
	// MaxStreams bounds concurrent SSE connections (default 2000).
	MaxStreams int
	// MaxStreamsPerIP bounds concurrent SSE connections per client (default 4).
	MaxStreamsPerIP int
	// WideFactor bounds an IPv6 client's /48 to WideFactor times the
	// per-client stream limit (0: no /48 tier).
	WideFactor int
	// Heartbeat is the SSE keep-alive interval (default 20s).
	Heartbeat time.Duration
	// StreamWriteTimeout bounds each write to an event stream (default
	// 30s): a client that stops reading loses its stream instead of
	// holding it, and its slot, until shutdown.
	StreamWriteTimeout time.Duration
	// Done ends every live event stream when closed (server shutdown:
	// http.Server.Shutdown waits for handlers, and a stream never ends on
	// its own). Nil: streams end only when their client leaves.
	Done <-chan struct{}
}

const maxBody = 8 << 10

// NewHandler builds the router.
func NewHandler(d Deps) http.Handler {
	if d.Log == nil {
		d.Log = slog.New(slog.DiscardHandler)
	}

	if d.ClaimTimeout <= 0 {
		d.ClaimTimeout = 90 * time.Second
	}

	if d.MaxStreams <= 0 {
		d.MaxStreams = 2000
	}

	if d.Heartbeat <= 0 {
		d.Heartbeat = 20 * time.Second
	}

	if d.MaxStreamsPerIP <= 0 {
		d.MaxStreamsPerIP = 4
	}

	if d.StreamWriteTimeout <= 0 {
		d.StreamWriteTimeout = 30 * time.Second
	}

	h := &handlers{d: d, perIP: map[string]int{}}
	r := chi.NewRouter()
	r.Use(h.recoverer, h.cors, h.logRequests)
	r.Get("/healthz", h.healthz)
	r.Get("/readyz", h.readyz)
	r.Get("/v1/config", h.config)
	r.Get("/v1/status", h.status)
	r.Get("/v1/challenge", h.challenge)
	r.Post("/v1/claims", h.claim)
	r.Get("/v1/campaigns/{id}/events", h.events)
	r.Get("/v1/campaigns/{id}/stream", h.stream)
	r.NotFound(func(w http.ResponseWriter, _ *http.Request) {
		writeErr(w, domain.Errorf(domain.CodeNotFound, "no such endpoint"))
	})
	r.MethodNotAllowed(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusMethodNotAllowed, errBody{
			Error: errDetail{Code: "method_not_allowed", Message: "method not allowed"},
		})
	})

	return r
}

type handlers struct {
	d       Deps
	streams atomic.Int64

	mu    sync.Mutex
	perIP map[string]int // live streams per client
}

// HealthResponse is GET /healthz and GET /readyz. /healthz answers 200
// while the process serves requests (liveness); /readyz answers 503 while
// the balance keeps claims from being relayed: too low (Status
// "low_balance"), or unreadable for several checks in a row
// ("balance_unknown").
type HealthResponse struct {
	Status        string `json:"status"` // ok | low_balance | balance_unknown
	Keeper        string `json:"keeper"`
	Balance       string `json:"balance,omitempty"`
	MinBalance    string `json:"minBalance"`
	CheckedAt     int64  `json:"checkedAt,omitempty"`
	BalanceError  string `json:"balanceError,omitempty"`
	IndexedHeight int64  `json:"indexedHeight,omitempty"`
}

func (h *handlers) healthz(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, h.health())
}

func (h *handlers) readyz(w http.ResponseWriter, _ *http.Request) {
	resp := h.health()

	code := http.StatusOK
	if resp.Status != statusOK {
		code = http.StatusServiceUnavailable
	}

	writeJSON(w, code, resp)
}

const statusOK = "ok"

func (h *handlers) health() HealthResponse {
	resp := HealthResponse{Status: statusOK, Keeper: h.d.Claims.Info().Keeper, MinBalance: "0"}

	if h.d.Health != nil {
		st := h.d.Health.Status()
		resp.MinBalance = strconv.FormatInt(st.MinBalance, 10)

		resp.BalanceError = st.Err
		if st.Known {
			resp.Balance = strconv.FormatInt(st.Balance, 10)
			resp.CheckedAt = st.CheckedAt.Unix()
		}

		switch {
		case st.Low:
			resp.Status = domain.ReasonLowBalance
		case st.Reason != "":
			resp.Status = st.Reason
		}
	}

	if h.d.Events != nil {
		resp.IndexedHeight = h.d.Events.Height()
	}

	return resp
}

// ConfigResponse is GET /v1/config.
type ConfigResponse struct {
	ChainID string `json:"chainId"`
	Realm   string `json:"realm"`
	Keeper  string `json:"keeper"`
	// MinClaimFee: this keeper only submits claims of campaigns whose claim
	// fee (ugnot, paid by the realm to the keeper) is at least this much.
	MinClaimFee string `json:"minClaimFee"`
	// Assets lists the assets whose claims this keeper relays; absent means
	// every asset. Recipients of other assets claim with their own wallet.
	Assets   []string       `json:"assets,omitempty"`
	Shared   SharedConfig   `json:"shared"`
	Features FeaturesConfig `json:"features"`
	// Relay says whether claims are relayed right now (also GET /v1/status).
	Relay RelayStatus `json:"relay"`
}

// RelayStatus is GET /v1/status and the relay of GET /v1/config. Times are
// unix seconds and prices ugnot per 1000 gas, as decimal strings; "0" when
// unknown (maxGasPrice: no cap).
type RelayStatus struct {
	Ready bool `json:"ready"`
	// Reason is "" when Ready, else no_keeper_role, gas_price_high,
	// low_balance, balance_unknown or paused: the reason a claim sent now
	// gets with relay_paused.
	Reason        string `json:"reason"`
	KeeperRole    bool   `json:"keeperRole"`
	RoleCheckedAt string `json:"roleCheckedAt"`
	GasPrice      string `json:"gasPrice"`
	MaxGasPrice   string `json:"maxGasPrice"`
	GasCheckedAt  string `json:"gasCheckedAt"`
}

// relayStatus reads the relay state (always ready without a Relay).
func (h *handlers) relayStatus() RelayStatus {
	st := service.RelayStatus{Ready: true}
	if h.d.Relay != nil {
		st = h.d.Relay.Status()
	}

	return RelayStatus{
		Ready: st.Ready, Reason: st.Reason, KeeperRole: st.KeeperRole, RoleCheckedAt: unixString(st.RoleCheckedAt),
		GasPrice: service.Decimal(st.GasPrice), MaxGasPrice: service.Decimal(st.MaxGasPrice),
		GasCheckedAt: unixString(st.GasCheckedAt),
	}
}

// unixString is t in unix seconds, "0" for the zero time.
func unixString(t time.Time) string {
	if t.IsZero() {
		return "0"
	}

	return strconv.FormatInt(t.Unix(), 10)
}

// status serves the relay state alone: cheap to poll, and cacheable for a
// few seconds (the checks behind it run every few seconds anyway).
func (h *handlers) status(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Cache-Control", "public, max-age=5")
	writeJSONWith(w, http.StatusOK, h.relayStatus())
}

// SharedConfig tells clients how to pass the shared-link bot checks.
// Shared campaigns must name Keeper as their gatekeeper.
type SharedConfig struct {
	Enabled        bool   `json:"enabled"`
	PowBits        int    `json:"powBits"`
	CaptchaSiteKey string `json:"captchaSiteKey,omitempty"`
}

// FeaturesConfig lists optional endpoints.
type FeaturesConfig struct {
	Events bool `json:"events"`
}

func (h *handlers) config(w http.ResponseWriter, _ *http.Request) {
	i := h.d.Claims.Info()
	writeJSON(w, 200, ConfigResponse{
		ChainID: i.ChainID, Realm: i.Realm, Keeper: i.Keeper, MinClaimFee: strconv.FormatInt(i.MinClaimFee, 10),
		Assets: i.Assets,
		Shared: SharedConfig{
			Enabled: i.Shared.Enabled, PowBits: i.Shared.PowBits, CaptchaSiteKey: i.Shared.CaptchaSiteKey,
		},
		Features: FeaturesConfig{Events: h.d.Events != nil},
		Relay:    h.relayStatus(),
	})
}

// ChallengeResponse is GET /v1/challenge?campaignId=N.
type ChallengeResponse struct {
	Challenge string `json:"challenge"`
	Bits      int    `json:"bits"`
	ExpiresAt int64  `json:"expiresAt"`
}

func (h *handlers) challenge(w http.ResponseWriter, r *http.Request) {
	if !h.allow(w, r) {
		return
	}

	id, err := parseID(json.RawMessage(r.URL.Query().Get("campaignId")))
	if err != nil {
		writeErr(w, err)

		return
	}

	c, err := h.d.Claims.Challenge(id, h.d.IPs.Key(r))
	if err != nil {
		writeErr(w, err)

		return
	}

	writeJSON(w, 200, ChallengeResponse{Challenge: c.Value, Bits: c.Bits, ExpiresAt: c.ExpiresAt.Unix()})
}

// ClaimRequest is POST /v1/claims. campaignId may be a JSON string or number.
// challenge/nonce/captcha are required for shared campaigns only.
type ClaimRequest struct {
	CampaignID json.RawMessage `json:"campaignId"`
	PubKey     string          `json:"pubKey"`
	Recipient  string          `json:"recipient"`
	Signature  string          `json:"signature"`
	// Amount (string or number) and Salt open a sealed-mode link's amount.
	Amount    json.RawMessage `json:"amount,omitempty"`
	Salt      string          `json:"salt,omitempty"`
	Challenge string          `json:"challenge,omitempty"`
	Nonce     string          `json:"nonce,omitempty"`
	Captcha   string          `json:"captcha,omitempty"`
}

// ClaimResponse is a successful POST /v1/claims.
type ClaimResponse struct {
	TxHash    string `json:"txHash"`
	Height    string `json:"height"`
	Asset     string `json:"asset"`
	Amount    string `json:"amount"`
	Recipient string `json:"recipient"`
}

func (h *handlers) allow(w http.ResponseWriter, r *http.Request) bool {
	return h.allowWith(h.d.Limiter, w, r)
}

func (h *handlers) allowRead(w http.ResponseWriter, r *http.Request) bool {
	return h.allowWith(h.d.ReadLimiter, w, r)
}

func (h *handlers) allowWith(l *RateLimiter, w http.ResponseWriter, r *http.Request) bool {
	if l.Allow(h.d.IPs.Key(r)) {
		return true
	}

	w.Header().Set("Retry-After", "60")
	writeErr(w, domain.Errorf(domain.CodeRateLimited, "too many requests, try again in a minute"))

	return false
}

// isJSON reports whether the request body is declared as JSON. Browsers
// send text/plain or form bodies cross-site without a CORS preflight, so
// only application/json is accepted.
func isJSON(r *http.Request) bool {
	mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))

	return err == nil && mt == "application/json"
}

func (h *handlers) claim(w http.ResponseWriter, r *http.Request) {
	if !h.allow(w, r) {
		return
	}

	if !isJSON(r) {
		writeJSON(w, http.StatusUnsupportedMediaType, errBody{Error: errDetail{
			Code: string(domain.CodeInvalid), Message: "send the claim as Content-Type: application/json",
		}})

		return
	}

	var in ClaimRequest

	dec := json.NewDecoder(io.LimitReader(r.Body, maxBody))
	dec.DisallowUnknownFields()

	if err := dec.Decode(&in); err != nil {
		writeErr(w, domain.Errorf(domain.CodeInvalid, "invalid JSON body: %v", err))

		return
	}

	id, err := parseID(in.CampaignID)
	if err != nil {
		writeErr(w, err)

		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), h.d.ClaimTimeout)
	defer cancel()

	proof := domain.ClaimProof{
		Challenge: in.Challenge, Nonce: in.Nonce, Captcha: in.Captcha,
		ClientIP: h.d.IPs.Key(r), RemoteIP: h.d.IPs.Addr(r),
	}

	var amount int64

	if len(in.Amount) > 0 {
		a, parseErr := parseID(in.Amount)
		if parseErr != nil || a > math.MaxInt64 {
			writeErr(w, domain.Errorf(domain.CodeInvalid, "amount must be a positive integer"))

			return
		}

		amount = int64(a)
	}

	res, err := h.d.Claims.Submit(ctx, domain.ClaimRequest{
		CampaignID: id, PubKey: in.PubKey, Recipient: in.Recipient, Signature: in.Signature, Amount: amount, Salt: in.Salt,
	}, proof)
	if err != nil {
		h.d.Log.Info("claim rejected", "campaign", id, "code", domain.CodeOf(err), "err", err)
		writeErr(w, err)

		return
	}

	h.d.Log.Info("claim submitted", "campaign", id, "recipient", res.Recipient, "tx", res.TxHash, "height", res.Height)
	writeJSON(w, 200, ClaimResponse{
		TxHash: res.TxHash, Height: strconv.FormatInt(res.Height, 10), Asset: res.Asset,
		Amount: strconv.FormatInt(res.Amount, 10), Recipient: res.Recipient,
	})
}

func parseID(raw json.RawMessage) (uint64, error) {
	s := strings.Trim(strings.TrimSpace(string(raw)), `"`)

	id, err := strconv.ParseUint(s, 10, 64)
	if err != nil || id == 0 {
		return 0, domain.Errorf(domain.CodeInvalid, "campaignId must be a positive integer")
	}

	return id, nil
}

type errBody struct {
	Error errDetail `json:"error"`
}

type errDetail struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	// Reason says why relaying is paused (relay_paused only).
	Reason string `json:"reason,omitempty"`
}

// StatusOf maps an error code to its HTTP status.
func StatusOf(c domain.Code) int {
	switch c {
	case domain.CodeInvalid:
		return http.StatusBadRequest
	case domain.CodeBadSignature:
		return http.StatusUnauthorized
	case domain.CodeNotFound:
		return http.StatusNotFound
	case domain.CodeAlreadyClaimed, domain.CodeInProgress, domain.CodeInactive:
		return http.StatusConflict
	case domain.CodeFeeTooLow, domain.CodeAssetNotServed:
		return http.StatusUnprocessableEntity
	case domain.CodeRateLimited:
		return http.StatusTooManyRequests
	case domain.CodeChain:
		return http.StatusBadGateway
	case domain.CodeUnauthorized, domain.CodeChallenge:
		return http.StatusForbidden
	case domain.CodeHalted, domain.CodeUnavailable, domain.CodeRelayPaused:
		return http.StatusServiceUnavailable
	}

	return http.StatusInternalServerError
}

func writeErr(w http.ResponseWriter, err error) {
	var de *domain.Error
	if !errors.As(err, &de) {
		de = domain.Errorf(domain.CodeInternal, "internal error")
	}

	writeJSON(w, StatusOf(de.Code), errBody{Error: errDetail{
		Code: string(de.Code), Message: de.Message, Reason: de.Reason,
	}})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSONWith(w, status, v)
}

// writeJSONWith writes v with the Cache-Control already set by the caller.
func writeJSONWith(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	// The status is already sent: a failed write means the client is gone.
	json.NewEncoder(w).Encode(v) //nolint:errcheck // nothing left to report the error to
}

func (h *handlers) cors(next http.Handler) http.Handler {
	allowAll := slices.Contains(h.d.CORSOrigins, "*")

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && (allowAll || slices.Contains(h.d.CORSOrigins, origin)) {
			if allowAll {
				w.Header().Set("Access-Control-Allow-Origin", "*")
			} else {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Add("Vary", "Origin")
			}

			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Last-Event-ID")
			w.Header().Set("Access-Control-Max-Age", "600")
		}

		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)

			return
		}

		next.ServeHTTP(w, r)
	})
}

func (h *handlers) recoverer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if v := recover(); v != nil {
				h.d.Log.Error("panic", "path", r.URL.Path, "panic", v)
				writeErr(w, errors.New("panic"))
			}
		}()

		next.ServeHTTP(w, r)
	})
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (s *statusWriter) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

// Unwrap lets http.ResponseController reach Flush (SSE).
func (s *statusWriter) Unwrap() http.ResponseWriter { return s.ResponseWriter }

func (h *handlers) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: 200}
		next.ServeHTTP(sw, r)
		h.d.Log.Debug("http", "method", r.Method, "path", r.URL.Path, "status", sw.status, "dur", time.Since(start))
	})
}
