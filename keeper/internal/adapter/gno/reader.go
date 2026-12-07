package gno

import (
	"context"
	"encoding/json"
	"fmt"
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
	CardLen        string `json:"cardLen"`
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

// Campaign implements port.ChainReader.
func (r *Reader) Campaign(ctx context.Context, id uint64) (*domain.Campaign, error) {
	s, err := r.str(ctx, fmt.Sprintf("CampaignJSON(%d)", id))
	if err != nil || s == "" {
		return nil, err
	}

	var j campaignJSON
	if err = json.Unmarshal([]byte(s), &j); err != nil {
		return nil, fmt.Errorf("CampaignJSON: %w", err)
	}

	c := &domain.Campaign{
		ID: id, Title: j.Title, Creator: j.Creator, Asset: j.Asset, Mode: j.Mode, Gatekeeper: j.Gatekeeper,
		Status: j.Status,
	}
	for _, f := range []struct {
		dst *int64
		src string
	}{
		{&c.AmountPerClaim, j.AmountPerClaim},
		{&c.CardLen, j.CardLen},
		{&c.MaxClaims, j.MaxClaims},
		{&c.Claimed, j.Claimed},
		{&c.ClaimEnd, j.ClaimEnd},
	} {
		if *f.dst, err = strconv.ParseInt(f.src, 10, 64); err != nil {
			return nil, fmt.Errorf("CampaignJSON: %w", err)
		}
	}

	return c, nil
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

// ChainID reads coo.ConfigJSON().chainId, used at startup to catch a
// keeper configured for the wrong chain.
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
