package domain

// Campaign is the subset of coo.CampaignJSON the keeper needs.
type Campaign struct {
	ID             uint64
	Title          string
	Creator        string
	Asset          string // "ugnot" or a grc20reg key
	Mode           string // fixed | sealed | shared
	Gatekeeper     string // shared mode: the only address allowed to submit claims
	AmountPerClaim int64  // fixed / shared
	// CardLen is the size of the campaign's message cards (chars). A claim
	// deletes one card (shared: one claim slot of this size), refunding its
	// storage deposit (~100 ugnot per char) to the keeper that submits it.
	CardLen   int64
	MaxClaims int64
	Claimed   int64
	ClaimEnd  int64
	Status    string // active | paused | expired | closed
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
