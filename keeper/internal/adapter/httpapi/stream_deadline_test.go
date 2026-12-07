package httpapi

import (
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jinoosss/coo/keeper/internal/service"
)

// floodEvents serves an endless backlog of large events, so a stream
// writes until its client's socket buffers are full.
type floodEvents struct{}

var floodCard = strings.Repeat("A", 4096)

func (floodEvents) Since(campaignID, after uint64, limit int) []service.Event {
	out := make([]service.Event, limit)
	for i := range out {
		out[i] = service.Event{
			Seq: after + uint64(i) + 1, CampaignID: campaignID, Type: "Claimed",
			Attrs: map[string]string{"card": floodCard},
		}
	}

	return out
}

func (floodEvents) Subscribe(uint64) (<-chan service.Event, func()) {
	return make(chan service.Event), func() {}
}

func (floodEvents) Height() int64 { return 0 }

// A client that stops reading loses its stream once a write misses the
// deadline, and its slot is free again (it would otherwise be held until
// shutdown).
func TestStream_StalledReaderReleasesItsSlot(t *testing.T) {
	srv := httptest.NewServer(NewHandler(Deps{
		Claims: &fakeClaims{}, Events: floodEvents{}, MaxStreams: 1, StreamWriteTimeout: 200 * time.Millisecond,
	}))
	defer srv.Close()

	conn, err := net.Dial("tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	if tc, ok := conn.(*net.TCPConn); ok {
		if err := tc.SetReadBuffer(4096); err != nil {
			t.Fatal(err)
		}
	}

	// Ask for the stream and never read the response.
	if _, err := conn.Write([]byte("GET /v1/campaigns/1/stream HTTP/1.1\r\nHost: keeper\r\n\r\n")); err != nil {
		t.Fatal(err)
	}

	deadline := time.Now().Add(10 * time.Second)

	for {
		resp, err := http.Get(srv.URL + "/v1/campaigns/1/stream")
		if err != nil {
			t.Fatal(err)
		}

		code := resp.StatusCode
		resp.Body.Close()

		if code == http.StatusOK {
			return // the stalled stream gave its slot back
		}

		if code != http.StatusServiceUnavailable {
			t.Fatalf("second stream: %d", code)
		}

		if time.Now().After(deadline) {
			t.Fatal("the stalled stream still holds the only slot")
		}

		time.Sleep(50 * time.Millisecond)
	}
}
