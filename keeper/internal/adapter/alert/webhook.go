// Package alert posts operator alerts to a chat webhook.
package alert

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"time"

	"github.com/jinoosss/coo/keeper/internal/port"
)

// Webhook posts {"text": …, "content": …} so the same URL format works for
// Slack ("text") and Discord ("content") incoming webhooks.
type Webhook struct {
	url  string
	http *http.Client
}

var _ port.Alerter = (*Webhook)(nil)

// NewWebhook returns nil for an empty url.
func NewWebhook(url string) *Webhook {
	if url == "" {
		return nil
	}

	return &Webhook{url: url, http: &http.Client{Timeout: 10 * time.Second}}
}

// Alert implements port.Alerter.
func (w *Webhook) Alert(ctx context.Context, text string) error {
	body, err := json.Marshal(map[string]string{"text": text, "content": text})
	if err != nil {
		return err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.url, bytes.NewReader(body))
	if err != nil {
		return err
	}

	req.Header.Set("Content-Type", "application/json")

	resp, err := w.http.Do(req)
	if err != nil {
		// *url.Error quotes the URL, and a webhook URL is its own secret.
		var ue *url.Error
		if errors.As(err, &ue) {
			return fmt.Errorf("webhook request failed: %w", ue.Err)
		}

		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("webhook returned %s", resp.Status)
	}

	return nil
}
