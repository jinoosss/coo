package coo

import (
	"chain"
	"chain/banker"
	"chain/runtime"
	"math"
	"strconv"
	"strings"
	"testing"
	"time"

	"gno.land/p/nym-pigeon999/rc2/coo/campaign/v0"
	"gno.land/p/nym-pigeon999/rc2/coo/linkkey/v0"
	"gno.land/r/nym-pigeon999/rc2/coo/access"
)

// Shared fixtures of the realm unit tests.
// Every test starts from fresh realm state (resetRealm), so campaign ids restart at 1
// and the claim signatures below (scripts/vectors, chain "dev") match campaign 1.

// platform is the access admin in tests: the access realm's own address,
// since the test runner loads it without a creator.
var platform = access.Address()

// Gift modes and bounds as the tests pass them.
const (
	modeFixed  = string(campaign.ModeFixed)
	modeSealed = string(campaign.ModeSealed)
	modeShared = string(campaign.ModeShared)
	maxInt64   = int64(math.MaxInt64)
)

const (
	alice  = address("g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh") // "dave" in scripts/vectors
	bob    = address("g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq")
	carol  = address("g1mny27n0npx8glqd5gphvp7fan0y0ypzs0kzy8f")
	keeper = address("g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx")

	// All-caps spellings: valid bech32 for the same accounts, refused.
	upperBob    = address("G1XHFPU0KGCQF549PUFG9R6APX5FXYZMJRKP7MGQ")
	upperKeeper = address("G1UMAE3NC8R70QGVU9S4F2P7UEXEZHPXQTMFSXNX")

	fooKey     = "gno.land/r/demo/defi/foo20.FOO"
	unknownKey = "gno.land/r/nope/token.NOPE"

	link1 = "2e18c3a488268dc655ce7efcfcdd78ef29fd4bcadfe6f5bf741228dac2e19811"
	link2 = "d1c07c74b576746cebd75432777724d532cfb6be8e67330dd411bd69e2d0f244"
	link3 = "5311fb7f99871de80e9a233f983dd060a2695f8c89376c7d3f2ce24f33387fa9"
	link9 = "2a20ee4e7fee58843307d67f90c811c0bae3c1b72b15eac21c044f59969ebf7b"

	// Signatures of campaign 1: sig<link><recipient><submitter>.
	sig1BobKeeper = "dfe0ae2b9bc0e9177e7b4e8074d32009bda385e15459e3c5e7a3960ea4e72426" +
		"2d6240a12cb83fc8b45e68e3f7a623f192fc6bec1396dae82cfee89aff6a2503"
	sig1BobSelf = "3af263bd3102559ccbf19002ba1117b3d0f1ec42d12b53579cb07d77c974adeb" +
		"774a94242f6656959eae2dff1332bcf90b68d3936340ddd4f030fe24ee8c2e04"
	sig1CarolKeeper = "241c26592bffc7f303ba65ef52c71f1def475951e7b63ab7790989628425becb" +
		"9e0b503664a2679d6cadc353a120f362b71e1542cc5516b76153a28017dc990d"
	sig1CarolSelf = "e77cf86b8a6cc4bdcadb4391a83a1c6597ad5d99d5f17b2d6b457326249fdd1b" +
		"eaad930a2a2eeb022344d03f50ee5615379d9d5986d4ce0e32956610e5968c05"
	sig1AliceKeeper = "db4276c0cfd481d33c9c81716fa90b1dee4060423f963bcb44f4b38e3c163941" +
		"4b95be18ec9c91a0f5bff4422c36ce59d5cc33d1dae94218473d10dba1469e0c"
	sig2BobSelf = "1c53f2f64eb10251fd54d4ca427a6ffc7f1187272a3cb51961528d70524bf589" +
		"b5fcf0c47525d07be5ca0857e40e125d847f41cf1d8bbea3c3a73d0af01f2403"
	sig3BobSelf = "2d85c7189161c0815376dd8aabf1fb218e38dd8fc295e49e6b6854a2fce86e31" +
		"7a9bbf7cd469a0d3d8d7508654932c1e7118a1abf2c9781433e983f058166e04"
	zeroSignature = "0000000000000000000000000000000000000000000000000000000000000000" +
		"0000000000000000000000000000000000000000000000000000000000000000"
	saltA            = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	saltB            = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	dummyCiphertext  = "0123456789abcdef"
	oneHourInSeconds = 3600
)

// Note: testing.SetRealm sets the realm of the calling frame only,
// so tests switch users themselves; helpers that call the realm switch users in their own frame.

// resetRealm replaces the realm state with a fresh one, with message cards disabled.
// The access realm keeps its state: see resetAccess.
func resetRealm() {
	initialize()

	config.cardLength = 0
	config.claimFee = 0
}

// resetAccess clears what the tests change in the access realm:
// the keeper and governance roles of the test accounts.
func resetAccess(cur realm) {
	testing.SetRealm(user(platform))

	for _, account := range []address{platform, alice, bob, carol, keeper} {
		for _, role := range []uint64{access.RoleKeeper, access.RoleGovernance} {
			if access.HasRole(role, account) {
				access.RevokeRole(cross(cur), role, account)
			}
		}
	}
}

// grantKeeper gives account the keeper role in the access realm.
func grantKeeper(cur realm, account address) {
	testing.SetRealm(user(platform))

	if !access.HasRole(access.RoleKeeper, account) {
		access.GrantRole(cross(cur), access.RoleKeeper, account)
	}
}

// grantGovernance gives carol the governance role in the access realm.
func grantGovernance(cur realm) {
	testing.SetRealm(user(platform))

	if !access.HasRole(access.RoleGovernance, carol) {
		access.GrantRole(cross(cur), access.RoleGovernance, carol)
	}
}

// revokeGovernance takes the governance role from carol.
func revokeGovernance(cur realm) {
	testing.SetRealm(user(platform))

	if access.HasRole(access.RoleGovernance, carol) {
		access.RevokeRole(cross(cur), access.RoleGovernance, carol)
	}
}

// serviceFee is the ugnot service fee for creating a campaign of maxClaims gifts at the current fees.
func serviceFee(maxClaims int64) int64 {
	fee, err := config.fees.CreationFee(maxClaims)
	must(err)

	return fee
}

// user is account as the signer of a direct MsgCall.
func user(account address) runtime.Realm {
	return testing.NewUserRealm(account)
}

// attachUgnot simulates ugnot attached to the next MsgCalls:
// the bank moves the coins to the realm before the call runs.
func attachUgnot(amount int64) {
	testing.IssueCoins(Address(), chain.Coins{{Denom: Denom, Amount: amount}})
	testing.SetOriginSend(chain.Coins{{Denom: Denom, Amount: amount}})
}

// detachCoins clears the attached coins.
func detachCoins() {
	testing.SetOriginSend(chain.Coins{})
}

func deadline() int64 {
	return time.Now().Unix() + oneHourInSeconds
}

func ugnotBalance(account address) int64 {
	return banker.NewReadonlyBanker().GetCoin(account, Denom)
}

// createFixed creates, as creator, a fixed ugnot campaign of maxClaims gifts of amountEach,
// paying the current service fee.
func createFixed(cur realm, creator address, amountEach, maxClaims int64) uint64 {
	testing.SetRealm(user(creator))
	attachUgnot(amountEach*maxClaims + serviceFee(maxClaims) + config.claimFee*maxClaims)

	pot := amountEach * maxClaims
	created := CreateCampaign(cross(cur), "Gifts", Denom, modeFixed, pot, maxClaims, deadline(), "", "", config.cardLength, config.claimFee)

	detachCoins()

	return created
}

// createSealed creates, as platform, a sealed-mode ugnot campaign of three gifts.
func createSealed(cur realm, pot int64) uint64 {
	const maxClaims = 3

	testing.SetRealm(user(platform))
	attachUgnot(pot + serviceFee(maxClaims) + config.claimFee*maxClaims)

	created := CreateCampaign(cross(cur), "Sealed", Denom, modeSealed, pot, maxClaims, deadline(), "", "pin",
		config.cardLength, config.claimFee)

	detachCoins()

	return created
}

// createShared creates, as platform, a shared ugnot campaign gatekept by keeper
// (granted the keeper role first).
func createShared(cur realm, amountEach, maxClaims int64) uint64 {
	grantKeeper(cur, keeper)
	testing.SetRealm(user(platform))
	attachUgnot(amountEach*maxClaims + serviceFee(maxClaims) + config.claimFee*maxClaims)

	pot := amountEach * maxClaims
	created := CreateCampaign(cross(cur), "Booth", Denom, modeShared, pot, maxClaims, deadline(), keeper, "",
		config.cardLength, config.claimFee)

	detachCoins()

	return created
}

// openUnregisteredTokenCampaign stores a fixed campaign whose asset is a well-formed key
// that is not in grc20reg, with pot booked as reserve.
// It bypasses CreateCampaign, which refuses such a key.
func openUnregisteredTokenCampaign(creator address, pot int64) *campaign.Campaign {
	created, err := campaign.New(campaign.Params{
		Creator:   creator,
		Title:     "Ghost",
		Asset:     unknownKey,
		Mode:      modeFixed,
		Pot:       pot,
		MaxClaims: 1,
		ClaimEnd:  deadline(),
	}, blockTime())
	must(err)
	store.Open(created)

	return created
}

// sealedEntry is a sealed-mode AddLinks entry: commitment + dummy ciphertext.
func sealedEntry(campaignID uint64, publicKey string, amount int64, salt string) string {
	return publicKey + ":" + linkkey.SealCommit(campaignID, publicKey, amount, salt) + dummyCiphertext
}

// withCard appends card to each comma-separated entry.
// testCard is text right-padded with "." to the shortest card length (campaign.MinCardLength).
func testCard(text string) string {
	return text + strings.Repeat(".", campaign.MinCardLength-len(text))
}

func withCard(entries, card string) string {
	parts := strings.Split(entries, ",")
	for index := range parts {
		parts[index] += ":" + card
	}

	return strings.Join(parts, ",")
}

// numberedKey is a distinct well-formed public key per index.
func numberedKey(index int) string {
	encoded := strconv.FormatInt(int64(index), 16)

	return strings.Repeat("0", linkkey.PublicKeyLength-len(encoded)) + encoded
}

// numberedKeys joins the numbered keys 1..count.
func numberedKeys(count int) string {
	keys := make([]string, 0, count)
	for index := 1; index <= count; index++ {
		keys = append(keys, numberedKey(index))
	}

	return strings.Join(keys, ",")
}
