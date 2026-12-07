package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/service"
)

// EventJSON is one indexed realm event.
type EventJSON struct {
	Seq        uint64            `json:"seq"`
	Height     int64             `json:"height"`
	Time       int64             `json:"time"` // unix seconds (block time)
	TxHash     string            `json:"txHash"`
	Type       string            `json:"type"`
	CampaignID string            `json:"campaignId"`
	Attrs      map[string]string `json:"attrs"`
}

// EventsResponse is GET /v1/campaigns/{id}/events?after=<seq>&limit=<n>.
type EventsResponse struct {
	Events []EventJSON `json:"events"`
	Height int64       `json:"height"` // last indexed block
}

func toJSON(e service.Event) EventJSON {
	return EventJSON{
		Seq: e.Seq, Height: e.Height, Time: e.Time.Unix(), TxHash: e.TxHash, Type: e.Type,
		CampaignID: strconv.FormatUint(e.CampaignID, 10), Attrs: e.Attrs,
	}
}

// eventsParams returns the campaign id and the after cursor; on false an
// error response has been written.
func (h *handlers) eventsParams(w http.ResponseWriter, r *http.Request) (uint64, uint64, bool) {
	if h.d.Events == nil {
		writeErr(w, domain.Errorf(domain.CodeNotFound, "events are disabled on this keeper"))

		return 0, 0, false
	}

	id, err := parseID(json.RawMessage(chi.URLParam(r, "id")))
	if err != nil {
		writeErr(w, err)

		return 0, 0, false
	}

	a := r.URL.Query().Get("after")
	if a == "" {
		a = r.Header.Get("Last-Event-ID")
	}

	var after uint64
	if a != "" {
		if after, err = strconv.ParseUint(a, 10, 64); err != nil {
			writeErr(w, domain.Errorf(domain.CodeInvalid, "after must be an event seq"))

			return 0, 0, false
		}
	}

	return id, after, true
}

func (h *handlers) events(w http.ResponseWriter, r *http.Request) {
	if !h.allowRead(w, r) {
		return
	}

	id, after, ok := h.eventsParams(w, r)
	if !ok {
		return
	}

	limit := 100
	if l, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && l > 0 && l < limit {
		limit = l
	}

	evs := h.d.Events.Since(id, after, limit)

	out := EventsResponse{Events: make([]EventJSON, 0, len(evs)), Height: h.d.Events.Height()}
	for _, e := range evs {
		out.Events = append(out.Events, toJSON(e))
	}

	writeJSON(w, 200, out)
}

// stream is a Server-Sent Events feed of one campaign's events. Each
// message has id = seq (EventSource resumes with Last-Event-ID) and a
// JSON EventJSON as data.
func (h *handlers) stream(w http.ResponseWriter, r *http.Request) {
	if !h.allowRead(w, r) {
		return
	}

	id, after, ok := h.eventsParams(w, r)
	if !ok {
		return
	}

	ip := h.d.IPs.Key(r)
	if !h.openStream(ip) {
		w.Header().Set("Retry-After", "30")
		writeErr(w, domain.Errorf(domain.CodeUnavailable, "too many live streams, try again later"))

		return
	}
	defer h.closeStream(ip)

	// Subscribe before reading the backlog so nothing falls in between.
	live, cancel := h.d.Events.Subscribe(id)
	defer cancel()

	rc := http.NewResponseController(w)
	// The server has no WriteTimeout (streams stay open), so each write
	// gets its own deadline: a client that stops reading would otherwise
	// block the handler in a write, and keep its stream slot, for good. The
	// last deadline also covers the end of the response; net/http clears
	// it once the response is finished.
	deadline := func() error { return writeDeadline(rc, time.Now().Add(h.d.StreamWriteTimeout)) }

	if deadline() != nil {
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	_, _ = fmt.Fprint(w, "retry: 3000\n\n")

	last := after

	send := func(e service.Event) error {
		if e.Seq <= last {
			return nil
		}

		last = e.Seq

		b, err := json.Marshal(toJSON(e))
		if err != nil {
			return err
		}

		if err := deadline(); err != nil {
			return err
		}

		if _, err := fmt.Fprintf(w, "id: %d\ndata: %s\n\n", e.Seq, b); err != nil {
			return err
		}

		return nil
	}
	// The backlog goes out a page at a time: one connection never holds
	// a campaign's whole history in memory.
	for {
		page := h.d.Events.Since(id, last, backlogPage)
		for _, e := range page {
			if send(e) != nil {
				return
			}
		}

		if len(page) < backlogPage {
			break
		}

		if deadline() != nil || rc.Flush() != nil {
			return
		}
	}

	if deadline() != nil || rc.Flush() != nil {
		return
	}

	hb := time.NewTicker(h.d.Heartbeat)
	defer hb.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-h.d.Done: // shutdown; EventSource reconnects to the next keeper
			return
		case e, open := <-live:
			// Closed: this client fell behind and events were dropped. It
			// reconnects with Last-Event-ID and reads them from the backlog.
			if !open || send(e) != nil || deadline() != nil || rc.Flush() != nil {
				return
			}
		case <-hb.C:
			if deadline() != nil {
				return
			}

			if _, err := fmt.Fprint(w, ": ping\n\n"); err != nil || rc.Flush() != nil {
				return
			}
		}
	}
}

// writeDeadline sets the connection's write deadline (zero clears it). A
// writer without deadlines (a test recorder) is not an error.
func writeDeadline(rc *http.ResponseController, t time.Time) error {
	if err := rc.SetWriteDeadline(t); err != nil && !errors.Is(err, http.ErrNotSupported) {
		return err
	}

	return nil
}

// backlogPage is how many stored events a stream reads at a time.
const backlogPage = 100

// openStream reserves a live stream slot, globally, for the client and for
// its IPv6 /48.
func (h *handlers) openStream(ip string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()

	if h.perIP[ip] >= h.d.MaxStreamsPerIP || h.streams.Load() >= int64(h.d.MaxStreams) {
		return false
	}

	wide := h.wideKey(ip)
	if wide != "" && h.perIP[wide] >= h.d.MaxStreamsPerIP*h.d.WideFactor {
		return false
	}

	h.perIP[ip]++
	if wide != "" {
		h.perIP[wide]++
	}

	h.streams.Add(1)

	return true
}

func (h *handlers) closeStream(ip string) {
	h.mu.Lock()
	defer h.mu.Unlock()

	for _, k := range []string{ip, h.wideKey(ip)} {
		if k == "" {
			continue
		}

		h.perIP[k]--
		if h.perIP[k] <= 0 {
			delete(h.perIP, k)
		}
	}

	h.streams.Add(-1)
}

// wideKey is the /48 counted along with ip ("" when there is none).
func (h *handlers) wideKey(ip string) string {
	if h.d.WideFactor <= 0 {
		return ""
	}

	return domain.WideKey(ip)
}
