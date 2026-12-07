package gno

import (
	"context"
	"encoding/json"
	"fmt"
	"math/big"
	"strconv"

	"github.com/gnolang/gno/gnovm/pkg/gnolang"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
)

// Reader reads Coo realm state with vm/qeval.
type Reader struct {
	rpc   *RPC
	realm string
}

var _ port.ChainReader = (*Reader)(nil)

// RealmAddress is the address of the realm at pkgPath, derived as the gno
// VM does ("" for an empty path).
func RealmAddress(pkgPath string) string {
	if pkgPath == "" {
		return ""
	}

	return gnolang.DerivePkgBech32Addr(pkgPath).String()
}

// NewReader creates a reader for the Coo realm at realm.
func NewReader(rpc *RPC, realm string) *Reader { return &Reader{rpc: rpc, realm: realm} }

// campaignJSON mirrors coo.CampaignJSON (integers are JSON strings).
type campaignJSON struct {
	ID             string `json:"id"`
	Title          string `json:"title"`
	Creator        string `json:"creator"`
	Asset          string `json:"asset"`
	Mode           string `json:"mode"`
	Gatekeeper     string `json:"gatekeeper"`
	AmountPerClaim string `json:"amountPerClaim"`
	ClaimFee       string `json:"claimFee"`
	FeeReserve     string `json:"feeReserve"`
	WindowStart    string `json:"windowStart"`
	WindowClaims   string `json:"windowClaims"`
	MaxClaims      string `json:"maxClaims"`
	Claimed        string `json:"claimed"`
	ClaimEnd       string `json:"claimEnd"`
	Status         string `json:"status"`
}

type linkJSON struct {
	PubKey    string `json:"pubKey"`
	Amount    string `json:"amount"`
	Sealed    string `json:"sealed"`
	Claimed   bool   `json:"claimed"`
	Revoked   bool   `json:"revoked"`
	Shared    bool   `json:"shared"`
	Recipient string `json:"recipient"`
	Keeper    string `json:"keeper"`
}

// configJSON mirrors coo.ConfigJSON (integers are JSON strings).
type configJSON struct {
	ChainID             string `json:"chainId"`
	ClaimFee            string `json:"claimFee"`
	SharedClaimsPerHour string `json:"sharedClaimsPerHour"`
}

// Campaign implements port.ChainReader.
func (r *Reader) Campaign(ctx context.Context, id uint64) (*domain.Campaign, error) {
	s, err := r.str(ctx, fmt.Sprintf("CampaignJSON(%d)", id))
	if err != nil || s == "" {
		return nil, err
	}

	return parseCampaign(id, s)
}

// parseCampaign decodes a non-empty coo.CampaignJSON result.
func parseCampaign(id uint64, s string) (*domain.Campaign, error) {
	var j campaignJSON
	if err := json.Unmarshal([]byte(s), &j); err != nil {
		return nil, fmt.Errorf("CampaignJSON: %w", err)
	}

	c := &domain.Campaign{
		ID: id, Title: j.Title, Creator: j.Creator, Asset: j.Asset, Mode: j.Mode, Gatekeeper: j.Gatekeeper,
		Status: j.Status,
	}

	err := parseInts("CampaignJSON", []intField{
		{&c.AmountPerClaim, "amountPerClaim", j.AmountPerClaim},
		{&c.ClaimFee, "claimFee", j.ClaimFee},
		{&c.FeeReserve, "feeReserve", j.FeeReserve},
		{&c.WindowStart, "windowStart", j.WindowStart},
		{&c.WindowClaims, "windowClaims", j.WindowClaims},
		{&c.MaxClaims, "maxClaims", j.MaxClaims},
		{&c.Claimed, "claimed", j.Claimed},
		{&c.ClaimEnd, "claimEnd", j.ClaimEnd},
	})
	if err != nil {
		return nil, err
	}

	return c, nil
}

// Config implements port.ChainReader.
func (r *Reader) Config(ctx context.Context) (*domain.RealmConfig, error) {
	s, err := r.str(ctx, "ConfigJSON()")
	if err != nil {
		return nil, err
	}

	return parseConfig(s)
}

// parseConfig decodes a coo.ConfigJSON result.
func parseConfig(s string) (*domain.RealmConfig, error) {
	var j configJSON
	if err := json.Unmarshal([]byte(s), &j); err != nil {
		return nil, fmt.Errorf("ConfigJSON: %w", err)
	}

	c := &domain.RealmConfig{ChainID: j.ChainID}

	err := parseInts("ConfigJSON", []intField{
		{&c.ClaimFee, "claimFee", j.ClaimFee},
		{&c.SharedClaimsPerHour, "sharedClaimsPerHour", j.SharedClaimsPerHour},
	})
	if err != nil {
		return nil, err
	}

	return c, nil
}

// intField is one integer of a realm JSON view, encoded as a string.
type intField struct {
	dst  *int64
	name string
	src  string
}

// parseInts decodes the integer fields of the view named view.
func parseInts(view string, fields []intField) error {
	for _, f := range fields {
		n, err := strconv.ParseInt(f.src, 10, 64)
		if err != nil {
			return fmt.Errorf("%s: %s: %w", view, f.name, err)
		}

		*f.dst = n
	}

	return nil
}

// Link implements port.ChainReader.
func (r *Reader) Link(ctx context.Context, campaignID uint64, pubKey string) (*domain.Link, error) {
	s, err := r.str(ctx, fmt.Sprintf("LinkJSON(%d, %q)", campaignID, pubKey))
	if err != nil || s == "" {
		return nil, err
	}

	var j linkJSON
	if err = json.Unmarshal([]byte(s), &j); err != nil {
		return nil, fmt.Errorf("LinkJSON: %w", err)
	}

	amount, err := strconv.ParseInt(j.Amount, 10, 64)
	if err != nil {
		return nil, fmt.Errorf("LinkJSON: %w", err)
	}

	return &domain.Link{
		PubKey: j.PubKey, Amount: amount, Sealed: j.Sealed, Claimed: j.Claimed, Revoked: j.Revoked, Shared: j.Shared,
		Recipient: j.Recipient, Keeper: j.Keeper,
	}, nil
}

// HasClaimed implements port.ChainReader.
func (r *Reader) HasClaimed(ctx context.Context, campaignID uint64, addr string) (bool, error) {
	raw, err := r.rpc.QEval(ctx, r.realm, fmt.Sprintf("HasClaimed(%d, %q)", campaignID, addr))
	if err != nil {
		return false, err
	}

	return ParseBool(raw)
}

// Balance implements port.ChainReader.
func (r *Reader) Balance(ctx context.Context, addr string) (int64, error) {
	return r.rpc.Balance(ctx, addr)
}

// IsKeeper reports whether addr holds the keeper role (coo.IsKeeper): only
// then does a claim it submits pay it the campaign's claim fee, and only
// then may it gatekeep shared campaigns.
func (r *Reader) IsKeeper(ctx context.Context, addr string) (bool, error) {
	raw, err := r.rpc.QEval(ctx, r.realm, fmt.Sprintf("IsKeeper(%q)", addr))
	if err != nil {
		return false, err
	}

	return ParseBool(raw)
}

// GasPrice reads the chain gas price (auth/gasprice) in ugnot per 1000
// gas.
func (r *Reader) GasPrice(ctx context.Context) (*big.Rat, error) {
	p, err := r.rpc.GasPrice(ctx)
	if err != nil {
		return nil, err
	}

	return p.Per1000()
}

// ChainID reads coo.ConfigJSON().chainId, used at startup to catch a
// keeper configured for the wrong chain. It reads that field only, so it
// also answers a realm whose other fields this keeper does not know.
func (r *Reader) ChainID(ctx context.Context) (string, error) {
	s, err := r.str(ctx, "ConfigJSON()")
	if err != nil {
		return "", err
	}

	var j struct {
		ChainID string `json:"chainId"`
	}
	if err := json.Unmarshal([]byte(s), &j); err != nil {
		return "", fmt.Errorf("ConfigJSON: %w", err)
	}

	return j.ChainID, nil
}

func (r *Reader) str(ctx context.Context, expr string) (string, error) {
	raw, err := r.rpc.QEval(ctx, r.realm, expr)
	if err != nil {
		return "", err
	}

	return ParseString(raw)
}
