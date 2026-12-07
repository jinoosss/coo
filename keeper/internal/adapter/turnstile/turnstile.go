// Package turnstile verifies Cloudflare Turnstile tokens.
package turnstile

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/jinoosss/coo/keeper/internal/port"
)

// VerifyURL is Cloudflare's siteverify endpoint.
const VerifyURL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"

// Action is the widget action the web app renders Turnstile with.
const Action = "coo-claim"

// Verifier checks tokens with a site secret, and that they were issued on
// one of the expected hostnames for the Coo claim widget.
type Verifier struct {
	secret    string
	hostnames []string // empty: any
	url       string
	http      *http.Client
}

var _ port.CaptchaVerifier = (*Verifier)(nil)

// New returns nil for an empty secret (Turnstile disabled). hostnames
// lists the sites the widget may run on, compared case-insensitively
// (empty: any): a token solved on another site that uses the same widget
// key is refused.
func New(secret string, hostnames []string) *Verifier {
	if secret == "" {
		return nil
	}

	return &Verifier{
		secret: secret, hostnames: hostnames, url: VerifyURL, http: &http.Client{Timeout: 10 * time.Second},
	}
}

// Verify implements port.CaptchaVerifier: the token must be valid, for the
// claim action, from an expected host, and carry exactly cdata (the widget's
// cData).
func (v *Verifier) Verify(ctx context.Context, token, remoteIP, cdata string) (bool, error) {
	form := url.Values{"secret": {v.secret}, "response": {token}}
	if remoteIP != "" {
		form.Set("remoteip", remoteIP)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, v.url, strings.NewReader(form.Encode()))
	if err != nil {
		return false, err
	}

	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	resp, err := v.http.Do(req)
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()

	var r struct {
		Success  bool   `json:"success"`
		Hostname string `json:"hostname"`
		Action   string `json:"action"`
		CData    string `json:"cdata"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&r); err != nil {
		return false, fmt.Errorf("turnstile: %w", err)
	}

	if !r.Success || r.Action != Action || r.CData != cdata {
		return false, nil
	}

	if len(v.hostnames) == 0 {
		return true, nil
	}
	// Host names are case-insensitive.
	return slices.ContainsFunc(v.hostnames, func(h string) bool { return strings.EqualFold(h, r.Hostname) }), nil
}
