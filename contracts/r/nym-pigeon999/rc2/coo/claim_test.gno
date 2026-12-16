package coo

import (
	"strconv"
	"strings"
	"testing"

	"gno.land/p/nym-pigeon999/rc2/coo/campaign/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/r/demo/defi/foo20"
)

func TestClaim_Fixed(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))
	SetCardLength(cross(cur), campaign.MinCardLength)

	created := createFixed(cur, platform, 1000, 3)
	AddLinks(cross(cur), created, withCard(link1+","+link2+","+link3, testCard("card")))

	// A keeper submits for bob.
	bobBefore, keeperBefore := ugnotBalance(bob), ugnotBalance(keeper)

	testing.SetRealm(user(keeper))
	uassert.Equal(t, int64(1000), Claim(cross(cur), created, link1, bob, keeper, sig1BobKeeper, 0, ""))
	uassert.Equal(t, bobBefore+1000, ugnotBalance(bob))
	uassert.Equal(t, keeperBefore, ugnotBalance(keeper))
	uassert.Equal(t, "", LinkCard(created, link1), "the claim deletes the card")
	uassert.Equal(t, testCard("card"), LinkCard(created, link2))
	uassert.Equal(t, `{"pubKey":"`+link1+`","amount":"1000","sealed":"","claimed":true,"revoked":false,"shared":false,`+
		`"recipient":"`+bob.String()+`","keeper":"`+keeper.String()+`","claimedAt":"`+strconv.FormatInt(blockTime(), 10)+`"}`,
		LinkJSON(created, link1))

	// Single use, even with another valid signature.
	uassert.AbortsContains(t, cur, "coo: already_claimed: link was already claimed", func() {
		Claim(cross(cur), created, link1, bob, keeper, sig1BobKeeper, 0, "")
	})

	// bob claims himself; uppercase keys and signatures are accepted.
	testing.SetRealm(user(bob))
	uassert.Equal(t, int64(1000),
		Claim(cross(cur), created, strings.ToUpper(link2), bob, bob, strings.ToUpper(sig2BobSelf), 0, ""))

	claimed := store.Campaigns().Get(created)
	uassert.Equal(t, int64(2), claimed.ClaimedCount)
	uassert.Equal(t, int64(2000), claimed.ClaimedAmount)
	uassert.Equal(t, int64(1000), claimed.GiftReserve)
	uassert.Equal(t, int64(1000), store.Reserves().Of(Denom))

	// A claimed link cannot be revoked.
	testing.SetRealm(user(platform))
	uassert.AbortsContains(t, cur, "coo: already_claimed: link was already claimed", func() {
		RevokeLink(cross(cur), created, link1)
	})
	uassert.Equal(t, int64(1000), Close(cross(cur), created))
}

func TestClaim_Rejections(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	created := createFixed(cur, platform, 10, 3)
	AddLinks(cross(cur), created, link1+","+link2)

	claim := func(campaignID uint64, publicKey string, recipient, submitter address, signature string) func() {
		return func() { Claim(cross(cur), campaignID, publicKey, recipient, submitter, signature, 0, "") }
	}

	testing.SetRealm(user(keeper))
	uassert.AbortsContains(t, cur, "coo: not_found: campaign 99", claim(99, link1, bob, keeper, sig1BobKeeper))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: public key must be 64 hex chars",
		claim(created, "ab", bob, keeper, sig1BobKeeper))
	uassert.AbortsContains(t, cur, "coo: not_found: link is not registered for this campaign",
		claim(created, link9, bob, keeper, sig1BobKeeper))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: invalid recipient address",
		claim(created, link1, "g1bad", keeper, sig1BobKeeper))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: invalid keeper address",
		claim(created, link1, bob, "", sig1BobKeeper))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: signature must be 128 hex chars",
		claim(created, link1, bob, keeper, "abcd"))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: signature must be 128 hex chars",
		claim(created, link1, bob, keeper, sig1BobKeeper+"00"))
	uassert.AbortsContains(t, cur, "coo: bad_signature: signature does not match the link key",
		claim(created, link1, bob, keeper, zeroSignature))

	// The signature binds the recipient, the keeper and the link.
	uassert.AbortsContains(t, cur, "coo: bad_signature", claim(created, link1, carol, keeper, sig1BobKeeper))
	uassert.AbortsContains(t, cur, "coo: bad_signature", claim(created, link2, bob, keeper, sig1BobKeeper))

	// Only the signed keeper may submit: a copy of its transaction sent by anyone else
	// (front-running for the storage refund) is refused, even with a valid signature.
	uassert.AbortsContains(t, cur, "coo: unauthorized: the signed keeper "+carol.String()+" must submit the claim",
		claim(created, link1, bob, carol, sig1BobKeeper))
	testing.SetRealm(user(carol))
	uassert.AbortsContains(t, cur, "coo: unauthorized: the signed keeper "+keeper.String()+" must submit the claim",
		claim(created, link1, bob, keeper, sig1BobKeeper))
	uassert.AbortsContains(t, cur, "coo: bad_signature", claim(created, link1, bob, carol, sig1BobKeeper))

	// Gifts never go to the realm itself, where they would be stuck.
	uassert.AbortsContains(t, cur, "coo: invalid_argument: the coo realm cannot receive gifts",
		claim(created, link1, Address(), carol, sig1BobKeeper))
	testing.SetRealm(user(keeper))

	config.halted = true

	uassert.AbortsContains(t, cur, "coo: halted: coo is halted by the admin",
		claim(created, link1, bob, keeper, sig1BobKeeper))

	config.halted = false

	testing.SetRealm(user(platform))
	SetPaused(cross(cur), created, true)

	testing.SetRealm(user(keeper))
	uassert.AbortsContains(t, cur, "coo: inactive: campaign is paused", claim(created, link1, bob, keeper, sig1BobKeeper))

	testing.SetRealm(user(platform))
	SetPaused(cross(cur), created, false)
	RevokeLink(cross(cur), created, link2)

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: inactive: link was revoked by the creator",
		claim(created, link2, bob, bob, sig2BobSelf))

	testing.SkipHeights(oneHourInSeconds/5 + 1)
	uassert.AbortsContains(t, cur, "coo: inactive: campaign is expired", claim(created, link1, bob, bob, sig1BobSelf))

	testing.SetRealm(user(platform))
	Close(cross(cur), created)

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: inactive: campaign is closed", claim(created, link1, bob, bob, sig1BobSelf))
	uassert.Equal(t, uint64(1), created)
}

func TestClaim_SealedAmounts(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	// The creator sealed 2+2+2 for a pot of 3: the realm cannot see sealed amounts,
	// so the second claim gets what is left and the third nothing.
	created := createSealed(cur, 3)
	AddLinks(cross(cur), created, sealedEntry(created, link1, 2, saltA)+","+
		sealedEntry(created, link2, 2, saltA)+","+sealedEntry(created, link3, 2, saltB))

	testing.SetRealm(user(bob))

	revealMessage := "coo: invalid_argument: sealed mode claims reveal the amount and a 32 hex char salt"
	uassert.AbortsContains(t, cur, revealMessage, func() {
		Claim(cross(cur), created, link1, bob, bob, sig1BobSelf, 2, "")
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: sealed mode claims reveal the amount", func() {
		Claim(cross(cur), created, link1, bob, bob, sig1BobSelf, 0, saltA)
	})
	uassert.AbortsContains(t, cur, "coo: bad_signature: amount does not open the sealed link", func() {
		Claim(cross(cur), created, link1, bob, bob, sig1BobSelf, 3, saltA)
	})
	uassert.AbortsContains(t, cur, "coo: bad_signature: amount does not open the sealed link", func() {
		Claim(cross(cur), created, link1, bob, bob, sig1BobSelf, 2, saltB)
	})

	bobBefore := ugnotBalance(bob)
	uassert.Equal(t, int64(2), Claim(cross(cur), created, link1, bob, bob, sig1BobSelf, 2, saltA))
	uassert.Equal(t, int64(1), Claim(cross(cur), created, link2, bob, bob, sig2BobSelf, 2, saltA))
	uassert.Equal(t, bobBefore+3, ugnotBalance(bob))
	uassert.True(t, strings.Contains(LinkJSON(created, link2), `"amount":"1"`))
	uassert.AbortsContains(t, cur, "coo: inactive: the pot is empty", func() {
		Claim(cross(cur), created, link3, bob, bob, sig3BobSelf, 2, saltB)
	})
	uassert.Equal(t, int64(0), store.Reserves().Of(Denom))
}

func TestClaim_SharedGatekeeper(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))
	SetCardLength(cross(cur), campaign.MinCardLength)

	created := createShared(cur, 100, 3)
	AddLinks(cross(cur), created, withCard(link1, testCard("card")))

	// Only the gatekeeper submits, as the signed keeper.
	testing.SetRealm(user(carol))

	gatekeeperOnly := "coo: unauthorized: shared links are claimed through the campaign gatekeeper " + keeper.String()
	uassert.AbortsContains(t, cur, gatekeeperOnly, func() {
		Claim(cross(cur), created, link1, carol, carol, sig1CarolSelf, 0, "")
	})

	testing.SetRealm(user(keeper))
	uassert.AbortsContains(t, cur, "coo: unauthorized: shared links are claimed through the campaign gatekeeper", func() {
		Claim(cross(cur), created, link1, bob, bob, sig1BobSelf, 0, "")
	})

	bobBefore := ugnotBalance(bob)
	uassert.False(t, HasClaimed(created, bob))
	uassert.Equal(t, int64(100), Claim(cross(cur), created, link1, bob, keeper, sig1BobKeeper, 0, ""))
	uassert.Equal(t, bobBefore+100, ugnotBalance(bob))
	uassert.True(t, HasClaimed(created, bob))

	// Each recipient once.
	uassert.AbortsContains(t, cur, "coo: already_claimed: this address already claimed from the shared link", func() {
		Claim(cross(cur), created, link1, bob, keeper, sig1BobKeeper, 0, "")
	})

	// Revoking the gatekeeper's keeper role stops its claims at once.
	resetAccess(cur)
	testing.SetRealm(user(keeper))
	uassert.AbortsContains(t, cur, "coo: unauthorized: gatekeeper "+keeper.String()+" is no longer a keeper", func() {
		Claim(cross(cur), created, link1, carol, keeper, sig1CarolKeeper, 0, "")
	})

	// Granted again, it gatekeeps again.
	grantKeeper(cur, keeper)
	testing.SetRealm(user(keeper))
	uassert.Equal(t, int64(100), Claim(cross(cur), created, link1, carol, keeper, sig1CarolKeeper, 0, ""))
	uassert.Equal(t, int64(100), Claim(cross(cur), created, link1, alice, keeper, sig1AliceKeeper, 0, ""))
	uassert.AbortsContains(t, cur, "coo: already_claimed: all gifts of this shared link are taken", func() {
		Claim(cross(cur), created, link1, bob, keeper, sig1BobKeeper, 0, "")
	})

	// The shared link stays unclaimed and keeps its card.
	uassert.True(t, strings.Contains(LinkJSON(created, link1), `"claimed":false,"revoked":false,"shared":true`))
	uassert.Equal(t, testCard("card"), LinkCard(created, link1))
	uassert.Equal(t, int64(3), store.Campaigns().Get(created).ClaimedCount)
}

func TestClaim_Token(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))
	foo20.Faucet(cross(cur))
	foo20.Approve(cross(cur), Address(), 100)

	created := CreateCampaign(cross(cur), "Tokens", fooKey, modeFixed, 100, 2, deadline(), "", "", config.cardLength, config.claimFee)
	AddLinks(cross(cur), created, link1)

	bobBefore := foo20.BalanceOf(bob)

	testing.SetRealm(user(bob))
	uassert.Equal(t, int64(50), Claim(cross(cur), created, link1, bob, bob, sig1BobSelf, 0, ""))
	uassert.Equal(t, bobBefore+50, foo20.BalanceOf(bob))
	uassert.Equal(t, int64(50), store.Reserves().Of(fooKey))
}

func TestClaim_UnregisteredToken(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	ghost := openUnregisteredTokenCampaign(platform, 50)
	AddLinks(cross(cur), ghost.ID, link1)

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: inactive: the gift token is no longer registered", func() {
		Claim(cross(cur), ghost.ID, link1, bob, bob, sig1BobSelf, 0, "")
	})
}
