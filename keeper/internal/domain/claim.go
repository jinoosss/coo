// Package domain holds the Coo claim rules shared with the realm
// (gno.land/r/nym-pigeon999/rc2/coo): the signed claim message and input validation.
package domain

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"strings"

	"github.com/gnolang/gno/tm2/pkg/crypto"
)

// ClaimMessageVersion prefixes every signed claim message.
const ClaimMessageVersion = "coo:claim:v1"

// ClaimMessage is the exact byte string a link key signs. It must stay
// identical to coo.ClaimMessage in the realm.
func ClaimMessage(chainID, realm string, campaignID uint64, recipient, keeper string) string {
	return ClaimMessageVersion + "|" + chainID + "|" + realm + "|" +
		strconv.FormatUint(campaignID, 10) + "|" + recipient + "|" + keeper
}

// ClaimRequest is a claim submitted to the keeper. The keeper is always
// the keeper's own address, so it is not part of the request.
type ClaimRequest struct {
	CampaignID uint64
	PubKey     string // 64 hex chars, normalized to lowercase
	Recipient  string
	Signature  string // 128 hex chars, normalized to lowercase
	// Sealed mode only: the opened sealed amount and its salt (32 hex).
	Amount int64
	Salt   string
}

// SealCommit must stay identical to coo.SealCommit in the realm:
// sha256("coo:seal:v1|<campaignId>|<pubKey>|<amount>|<salt>")[:16], hex.
func SealCommit(campaignID uint64, pubKey string, amount int64, salt string) string {
	h := sha256.Sum256([]byte("coo:seal:v1|" + strconv.FormatUint(campaignID, 10) + "|" + pubKey + "|" +
		strconv.FormatInt(amount, 10) + "|" + salt))

	return hex.EncodeToString(h[:16])
}

// OpensSeal reports whether the request's amount and salt open sealed.
func (r ClaimRequest) OpensSeal(sealed string) bool {
	return len(sealed) == 48 && r.Amount > 0 && SealCommit(r.CampaignID, r.PubKey, r.Amount, r.Salt) == sealed[:32]
}

// Normalize lowercases and validates the request fields.
func (r *ClaimRequest) Normalize() error {
	r.PubKey = strings.ToLower(strings.TrimSpace(r.PubKey))
	r.Signature = strings.ToLower(strings.TrimSpace(r.Signature))

	r.Recipient = strings.TrimSpace(r.Recipient)
	if r.CampaignID == 0 {
		return Errorf(CodeInvalid, "campaignId is required")
	}

	if !isHex(r.PubKey, ed25519.PublicKeySize) {
		return Errorf(CodeInvalid, "pubKey must be 64 hex characters")
	}

	if !isHex(r.Signature, ed25519.SignatureSize) {
		return Errorf(CodeInvalid, "signature must be 128 hex characters")
	}

	if !ValidAddress(r.Recipient) {
		return Errorf(CodeInvalid, "recipient is not a valid g1 address")
	}

	r.Salt = strings.ToLower(strings.TrimSpace(r.Salt))
	if r.Amount < 0 || (r.Salt != "" && !isHex(r.Salt, 16)) {
		return Errorf(CodeInvalid, "amount must be positive and salt 32 hex characters")
	}

	return nil
}

// Verify checks the link signature over ClaimMessage. Normalize first.
func (r ClaimRequest) Verify(chainID, realm, keeper string) bool {
	pub, err := hex.DecodeString(r.PubKey)
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return false
	}

	sig, err := hex.DecodeString(r.Signature)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return false
	}

	msg := ClaimMessage(chainID, realm, r.CampaignID, r.Recipient, keeper)

	return ed25519.Verify(ed25519.PublicKey(pub), []byte(msg), sig)
}

func isHex(s string, nBytes int) bool {
	if len(s) != nBytes*2 {
		return false
	}

	_, err := hex.DecodeString(s)

	return err == nil
}

// ValidAddress reports whether a is a gno account address: "g1" + 38
// bech32 characters with a valid checksum. The realm rejects anything else,
// and a claim it rejects still costs the keeper gas, so check it fully here.
func ValidAddress(a string) bool {
	if len(a) != 40 || !strings.HasPrefix(a, "g1") {
		return false
	}

	_, err := crypto.AddressFromBech32(a)

	return err == nil
}
