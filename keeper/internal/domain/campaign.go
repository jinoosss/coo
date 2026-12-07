package domain

import "time"

// Campaign is the subset of coo.CampaignJSON the keeper needs.
type Campaign struct {
	ID             uint64
	Title          string
	Creator        string
	Asset          string // "ugnot" or a grc20reg key
	Mode           string // fixed | sealed | shared
	Gatekeeper     string // shared mode: the only address allowed to submit claims
	AmountPerClaim int64  // fixed / shared
	// ClaimFee is the ugnot a claim pays the account that submits it, when
	// that account holds the keeper role (fixed when the campaign was
	// created). FeeReserve is what the creator deposited for it and is not
	// paid out yet.
	ClaimFee   int64
	FeeReserve int64
	// WindowStart and WindowClaims count the claims of a shared campaign in
	// its current claim window (ClaimWindowSeconds from WindowStart).
	WindowStart  int64
	WindowClaims int64
	MaxClaims    int64
	Claimed      int64
	ClaimEnd     int64
	Status       string // active | paused | expired | closed
}

// ClaimWindowSeconds is the window the realm counts shared claims in (one
// hour, campaign.ClaimWindowSeconds).
const ClaimWindowSeconds = 3600

// WindowClaimsAt is the number of shared claims counted in the window that
// holds now (unix seconds), 0 once it is over: a new window starts at the
// next claim. It mirrors the realm's count.
func (c *Campaign) WindowClaimsAt(now int64) int64 {
	if c.WindowClaims == 0 || now >= c.WindowStart+ClaimWindowSeconds || now < c.WindowStart {
		return 0
	}

	return c.WindowClaims
}

// CheckClaimWindow fails with rate_limited when a shared campaign already
// took limit claims in its current window (RealmConfig.SharedClaimsPerHour),
// as the realm would. Other modes, and a limit <= 0, have no limit.
func (c *Campaign) CheckClaimWindow(now, limit int64) error {
	if !c.Shared() || limit <= 0 || c.WindowClaimsAt(now) < limit {
		return nil
	}

	return Errorf(CodeRateLimited, "this shared link took its %d claims of the hour; try again after %d",
		limit, c.WindowStart+ClaimWindowSeconds)
}

// CheckClaimEnd fails with inactive when a campaign whose claims end at
// claimEnd (unix seconds; the realm refuses claims from then on) ends
// within margin of now: a claim sent that late could pass simulation and
// still reach a block after the end, paying its fee for nothing. A
// claimEnd <= 0 has no end.
func CheckClaimEnd(claimEnd int64, now time.Time, margin time.Duration) error {
	if claimEnd <= 0 {
		return nil
	}

	left := time.Unix(claimEnd, 0).Sub(now)
	if left > margin {
		return nil
	}

	if left <= 0 {
		return Errorf(CodeInactive, "the claim period of this campaign has ended")
	}

	return Errorf(CodeInactive, "the claim period of this campaign ends in %d seconds, too soon for this keeper "+
		"to relay the claim; claim with your own wallet instead", int64(left.Seconds())+1)
}

// RealmConfig is the subset of coo.ConfigJSON the keeper needs.
type RealmConfig struct {
	ChainID string
	// ClaimFee is the claim fee (ugnot) of campaigns created now; each
	// campaign keeps the fee it was created with (Campaign.ClaimFee).
	ClaimFee int64
	// SharedClaimsPerHour caps the claims of one shared campaign per claim
	// window.
	SharedClaimsPerHour int64
}

// Campaign modes (coo.ModeFixed, ...).
const (
	ModeFixed  = "fixed"
	ModeSealed = "sealed"
	ModeShared = "shared"
)

// AssetNative is the Asset of native (ugnot) gifts; any other is a GRC20.
const AssetNative = "ugnot"

// Shared reports whether the campaign uses one public link for many recipients.
func (c *Campaign) Shared() bool { return c.Mode == ModeShared }

// Link is coo.LinkJSON.
type Link struct {
	PubKey string
	// Amount is the gift of this link (Asset units). Sealed mode: 0 until
	// claimed; the amount is sealed (Sealed).
	Amount    int64
	Sealed    string // sealed mode: SealCommit (32 hex) + encrypted amount (16 hex)
	Claimed   bool
	Revoked   bool
	Shared    bool
	Recipient string
	Keeper    string
}

// StatusActive is the only status that accepts claims.
const StatusActive = "active"

// ClaimResult is returned after a successful claim transaction.
type ClaimResult struct {
	TxHash    string
	Height    int64
	Asset     string
	Amount    int64 // gift sent to the recipient (Asset units)
	Recipient string
}

// ClaimProof carries the bot checks of a shared-mode claim.
type ClaimProof struct {
	Challenge string // issued by GET /v1/challenge
	Nonce     string // proof-of-work solution
	Captcha   string // optional Turnstile token
	// ClientIP keys the per-network limits (an IPv6 address is cut to its
	// /64); RemoteIP is the client's address as seen, sent to Turnstile.
	ClientIP string
	RemoteIP string
}
