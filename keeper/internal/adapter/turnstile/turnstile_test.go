package turnstile

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestVerify_ChecksActionAndHostname(t *testing.T) {
	var body string

	var form url.Values

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
		}

		if form, err = url.ParseQuery(string(raw)); err != nil {
			t.Error(err)
		}

		if _, err := io.WriteString(w, body); err != nil {
			t.Error(err)
		}
	}))
	defer srv.Close()

	v := New("secret", []string{"coo.example"})
	v.url = srv.URL

	const cd = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"

	for _, c := range []struct {
		resp string
		want bool
	}{
		{`{"success":true,"hostname":"coo.example","action":"coo-claim","cdata":"` + cd + `"}`, true},
		{`{"success":false,"hostname":"coo.example","action":"coo-claim","cdata":"` + cd + `"}`, false},
		{`{"success":true,"hostname":"evil.example","action":"coo-claim","cdata":"` + cd + `"}`, false},
		{`{"success":true,"hostname":"COO.Example","action":"coo-claim","cdata":"` + cd + `"}`, true},
		{`{"success":true,"hostname":"coo.example","action":"login","cdata":"` + cd + `"}`, false},
		{`{"success":true,"hostname":"coo.example","cdata":"` + cd + `"}`, false},
		// Solved for another challenge, or without cData.
		{`{"success":true,"hostname":"coo.example","action":"coo-claim","cdata":"` + cd[1:] + `0"}`, false},
		{`{"success":true,"hostname":"coo.example","action":"coo-claim"}`, false},
	} {
		body = c.resp

		ok, err := v.Verify(context.Background(), "tok", "1.2.3.4", cd)
		if err != nil || ok != c.want {
			t.Errorf("%s: %v %v", c.resp, ok, err)
		}
	}

	if form.Get("remoteip") != "1.2.3.4" || form.Get("response") != "tok" || form.Get("secret") != "secret" {
		t.Fatalf("form %v", form)
	}

	// Any hostname when none is configured.
	open := New("secret", nil)
	open.url = srv.URL
	body = `{"success":true,"hostname":"anything","action":"coo-claim","cdata":"c"}`

	if ok, err := open.Verify(context.Background(), "tok", "", "c"); err != nil || !ok {
		t.Fatalf("no hostnames: %v %v", ok, err)
	}

	if New("", nil) != nil {
		t.Fatal("empty secret must disable Turnstile")
	}

	body = "not json"

	if _, err := v.Verify(context.Background(), "tok", "", cd); err == nil {
		t.Fatal("bad response accepted")
	}
}
