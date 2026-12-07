// Package gno talks to the gno.land chain: vm/qeval reads over the tm2
// JSON-RPC (plain HTTP) and coo.Claim transactions signed with gnoclient.
// The gno module is imported only from this package.
package gno

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// jsonNull is how an absent value (no error, unknown account) is encoded.
const jsonNull = "null"

// RPC is a minimal tm2 JSON-RPC client for abci_query.
type RPC struct {
	base string
	http *http.Client
}

// NewRPC creates a client for e.g. http://127.0.0.1:26657.
func NewRPC(base string) *RPC {
	return &RPC{base: strings.TrimRight(base, "/"), http: &http.Client{Timeout: 15 * time.Second}}
}

// QEval evaluates expr in pkgPath and returns the raw typed result, e.g. `("…" string)`.
func (c *RPC) QEval(ctx context.Context, pkgPath, expr string) (string, error) {
	data, err := c.ABCIQuery(ctx, "vm/qeval", []byte(pkgPath+"."+expr))
	if err != nil {
		return "", fmt.Errorf("qeval %s.%s: %w", pkgPath, expr, err)
	}

	return string(data), nil
}

// Balance returns the ugnot balance of addr (bank/balances).
func (c *RPC) Balance(ctx context.Context, addr string) (int64, error) {
	data, err := c.ABCIQuery(ctx, "bank/balances/"+addr, nil)
	if err != nil {
		return 0, err
	}

	var coins string
	if jsonErr := json.Unmarshal(data, &coins); jsonErr != nil {
		return 0, fmt.Errorf("bank/balances: %w", jsonErr)
	}

	n, err := amountOf(coins, nativeDenom)
	if err != nil {
		return 0, fmt.Errorf("bank/balances: %w", err)
	}

	return n, nil
}

// nativeDenom is the chain's native coin.
const nativeDenom = "ugnot"

// amountOf reads the amount of denom from a coins string as the bank
// prints it ("100ugnot,5/gno.land/r/x/y:tok"): comma-separated coins, each
// a decimal amount followed by its denom. Only the coin whose denom is
// exactly denom counts: coins issued by realms ("/<realm path>:<name>")
// are other denoms, whatever their name ends in, and live in the same
// account. A malformed coin, an amount that does not fit an int64 or the
// denom listed twice is an error; no coin of denom is 0.
func amountOf(coins, denom string) (int64, error) {
	coins = strings.TrimSpace(coins)
	if coins == "" {
		return 0, nil
	}

	var (
		amount int64
		found  bool
	)

	for coin := range strings.SplitSeq(coins, ",") {
		amt, dnm, err := splitCoin(strings.TrimSpace(coin))
		if err != nil {
			return 0, err
		}

		if dnm != denom {
			continue
		}

		if found {
			return 0, fmt.Errorf("%s is listed twice", denom)
		}

		n, err := strconv.ParseInt(amt, 10, 64)
		if err != nil {
			return 0, fmt.Errorf("%s amount: %w", denom, err)
		}

		amount, found = n, true
	}

	return amount, nil
}

// splitCoin splits one coin ("100ugnot") into its decimal amount and its
// denom. A denom starts with a lowercase letter or "/" and holds only
// lowercase letters, digits and "_.:/-" (the bank's denom alphabet).
func splitCoin(coin string) (string, string, error) {
	i := 0
	for i < len(coin) && coin[i] >= '0' && coin[i] <= '9' {
		i++
	}

	amt, dnm := coin[:i], coin[i:]
	if amt == "" || !validDenom(dnm) {
		return "", "", fmt.Errorf("malformed coin %q", trunc(coin, 120))
	}

	return amt, dnm, nil
}

// validDenom reports whether d is in the bank's denom alphabet.
func validDenom(d string) bool {
	if d == "" || (d[0] != '/' && (d[0] < 'a' || d[0] > 'z')) {
		return false
	}

	for i := range len(d) {
		c := d[i]
		if (c < 'a' || c > 'z') && (c < '0' || c > '9') && !strings.ContainsRune("_.:/-", rune(c)) {
			return false
		}
	}

	return true
}

// ABCIQuery runs abci_query and returns the response data.
func (c *RPC) ABCIQuery(ctx context.Context, path string, data []byte) ([]byte, error) {
	p := url.Values{"path": {strconv.Quote(path)}}
	if len(data) > 0 {
		p.Set("data", "0x"+hex.EncodeToString(data))
	}

	var r struct {
		Response struct {
			ResponseBase struct {
				Error json.RawMessage `json:"Error"`
				Data  []byte          `json:"Data"`
				Log   string          `json:"Log"`
			} `json:"ResponseBase"`
		} `json:"response"`
	}
	if err := c.get(ctx, "abci_query", p, &r); err != nil {
		return nil, err
	}

	rb := r.Response.ResponseBase
	if len(rb.Error) > 0 && string(rb.Error) != jsonNull {
		return nil, errors.New(firstLine(rb.Log))
	}

	return rb.Data, nil
}

// get calls a tm2 JSON-RPC GET endpoint and decodes its result into out.
func (c *RPC) get(ctx context.Context, method string, params url.Values, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base+"/"+method+"?"+params.Encode(), http.NoBody)
	if err != nil {
		return err
	}

	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return err
	}

	var env struct {
		Result json.RawMessage `json:"result"`
		Error  *struct {
			Message string `json:"message"`
			Data    string `json:"data"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &env); err != nil {
		return fmt.Errorf("%s: invalid response (status %d): %w", method, resp.StatusCode, err)
	}

	if env.Error != nil {
		return fmt.Errorf("%s: %s: %s", method, env.Error.Message, env.Error.Data)
	}

	if err := json.Unmarshal(env.Result, out); err != nil {
		return fmt.Errorf("%s: %w", method, err)
	}

	return nil
}

// ParseString extracts the value of a `("…" string)` qeval result.
func ParseString(raw string) (string, error) {
	v, typ, err := split(raw)
	if err != nil {
		return "", err
	}

	if typ != "string" {
		return "", fmt.Errorf("qeval: expected string, got %s", typ)
	}

	return strconv.Unquote(v)
}

// ParseBool extracts a `(true bool)` result.
func ParseBool(raw string) (bool, error) {
	v, typ, err := split(raw)
	if err != nil {
		return false, err
	}

	if typ != "bool" {
		return false, fmt.Errorf("qeval: expected bool, got %s", typ)
	}

	return strconv.ParseBool(v)
}

// ParseInt extracts an integer result like `(42 int64)`.
func ParseInt(raw string) (int64, error) {
	v, _, err := split(raw)
	if err != nil {
		return 0, err
	}

	return strconv.ParseInt(v, 10, 64)
}

// split splits "(<value> <type>)" (first result) into value and type.
func split(raw string) (string, string, error) {
	s := strings.TrimSpace(raw)
	if !strings.HasPrefix(s, "(") {
		return "", "", fmt.Errorf("qeval: unexpected result %q", trunc(raw, 120))
	}

	if strings.HasPrefix(s, `("`) {
		esc := false

		for i := 2; i < len(s); i++ {
			switch {
			case esc:
				esc = false
			case s[i] == '\\':
				esc = true
			case s[i] == '"':
				rest := s[i+1:]

				end := strings.Index(rest, ")")
				if end < 0 {
					return "", "", fmt.Errorf("qeval: unterminated result")
				}

				return s[1 : i+1], strings.TrimSpace(rest[:end]), nil
			}
		}

		return "", "", fmt.Errorf("qeval: unterminated string")
	}

	end := strings.Index(s, ")")
	if end < 0 {
		return "", "", fmt.Errorf("qeval: unexpected result %q", trunc(raw, 120))
	}

	inner := s[1:end]

	i := strings.LastIndex(inner, " ")
	if i < 0 {
		return "", "", fmt.Errorf("qeval: unexpected result %q", trunc(raw, 120))
	}

	return inner[:i], inner[i+1:], nil
}

func firstLine(s string) string {
	if i := strings.Index(s, "\n"); i >= 0 {
		s = s[:i]
	}

	return trunc(s, 300)
}

func trunc(s string, n int) string {
	if len(s) <= n {
		return s
	}

	return s[:n] + "…"
}
