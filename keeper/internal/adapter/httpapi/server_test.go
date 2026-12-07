package httpapi

import (
	"context"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/service"
)

type fakeClaims struct {
	got   domain.ClaimRequest
	proof domain.ClaimProof
	err   error
	// assets is the allowlist Info reports (nil: every asset).
	assets []string
}

func (f *fakeClaims) Challenge(id uint64, _ string) (service.Challenge, error) {
	if f.err != nil {
		return service.Challenge{}, f.err
	}

	return service.Challenge{
		Value: "c" + strconv.FormatUint(id, 10), Bits: 18, ExpiresAt: time.Unix(1_800_000_000, 0),
	}, nil
}

func (f *fakeClaims) Info() service.Info {
	return service.Info{
		ChainID: "dev", Realm: "gno.land/r/jinoosss/coo", Keeper: "g1keeper", MinClaimFee: 5, Assets: f.assets,
		Shared: service.SharedInfo{Enabled: true, PowBits: 18},
	}
}

func (f *fakeClaims) Submit(_ context.Context, r domain.ClaimRequest, p domain.ClaimProof) (domain.ClaimResult, error) {
	f.got, f.proof = r, p
	if f.err != nil {
		return domain.ClaimResult{}, f.err
	}

	return domain.ClaimResult{TxHash: "h", Height: 9, Amount: 1000, Recipient: r.Recipient}, nil
}

func do(h http.Handler, method, path, body string, hdr map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	if method == http.MethodPost {
		r.Header.Set("Content-Type", "application/json")
	}

	r.RemoteAddr = "10.0.0.1:1234"
	for k, v := range hdr {
		r.Header.Set(k, v)
	}

	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)

	return w
}

// decodeBody unmarshals a recorded JSON response body into v.
func decodeBody(t *testing.T, w *httptest.ResponseRecorder, v any) {
	t.Helper()

	if err := json.Unmarshal(w.Body.Bytes(), v); err != nil {
		t.Fatalf("decode %q: %v", w.Body, err)
	}
}

func TestConfig(t *testing.T) {
	h := NewHandler(Deps{Claims: &fakeClaims{}, CORSOrigins: []string{"*"}})

	w := do(h, "GET", "/v1/config", "", map[string]string{"Origin": "http://localhost:5175"})
	if w.Code != 200 || w.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("%d %v", w.Code, w.Header())
	}

	var c ConfigResponse

	decodeBody(t, w, &c)

	if c.Keeper != "g1keeper" || c.MinClaimFee != "5" || c.ChainID != "dev" ||
		!c.Shared.Enabled || c.Shared.PowBits != 18 || c.Features.Events {
		t.Fatalf("%+v", c)
	}

	// Every asset: no "assets" field.
	if strings.Contains(w.Body.String(), `"assets"`) {
		t.Fatalf("assets listed without an allowlist: %s", w.Body)
	}

	h = NewHandler(Deps{Claims: &fakeClaims{assets: []string{"ugnot", "gno.land/r/demo/defi/foo20.FOO"}}})
	w = do(h, "GET", "/v1/config", "", nil)

	if !strings.Contains(w.Body.String(), `"assets":["ugnot","gno.land/r/demo/defi/foo20.FOO"]`) {
		t.Fatalf("allowlist: %s", w.Body)
	}
}

type fakeRelay struct{ st service.RelayStatus }

func (f fakeRelay) Status() service.RelayStatus { return f.st }

// GET /v1/config carries the relay state, and GET /v1/status serves it
// alone, cacheable for a few seconds, with the same CORS headers.
func TestRelayStatus(t *testing.T) {
	const (
		paused = `{"ready":false,"reason":"gas_price_high","keeperRole":true,"roleCheckedAt":"1800000000",` +
			`"gasPrice":"5.5","maxGasPrice":"5","gasCheckedAt":"1800000010"}`
		unknown = `{"ready":true,"reason":"","keeperRole":false,"roleCheckedAt":"0",` +
			`"gasPrice":"0","maxGasPrice":"0","gasCheckedAt":"0"}`
	)

	relay := fakeRelay{st: service.RelayStatus{
		Ready: false, Reason: domain.ReasonGasPriceHigh, KeeperRole: true, RoleCheckedAt: time.Unix(1_800_000_000, 0),
		GasPrice: big.NewRat(11, 2), MaxGasPrice: big.NewRat(5, 1), GasCheckedAt: time.Unix(1_800_000_010, 0),
	}}
	h := NewHandler(Deps{Claims: &fakeClaims{}, Relay: relay, CORSOrigins: []string{"https://coo.example"}})
	origin := map[string]string{"Origin": "https://coo.example"}

	w := do(h, "GET", "/v1/status", "", origin)
	if w.Code != 200 || strings.TrimSpace(w.Body.String()) != paused ||
		w.Header().Get("Cache-Control") != "public, max-age=5" ||
		w.Header().Get("Access-Control-Allow-Origin") != "https://coo.example" ||
		w.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("status: %d %v %s", w.Code, w.Header(), w.Body)
	}

	w = do(h, "GET", "/v1/config", "", origin)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"relay":`+paused+`}`) ||
		w.Header().Get("Access-Control-Allow-Origin") != "https://coo.example" {
		t.Fatalf("config: %d %s", w.Code, w.Body)
	}

	// Without a relay (nothing checked): ready, every value "0".
	w = do(NewHandler(Deps{Claims: &fakeClaims{}}), "GET", "/v1/status", "", nil)
	if strings.TrimSpace(w.Body.String()) != unknown {
		t.Fatalf("no relay: %s", w.Body)
	}
}

// A claim refused while relaying is paused answers 503 relay_paused with
// the reason in the error body.
func TestClaim_RelayPausedCarriesTheReason(t *testing.T) {
	for _, reason := range []string{
		domain.ReasonNoKeeperRole, domain.ReasonGasPriceHigh, domain.ReasonLowBalance, domain.ReasonPaused,
	} {
		h := NewHandler(Deps{Claims: &fakeClaims{err: domain.RelayPaused(reason, "not now")}})

		w := do(h, "POST", "/v1/claims", `{"campaignId":"1","pubKey":"ab","recipient":"g1x","signature":"cd"}`, nil)

		want := `{"error":{"code":"relay_paused","message":"not now","reason":"` + reason + `"}}`
		if w.Code != http.StatusServiceUnavailable || strings.TrimSpace(w.Body.String()) != want {
			t.Fatalf("%s: %d %s", reason, w.Code, w.Body)
		}
	}

	// Other errors carry no reason.
	h := NewHandler(Deps{Claims: &fakeClaims{err: domain.Errorf(domain.CodeInactive, "ended")}})

	w := do(h, "POST", "/v1/claims", `{"campaignId":"1","pubKey":"ab","recipient":"g1x","signature":"cd"}`, nil)
	if strings.Contains(w.Body.String(), "reason") {
		t.Fatalf("reason on another error: %s", w.Body)
	}
}

func TestClaim_AcceptsStringOrNumberID(t *testing.T) {
	for _, id := range []string{`"12"`, `12`} {
		f := &fakeClaims{}
		h := NewHandler(Deps{Claims: f})

		w := do(h, "POST", "/v1/claims", `{"campaignId":`+id+`,"pubKey":"ab","recipient":"g1x","signature":"cd"}`, nil)
		if w.Code != 200 || f.got.CampaignID != 12 {
			t.Fatalf("id %s: %d %s", id, w.Code, w.Body)
		}

		var res ClaimResponse

		decodeBody(t, w, &res)

		if res.Amount != "1000" || res.Height != "9" {
			t.Fatalf("%+v", res)
		}
	}
}

func TestClaim_ErrorMapping(t *testing.T) {
	cases := map[domain.Code]int{
		domain.CodeInvalid:        400,
		domain.CodeBadSignature:   401,
		domain.CodeNotFound:       404,
		domain.CodeAlreadyClaimed: 409,
		domain.CodeInactive:       409,
		domain.CodeFeeTooLow:      422,
		domain.CodeAssetNotServed: 422,
		domain.CodeInProgress:     409,
		domain.CodeHalted:         503,
		domain.CodeChain:          502,
		domain.CodeUnavailable:    503,
		domain.CodeUnauthorized:   403,
		domain.CodeChallenge:      403,
		domain.CodeRelayPaused:    503,
		domain.CodeRateLimited:    429,
	}
	for code, status := range cases {
		h := NewHandler(Deps{Claims: &fakeClaims{err: domain.Errorf(code, "x")}})
		w := do(h, "POST", "/v1/claims", `{"campaignId":"1","pubKey":"","recipient":"","signature":""}`, nil)

		var e errBody

		decodeBody(t, w, &e)

		if w.Code != status || e.Error.Code != string(code) {
			t.Errorf("%s: got %d %s", code, w.Code, w.Body)
		}
	}
}

func TestClaim_BadBodies(t *testing.T) {
	h := NewHandler(Deps{Claims: &fakeClaims{}})

	bodies := []string{`not json`, `{"campaignId":"0"}`, `{"campaignId":"-1"}`, `{"campaignId":"1","extra":1}`}
	for _, body := range bodies {
		if w := do(h, "POST", "/v1/claims", body, nil); w.Code != 400 {
			t.Errorf("%s: got %d", body, w.Code)
		}
	}
}

func TestClaim_RateLimit(t *testing.T) {
	lim := NewRateLimiter(2, time.Minute, 0)
	h := NewHandler(Deps{Claims: &fakeClaims{}, Limiter: lim})

	body := `{"campaignId":"1","pubKey":"","recipient":"","signature":""}`
	for i := 0; i < 2; i++ {
		if w := do(h, "POST", "/v1/claims", body, nil); w.Code != 200 {
			t.Fatalf("hit %d: %d", i, w.Code)
		}
	}

	if w := do(h, "POST", "/v1/claims", body, nil); w.Code != 429 || w.Header().Get("Retry-After") == "" {
		t.Fatalf("got %d", w.Code)
	}
	// The bucket refills.
	lim.now = func() time.Time { return time.Now().Add(2 * time.Minute) }

	if w := do(h, "POST", "/v1/claims", body, nil); w.Code != 200 {
		t.Fatalf("after window: %d", w.Code)
	}
}

func TestCORS_AllowListAndPreflight(t *testing.T) {
	h := NewHandler(Deps{Claims: &fakeClaims{}, CORSOrigins: []string{"https://coo.example"}})

	w := do(h, "OPTIONS", "/v1/claims", "", map[string]string{"Origin": "https://coo.example"})
	if w.Code != 204 || w.Header().Get("Access-Control-Allow-Origin") != "https://coo.example" {
		t.Fatalf("%d %v", w.Code, w.Header())
	}

	w = do(h, "GET", "/v1/config", "", map[string]string{"Origin": "https://evil.example"})
	if w.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("unlisted origin must not get CORS headers")
	}
}

// Browsers send text/plain and form bodies cross-site without a preflight.
func TestClaim_RequiresJSONContentType(t *testing.T) {
	f := &fakeClaims{}
	h := NewHandler(Deps{Claims: f})
	body := `{"campaignId":"1","pubKey":"ab","recipient":"g1x","signature":"cd"}`

	for _, ct := range []string{"text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", ""} {
		w := do(h, "POST", "/v1/claims", body, map[string]string{"Content-Type": ct})
		if w.Code != http.StatusUnsupportedMediaType || f.got.PubKey != "" {
			t.Errorf("%q: %d", ct, w.Code)
		}
	}

	w := do(h, "POST", "/v1/claims", body, map[string]string{"Content-Type": "application/json; charset=utf-8"})
	if w.Code != 200 || f.got.PubKey != "ab" {
		t.Fatalf("json: %d %s", w.Code, w.Body)
	}
}

func TestClaim_PassesClientAddresses(t *testing.T) {
	f := &fakeClaims{}
	h := NewHandler(Deps{Claims: f, IPs: ClientIPs{TrustProxy: true, Header: "CF-Connecting-IP"}})

	w := do(h, "POST", "/v1/claims", `{"campaignId":"1","pubKey":"ab","recipient":"g1x","signature":"cd"}`,
		map[string]string{"CF-Connecting-IP": "2001:db8:1:2::7"})
	if w.Code != 200 || f.proof.ClientIP != "2001:db8:1:2::/64" || f.proof.RemoteIP != "2001:db8:1:2::7" {
		t.Fatalf("%d %+v", w.Code, f.proof)
	}
}
