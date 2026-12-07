package httpapi

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
	"github.com/jinoosss/coo/keeper/internal/service"
)

type fakeHealth struct{ st service.BalanceStatus }

func (f fakeHealth) Status() service.BalanceStatus { return f.st }

type stepBlocks struct {
	latest int64
	events map[int64][]port.ChainEvent
}

func (s *stepBlocks) LatestHeight(context.Context) (int64, error) { return s.latest, nil }
func (s *stepBlocks) BlockMetas(_ context.Context, from, to int64) ([]port.BlockMeta, error) {
	var out []port.BlockMeta
	for h := from; h <= to; h++ {
		out = append(out, port.BlockMeta{Height: h, NumTxs: len(s.events[h])})
	}

	return out, nil
}

func (s *stepBlocks) RealmEvents(_ context.Context, h int64, _ string) ([]port.ChainEvent, error) {
	return s.events[h], nil
}

func claimedAt(h int64, id string) port.ChainEvent {
	return port.ChainEvent{
		Height: h, Time: time.Unix(1_800_000_000+h, 0), TxHash: "tx", Type: "Claimed",
		Attrs: map[string]string{"campaignId": id, "recipient": "g1bob"},
	}
}

// /healthz is liveness (200 whatever the balance); /readyz is 503 while
// the balance is low. Both report the balance.
func TestHealthzAndReadyz(t *testing.T) {
	low := service.BalanceStatus{Balance: 5, MinBalance: 10, Low: true, Known: true}
	h := NewHandler(Deps{Claims: &fakeClaims{}, Health: fakeHealth{low}})

	for path, code := range map[string]int{"/healthz": 200, "/readyz": 503} {
		w := do(h, "GET", path, "", nil)

		var r HealthResponse

		decodeBody(t, w, &r)

		if w.Code != code || r.Status != "low_balance" || r.Balance != "5" || r.MinBalance != "10" ||
			r.Keeper != "g1keeper" {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
	}

	// Unreadable for several checks in a row: not ready either.
	unknown := service.BalanceStatus{
		Balance: 50, MinBalance: 10, Known: true, Failures: 3, Unreadable: true, Err: "rpc down",
		Reason: domain.ReasonBalanceUnknown,
	}
	h = NewHandler(Deps{Claims: &fakeClaims{}, Health: fakeHealth{unknown}})

	for path, code := range map[string]int{"/healthz": 200, "/readyz": 503} {
		w := do(h, "GET", path, "", nil)

		var r HealthResponse

		decodeBody(t, w, &r)

		if w.Code != code || r.Status != "balance_unknown" || r.BalanceError != "rpc down" {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
	}

	h = NewHandler(Deps{Claims: &fakeClaims{}})
	for _, path := range []string{"/healthz", "/readyz"} {
		if w := do(h, "GET", path, "", nil); w.Code != 200 || !strings.Contains(w.Body.String(), `"ok"`) {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
	}
}

func TestChallengeAndProofPassthrough(t *testing.T) {
	f := &fakeClaims{}
	h := NewHandler(Deps{Claims: f})
	w := do(h, "GET", "/v1/challenge?campaignId=7", "", nil)

	var c ChallengeResponse

	decodeBody(t, w, &c)

	if w.Code != 200 || c.Challenge != "c7" || c.Bits != 18 || c.ExpiresAt != 1_800_000_000 {
		t.Fatalf("%d %s", w.Code, w.Body)
	}

	if w = do(h, "GET", "/v1/challenge", "", nil); w.Code != 400 {
		t.Fatalf("missing id: %d", w.Code)
	}

	body := `{"campaignId":"7","pubKey":"","recipient":"","signature":"",` +
		`"challenge":"c7","nonce":"42","captcha":"tok"}`

	w = do(h, "POST", "/v1/claims", body, nil)
	if w.Code != 200 || f.proof.Challenge != "c7" || f.proof.Nonce != "42" || f.proof.Captcha != "tok" ||
		f.proof.ClientIP != "10.0.0.1" {
		t.Fatalf("%d %+v", w.Code, f.proof)
	}
}

func TestEventsAndStream(t *testing.T) {
	src := &stepBlocks{latest: 3, events: map[int64][]port.ChainEvent{2: {claimedAt(2, "1"), claimedAt(2, "9")}}}

	ix := service.NewIndexer(src, service.IndexerOptions{Realm: "r", Backfill: 10})
	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	h := NewHandler(Deps{Claims: &fakeClaims{}, Events: ix, Heartbeat: 50 * time.Millisecond})

	w := do(h, "GET", "/v1/campaigns/1/events", "", nil)

	var r EventsResponse

	decodeBody(t, w, &r)

	if w.Code != 200 || len(r.Events) != 1 || r.Events[0].Attrs["recipient"] != "g1bob" ||
		r.Events[0].CampaignID != "1" || r.Height != 3 {
		t.Fatalf("%d %s", w.Code, w.Body)
	}

	if w := do(h, "GET", "/v1/campaigns/1/events?after=x", "", nil); w.Code != 400 {
		t.Fatalf("bad after: %d", w.Code)
	}

	srv := httptest.NewServer(h)
	defer srv.Close()

	req, err := http.NewRequest(http.MethodGet, srv.URL+"/v1/campaigns/1/stream", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}

	req.Header.Set("Last-Event-ID", "0")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if ct := resp.Header.Get("Content-Type"); ct != "text/event-stream" {
		t.Fatalf("content type %q", ct)
	}

	lines := make(chan string, 64)

	go func() {
		sc := bufio.NewScanner(resp.Body)
		for sc.Scan() {
			lines <- sc.Text()
		}

		close(lines)
	}()

	waitData := func() EventJSON {
		t.Helper()

		timeout := time.After(3 * time.Second)

		for {
			select {
			case l, ok := <-lines:
				if !ok {
					t.Fatal("stream closed")
				}

				if d, ok := strings.CutPrefix(l, "data: "); ok {
					var e EventJSON
					if err := json.Unmarshal([]byte(d), &e); err != nil {
						t.Fatal(err)
					}

					return e
				}
			case <-timeout:
				t.Fatal("no event")
			}
		}
	}
	if e := waitData(); e.Height != 2 {
		t.Fatalf("backlog: %+v", e)
	}

	src.latest = 4
	src.events[4] = []port.ChainEvent{claimedAt(4, "1")}

	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	if e := waitData(); e.Height != 4 {
		t.Fatalf("live: %+v", e)
	}
}

func TestEventsDisabled(t *testing.T) {
	h := NewHandler(Deps{Claims: &fakeClaims{}})
	if w := do(h, "GET", "/v1/campaigns/1/events", "", nil); w.Code != 404 {
		t.Fatalf("%d", w.Code)
	}
}

func TestEvents_ReadRateLimit(t *testing.T) {
	ix := service.NewIndexer(&stepBlocks{latest: 1}, service.IndexerOptions{Realm: "r"})
	h := NewHandler(Deps{Claims: &fakeClaims{}, Events: ix, ReadLimiter: NewRateLimiter(1, time.Minute, 0)})

	if w := do(h, "GET", "/v1/campaigns/1/events", "", nil); w.Code != 200 {
		t.Fatalf("first read: %d", w.Code)
	}

	if w := do(h, "GET", "/v1/campaigns/1/events", "", nil); w.Code != 429 {
		t.Fatalf("second read: %d", w.Code)
	}

	if w := do(h, "GET", "/v1/campaigns/1/stream", "", nil); w.Code != 429 {
		t.Fatalf("stream: %d", w.Code)
	}
}

// The backlog is sent in pages, all of it, before live events.
func TestStream_SendsTheWholeBacklogInPages(t *testing.T) {
	evs := make([]port.ChainEvent, 0, 2*backlogPage+5)
	for i := 0; i < cap(evs); i++ {
		evs = append(evs, claimedAt(2, "1"))
	}

	src := &stepBlocks{latest: 3, events: map[int64][]port.ChainEvent{2: evs}}

	ix := service.NewIndexer(src, service.IndexerOptions{Realm: "r", Backfill: 10, PerCampaign: 1000})
	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	srv := httptest.NewServer(NewHandler(Deps{Claims: &fakeClaims{}, Events: ix}))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/v1/campaigns/1/stream", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	seen := 0

	sc := bufio.NewScanner(resp.Body)
	for seen < len(evs) && sc.Scan() {
		if strings.HasPrefix(sc.Text(), "data: ") {
			seen++
		}
	}

	if seen != len(evs) {
		t.Fatalf("got %d of %d backlog events", seen, len(evs))
	}
}

// Shutdown ends live streams instead of waiting for its deadline.
func TestStream_EndsOnShutdown(t *testing.T) {
	src := &stepBlocks{latest: 3, events: map[int64][]port.ChainEvent{}}

	ix := service.NewIndexer(src, service.IndexerOptions{Realm: "r", Backfill: 10})
	if err := ix.Step(context.Background()); err != nil {
		t.Fatal(err)
	}

	done := make(chan struct{})
	srv := httptest.NewUnstartedServer(NewHandler(Deps{Claims: &fakeClaims{}, Events: ix, Done: done}))
	srv.Config.RegisterOnShutdown(func() { close(done) })
	srv.Start()

	defer srv.Close()

	resp, err := http.Get(srv.URL + "/v1/campaigns/1/stream") //nolint:noctx // ends with the server
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if !bufio.NewScanner(resp.Body).Scan() { // "retry:": the stream is open
		t.Fatal("stream did not start")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	start := time.Now()
	if err := srv.Config.Shutdown(ctx); err != nil || time.Since(start) > time.Second {
		t.Fatalf("shutdown: %v after %v", err, time.Since(start))
	}
}
