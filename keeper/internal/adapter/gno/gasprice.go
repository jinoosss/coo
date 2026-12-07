package gno

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"regexp"
	"strconv"

	"github.com/jinoosss/coo/keeper/internal/domain"
)

var coinRe = regexp.MustCompile(`^(\d+)([a-z][a-z0-9/:._-]*)$`)

// GasPrice is the chain's auth/gasprice: Price ("1ugnot") per Gas ("1000").
type GasPrice struct {
	Gas   string `json:"gas"`
	Price string `json:"price"`
}

// Per1000 is the price in ugnot per 1000 gas.
func (p GasPrice) Per1000() (*big.Rat, error) {
	m := coinRe.FindStringSubmatch(p.Price)

	gas, ok := new(big.Int).SetString(p.Gas, 10)
	if len(m) != 3 || m[2] != "ugnot" || !ok || gas.Sign() <= 0 {
		return nil, fmt.Errorf("unexpected gas price %q per %q gas", p.Price, p.Gas)
	}

	amount, _ := new(big.Int).SetString(m[1], 10)

	return new(big.Rat).SetFrac(new(big.Int).Mul(amount, big.NewInt(1000)), gas), nil
}

// check refuses a price above limit (ugnot per 1000 gas; nil: no cap).
func (p GasPrice) check(limit *big.Rat) error {
	if limit == nil {
		return nil
	}

	per1000, err := p.Per1000()
	if err != nil {
		return err
	}

	if per1000.Cmp(limit) > 0 {
		return domain.Errorf(domain.CodeUnavailable,
			"the chain gas price (%s ugnot per 1000 gas) is above this keeper's limit (%s); claim with your own wallet",
			per1000.FloatString(3), limit.FloatString(3))
	}

	return nil
}

// GasPrice reads auth/gasprice.
func (c *RPC) GasPrice(ctx context.Context) (GasPrice, error) {
	p := url.Values{"path": {strconv.Quote("auth/gasprice")}}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base+"/abci_query?"+p.Encode(), http.NoBody)
	if err != nil {
		return GasPrice{}, err
	}

	resp, err := c.http.Do(req)
	if err != nil {
		return GasPrice{}, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return GasPrice{}, err
	}

	var r struct {
		Result struct {
			Response struct {
				ResponseBase struct {
					Data []byte `json:"Data"`
				} `json:"ResponseBase"`
			} `json:"response"`
		} `json:"result"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return GasPrice{}, fmt.Errorf("auth/gasprice: %w", err)
	}

	var gp GasPrice
	if err := json.Unmarshal(r.Result.Response.ResponseBase.Data, &gp); err != nil {
		return GasPrice{}, fmt.Errorf("auth/gasprice: %w", err)
	}

	return gp, nil
}

// gasFeeFor is gasWanted × price/gas × 1.2 (rounded up), e.g. "24000ugnot"
// for 20M gas at 1ugnot/1000gas.
func gasFeeFor(gasWanted int64, gas, price string) (string, error) {
	m := coinRe.FindStringSubmatch(price)

	g, ok := new(big.Int).SetString(gas, 10)
	if m == nil || !ok || g.Sign() <= 0 {
		return "", fmt.Errorf("unexpected gas price %q per %q gas", price, gas)
	}

	amount, _ := new(big.Int).SetString(m[1], 10)
	num := new(big.Int).Mul(big.NewInt(gasWanted), amount)
	num.Mul(num, big.NewInt(12))
	den := new(big.Int).Mul(g, big.NewInt(10))

	fee := new(big.Int).Div(new(big.Int).Add(num, new(big.Int).Sub(den, big.NewInt(1))), den)
	if fee.Sign() <= 0 {
		fee.SetInt64(1)
	}

	return fee.String() + m[2], nil
}
