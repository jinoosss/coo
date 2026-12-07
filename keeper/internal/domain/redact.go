package domain

import (
	"net/url"
	"regexp"
)

var urlRe = regexp.MustCompile(`[a-zA-Z][a-zA-Z0-9+.-]*://[^\s"'<>]+`)

// Redact cuts every URL in s down to its scheme and host: RPC endpoints,
// indexers and webhooks often carry an API key or token in their path,
// query or user info, and errors of net/http quote the whole URL.
func Redact(s string) string {
	return urlRe.ReplaceAllStringFunc(s, func(raw string) string {
		u, err := url.Parse(raw)
		if err != nil || u.Host == "" {
			return "<url>"
		}

		short := u.Scheme + "://" + u.Hostname()
		if port := u.Port(); port != "" {
			short += ":" + port
		}

		if u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
			short += "/…"
		}

		return short
	})
}
