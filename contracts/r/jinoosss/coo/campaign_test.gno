package coo

import (
	"strconv"
	"strings"
	"testing"

	"gno.land/p/jinoosss/coo/campaign/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/r/demo/defi/foo20"
)

func TestCreateCampaign_Fixed(cur realm, t *testing.T) {
	resetRealm()

	first := createFixed(cur, platform, 500, 2)
	second := createFixed(cur, platform, 1, 1)

	uassert.Equal(t, uint64(1), first)
	uassert.Equal(t, uint64(2), second)

	created := store.Campaigns().Get(first)
	uassert.Equal(t, platform, created.Creator)
	uassert.Equal(t, "Gifts", created.Title)
	uassert.Equal(t, modeFixed, created.Mode.String())
	uassert.Equal(t, int64(1000), created.Pot)
	uassert.Equal(t, int64(500), created.AmountPerClaim)
	uassert.Equal(t, int64(1000), created.GiftReserve)
	uassert.Equal(t, 0, created.CardLength)
	uassert.Equal(t, int64(1001), store.Reserves().Of(Denom))
}

func TestCreateCampaign_Rejections(cur realm, t *testing.T) {
	resetAccess(cur)
	resetRealm()

	config.openCreation = false

	testing.SetRealm(user(platform))

	// Every attempt attaches the pot of 10ugnot.
	create := func(title, asset, mode string, maxClaims, claimEnd int64, gatekeeper address, options string) func() {
		return func() {
			CreateCampaign(cross(cur), title, asset, mode, 10, maxClaims, claimEnd, gatekeeper, options, config.cardLength)
		}
	}
	end := deadline()

	attachUgnot(10)
	uassert.AbortsContains(t, cur, "coo: invalid_argument: title must be 1..80 bytes",
		create("  ", Denom, modeFixed, 1, end, "", ""))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: mode must be fixed, sealed or shared",
		create("x", Denom, "lottery", 1, end, "", ""))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: pot must be a multiple of maxClaims",
		create("x", Denom, modeFixed, 3, end, "", ""))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: maxClaims must be between 1 and 10000",
		create("x", Denom, modeFixed, 0, end, "", ""))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: claimEnd must be between",
		create("x", Denom, modeFixed, 1, blockTime(), "", ""))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: options may only contain",
		create("x", Denom, modeFixed, 1, end, "", "PIN!"))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: gatekeeper is only used in shared mode",
		create("x", Denom, modeFixed, 1, end, keeper, ""))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: shared mode needs a gatekeeper",
		create("x", Denom, modeShared, 1, end, "", ""))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: gatekeeper "+keeper.String()+" is not a registered keeper",
		create("x", Denom, modeShared, 1, end, keeper, ""))
	uassert.AbortsContains(t, cur, `coo: invalid_argument: unknown GRC20 token "`+unknownKey+`"`,
		create("x", unknownKey, modeFixed, 1, end, "", ""))

	config.halted = true

	uassert.AbortsContains(t, cur, "coo: halted", create("x", Denom, modeFixed, 1, end, "", ""))

	config.halted = false

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized: creator is not allowed; ask the admin to add "+bob.String(),
		create("x", Denom, modeFixed, 1, end, "", ""))
	detachCoins()
	uassert.Equal(t, uint64(0), store.Campaigns().Count())
}

func TestCreateCampaign_ServiceFeeGoesToTheCollector(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))
	SetOpenCreation(cross(cur), true)
	SetFees(cross(cur), 500, 7)

	treasury := config.feeCollector
	treasuryBefore := ugnotBalance(treasury)

	// Everyone pays, allowlisted or not, on top of the gifts.
	testing.SetRealm(user(carol))
	attachUgnot(200)
	uassert.AbortsContains(t, cur, "coo: payment: attach exactly 714ugnot", func() {
		CreateCampaign(cross(cur), "Fee", Denom, modeFixed, 200, 2, deadline(), "", "", config.cardLength)
	})
	detachCoins()

	created := createFixed(cur, carol, 100, 2)

	uassert.Equal(t, treasuryBefore+514, ugnotBalance(treasury))
	uassert.Equal(t, int64(200), store.Reserves().Of(Denom))

	// TopUp pays the link fee only.
	attachUgnot(100 + 7)
	TopUp(cross(cur), created, 1, 100)
	detachCoins()
	uassert.Equal(t, treasuryBefore+521, ugnotBalance(treasury))

	// Another collector.
	testing.SetRealm(user(platform))
	SetFeeCollector(cross(cur), bob)

	bobBefore := ugnotBalance(bob)

	createFixed(cur, carol, 1, 1)
	uassert.Equal(t, bobBefore+507, ugnotBalance(bob))
}

func TestCreateCampaign_SealedAndShared(cur realm, t *testing.T) {
	resetRealm()

	sealed := createSealed(cur, 100)
	uassert.Equal(t, int64(0), store.Campaigns().Get(sealed).AmountPerClaim)
	uassert.Equal(t, "pin", store.Campaigns().Get(sealed).Options)

	shared := createShared(cur, 4, 4)
	uassert.Equal(t, keeper, store.Campaigns().Get(shared).Gatekeeper)
	uassert.Equal(t, int64(4), store.Campaigns().Get(shared).AmountPerClaim)
}

func TestTopUp(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	created := createFixed(cur, platform, 10, 2)
	topUp := func(addedClaims, addedPot int64) func() {
		return func() { TopUp(cross(cur), created, addedClaims, addedPot) }
	}

	attachUgnot(31)
	uassert.AbortsContains(t, cur, "coo: invalid_argument: addPot must be addClaims * amountPerClaim (10)", topUp(3, 31))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: add some claims or pot", topUp(0, 0))
	uassert.AbortsContains(t, cur, "coo: payment: attach exactly 30ugnot", topUp(3, 30))

	config.halted = true

	uassert.AbortsContains(t, cur, "coo: halted", topUp(3, 30))

	config.halted = false

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized: only the campaign creator can top up", topUp(3, 30))

	testing.SetRealm(user(platform))
	uassert.AbortsContains(t, cur, "coo: not_found: campaign 9", func() { TopUp(cross(cur), 9, 1, 10) })

	attachUgnot(30)
	uassert.Equal(t, int64(5), TopUp(cross(cur), created, 3, 30))
	detachCoins()

	toppedUp := store.Campaigns().Get(created)
	uassert.Equal(t, int64(50), toppedUp.Pot)
	uassert.Equal(t, int64(50), toppedUp.GiftReserve)
	uassert.Equal(t, int64(50), store.Reserves().Of(Denom))

	Close(cross(cur), created)
	uassert.AbortsContains(t, cur, "coo: inactive: campaign is closed", topUp(1, 10))
}

func TestTopUp_SealedPotAndTokens(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	// Sealed mode takes extra pot without gifts, for links added later.
	sealed := createSealed(cur, 3)

	attachUgnot(7)
	uassert.Equal(t, int64(3), TopUp(cross(cur), sealed, 0, 7))
	detachCoins()
	uassert.Equal(t, int64(10), store.Campaigns().Get(sealed).Pot)

	// Token top-ups are pulled with an allowance.
	foo20.Faucet(cross(cur))
	foo20.Approve(cross(cur), Address(), 20)

	tokens := CreateCampaign(cross(cur), "Tokens", fooKey, modeFixed, 10, 1, deadline(), "", "", config.cardLength)
	uassert.AbortsContains(t, cur, "allowance", func() { TopUp(cross(cur), tokens, 2, 20) })
	uassert.Equal(t, int64(2), TopUp(cross(cur), tokens, 1, 10))
	uassert.Equal(t, int64(20), store.Reserves().Of(fooKey))
}

func TestExtend(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	created := createFixed(cur, platform, 5, 2)
	end := store.Campaigns().Get(created).ClaimEnd

	attachUgnot(1)
	uassert.AbortsContains(t, cur, "coo: payment: this call takes no coins", func() {
		Extend(cross(cur), created, end+600)
	})
	detachCoins()
	uassert.AbortsContains(t, cur, "coo: invalid_argument: newClaimEnd must be later than the current one", func() {
		Extend(cross(cur), created, end)
	})

	// Extending keeps working while halted, for the creator only.
	config.halted = true

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized: only the campaign creator can extend", func() {
		Extend(cross(cur), created, end+600)
	})

	testing.SetRealm(user(platform))
	Extend(cross(cur), created, end+600)
	uassert.Equal(t, end+600, store.Campaigns().Get(created).ClaimEnd)

	config.halted = false

	// Extending revives an expired campaign that is not closed.
	testing.SkipHeights((oneHourInSeconds+600)/5 + 1)
	uassert.Equal(t, "expired", store.Campaigns().Get(created).Status(blockTime()).String())

	Extend(cross(cur), created, deadline())
	uassert.Equal(t, "active", store.Campaigns().Get(created).Status(blockTime()).String())

	Close(cross(cur), created)
	uassert.AbortsContains(t, cur, "coo: inactive: campaign is closed", func() {
		Extend(cross(cur), created, deadline()+1)
	})
}

func TestCreateCampaign_CardLengthMustMatch(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	// The creator read the default card size, then governance changed it.
	expected := config.cardLength

	SetCardLength(cross(cur), 4096)

	attachUgnot(10)
	uassert.AbortsContains(t, cur,
		"coo: invalid_argument: card length changed: the realm now uses 4096 chars per card, not "+
			strconv.Itoa(expected),
		func() { CreateCampaign(cross(cur), "Gifts", Denom, modeFixed, 10, 1, deadline(), "", "", expected) })

	// Nothing was taken: the reserve is untouched and the matching size creates the campaign.
	uassert.Equal(t, int64(0), store.Reserves().Of(Denom))

	created := CreateCampaign(cross(cur), "Gifts", Denom, modeFixed, 10, 1, deadline(), "", "", 4096)

	detachCoins()
	uassert.Equal(t, 4096, store.Campaigns().Get(created).CardLength)
}

func TestAddLinks(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))
	SetCardLength(cross(cur), 8)

	created := createFixed(cur, platform, 1, 4)
	card := "QUJDREVG"

	attachUgnot(1)
	uassert.AbortsContains(t, cur, "coo: payment: this call takes no coins", func() {
		AddLinks(cross(cur), created, withCard(link1, card))
	})
	detachCoins()

	malformed := "coo: invalid_argument: links of this campaign are <pubkey>:<card> (seal: 48 hex chars, card: 8 chars)"
	uassert.AbortsContains(t, cur, malformed, func() { AddLinks(cross(cur), created, link1) })
	uassert.AbortsContains(t, cur, malformed, func() { AddLinks(cross(cur), created, "") })
	uassert.AbortsContains(t, cur, malformed, func() { AddLinks(cross(cur), created, link1+":QUJD") })
	uassert.AbortsContains(t, cur, "coo: invalid_argument: public key is not hex", func() {
		AddLinks(cross(cur), created, withCard(strings.Repeat("z", 64), card))
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: duplicate public key", func() {
		AddLinks(cross(cur), created, withCard(link1+","+link1, card))
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: active links would exceed 4", func() {
		AddLinks(cross(cur), created, withCard(numberedKeys(5), card))
	})

	uassert.Equal(t, int64(2), AddLinks(cross(cur), created, withCard(link1+","+strings.ToUpper(link2), card)))
	uassert.Equal(t, card, LinkCard(created, link2))

	// Registered keys are duplicates; cards are opaque, separators included.
	uassert.AbortsContains(t, cur, "coo: invalid_argument: duplicate public key "+link2, func() {
		AddLinks(cross(cur), created, withCard(link2, card))
	})
	uassert.Equal(t, int64(3), AddLinks(cross(cur), created, link3+":,:,:,:,:"))
	uassert.Equal(t, ",:,:,:,:", LinkCard(created, link3))

	config.halted = true

	uassert.AbortsContains(t, cur, "coo: halted", func() { AddLinks(cross(cur), created, withCard(link9, card)) })

	config.halted = false

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized: only the campaign creator can add links", func() {
		AddLinks(cross(cur), created, withCard(link9, card))
	})

	testing.SetRealm(user(platform))
	testing.SkipHeights(oneHourInSeconds/5 + 1)
	uassert.AbortsContains(t, cur, "coo: inactive: campaign is expired", func() {
		AddLinks(cross(cur), created, withCard(link9, card))
	})

	Close(cross(cur), created)
	uassert.AbortsContains(t, cur, "coo: inactive: campaign is closed", func() {
		AddLinks(cross(cur), created, withCard(link9, card))
	})
}

func TestAddLinks_MaxPerCall(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	created := createFixed(cur, platform, 1, campaign.MaxLinksPerCall+1)
	uassert.AbortsContains(t, cur, "comma-separated, 1..200 per call", func() {
		AddLinks(cross(cur), created, numberedKeys(campaign.MaxLinksPerCall+1))
	})
	uassert.Equal(t, int64(campaign.MaxLinksPerCall),
		AddLinks(cross(cur), created, numberedKeys(campaign.MaxLinksPerCall)))
	uassert.Equal(t, int64(campaign.MaxLinksPerCall+1), AddLinks(cross(cur), created, numberedKey(0)))
}

func TestAddLinks_SealedSeals(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	created := createSealed(cur, 100)
	uassert.AbortsContains(t, cur, "coo: invalid_argument: links of this campaign are <pubkey>:<seal>", func() {
		AddLinks(cross(cur), created, link1)
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: the seal must be 48 hex chars", func() {
		AddLinks(cross(cur), created, link1+":"+strings.Repeat("g", 48))
	})

	entries := sealedEntry(created, link1, 60, saltA) + "," + strings.ToUpper(sealedEntry(created, link2, 30, saltB))
	uassert.Equal(t, int64(2), AddLinks(cross(cur), created, entries))

	// Only the seal is public before the claim.
	uassert.True(t, strings.Contains(LinkJSON(created, link2), `"amount":"0","sealed":"`+
		strings.ToLower(strings.TrimPrefix(sealedEntry(created, link2, 30, saltB), link2+":"))+`"`))
}

func TestAddLinks_SharedHasOneActiveLink(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	created := createShared(cur, 1, 3)
	uassert.AbortsContains(t, cur, "coo: invalid_argument: active links would exceed 1", func() {
		AddLinks(cross(cur), created, link1+","+link2)
	})
	uassert.Equal(t, int64(1), AddLinks(cross(cur), created, link1))

	// Rotating the public link.
	RevokeLink(cross(cur), created, link1)
	uassert.Equal(t, int64(1), AddLinks(cross(cur), created, link2))
}

func TestRevokeLink(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))
	SetCardLength(cross(cur), 4)

	created := createFixed(cur, platform, 7, 2)
	AddLinks(cross(cur), created, withCard(link1+","+link2, "card"))

	attachUgnot(1)
	uassert.AbortsContains(t, cur, "coo: payment: this call takes no coins", func() {
		RevokeLink(cross(cur), created, link1)
	})
	detachCoins()
	uassert.AbortsContains(t, cur, "coo: invalid_argument: public key must be 64 hex chars", func() {
		RevokeLink(cross(cur), created, "ab")
	})
	uassert.AbortsContains(t, cur, "coo: not_found: link is not registered for this campaign", func() {
		RevokeLink(cross(cur), created, link9)
	})

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized: only the campaign creator can revoke links", func() {
		RevokeLink(cross(cur), created, link1)
	})

	// Revoking keeps working while halted.
	testing.SetRealm(user(platform))

	config.halted = true

	RevokeLink(cross(cur), created, strings.ToUpper(link1))

	config.halted = false

	uassert.Equal(t, "", LinkCard(created, link1))
	uassert.Equal(t, "card", LinkCard(created, link2))
	uassert.True(t, strings.Contains(LinkJSON(created, link1), `"revoked":true`))
	uassert.Equal(t, int64(1), store.Campaigns().Get(created).RevokedCount)
	uassert.Equal(t, int64(14), store.Campaigns().Get(created).GiftReserve)
	uassert.AbortsContains(t, cur, "coo: inactive: link is already revoked", func() {
		RevokeLink(cross(cur), created, link1)
	})

	// The revoked gift can go to another link.
	AddLinks(cross(cur), created, withCard(link3, "card"))

	Close(cross(cur), created)
	uassert.AbortsContains(t, cur, "coo: inactive: campaign is closed", func() { RevokeLink(cross(cur), created, link2) })
}

func TestSetPaused(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	created := createFixed(cur, platform, 1, 1)

	attachUgnot(1)
	uassert.AbortsContains(t, cur, "coo: payment: this call takes no coins", func() {
		SetPaused(cross(cur), created, true)
	})
	detachCoins()

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized: only the campaign creator can pause", func() {
		SetPaused(cross(cur), created, true)
	})

	testing.SetRealm(user(platform))
	SetPaused(cross(cur), created, true)
	uassert.True(t, store.Campaigns().Get(created).Paused)
	SetPaused(cross(cur), created, true) // unchanged: no event
	uassert.Equal(t, "paused", store.Campaigns().Get(created).Status(blockTime()).String())

	SetPaused(cross(cur), created, false)
	uassert.False(t, store.Campaigns().Get(created).Paused)

	Close(cross(cur), created)
	uassert.AbortsContains(t, cur, "coo: inactive: campaign is closed", func() { SetPaused(cross(cur), created, true) })
}

func TestSetGatekeeper(cur realm, t *testing.T) {
	resetAccess(cur)
	resetRealm()

	created := createShared(cur, 100, 3)
	fixed := createFixed(cur, platform, 1, 1)

	testing.SetRealm(user(platform))
	attachUgnot(1)
	uassert.AbortsContains(t, cur, "coo: payment: this call takes no coins", func() {
		SetGatekeeper(cross(cur), created, carol)
	})
	detachCoins()

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized: only the campaign creator can change the gatekeeper", func() {
		SetGatekeeper(cross(cur), created, carol)
	})

	testing.SetRealm(user(platform))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: gatekeeper "+carol.String()+" is not a registered keeper",
		func() { SetGatekeeper(cross(cur), created, carol) })
	uassert.AbortsContains(t, cur, "coo: invalid_argument: only shared campaigns have a gatekeeper", func() {
		SetGatekeeper(cross(cur), fixed, carol)
	})
	uassert.AbortsContains(t, cur, "coo: not_found: campaign 9", func() { SetGatekeeper(cross(cur), 9, carol) })

	grantKeeper(cur, carol)
	testing.SetRealm(user(platform))
	SetGatekeeper(cross(cur), created, keeper) // unchanged: no event
	SetGatekeeper(cross(cur), created, carol)
	uassert.Equal(t, carol, store.Campaigns().Get(created).Gatekeeper)
	uassert.True(t, strings.Contains(CampaignJSON(created), `"gatekeeper":"`+carol.String()+`"`))

	// The previous gatekeeper can no longer submit.
	AddLinks(cross(cur), created, link1)
	testing.SetRealm(user(keeper))
	uassert.AbortsContains(t, cur, "coo: unauthorized: shared links are claimed through the campaign gatekeeper "+
		carol.String(), func() { Claim(cross(cur), created, link1, bob, keeper, sig1BobKeeper, 0, "") })

	// It works while halted, not once closed.
	testing.SetRealm(user(platform))
	SetHalted(cross(cur), true)
	SetGatekeeper(cross(cur), created, keeper)
	SetHalted(cross(cur), false)
	uassert.Equal(t, keeper, store.Campaigns().Get(created).Gatekeeper)

	Close(cross(cur), created)
	uassert.AbortsContains(t, cur, "coo: inactive: campaign is closed", func() {
		SetGatekeeper(cross(cur), created, carol)
	})
	resetAccess(cur)
}

func TestClose_ByCreatorAnytime(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))
	AddCreator(cross(cur), alice)

	created := createFixed(cur, alice, 5, 2)

	testing.SetRealm(user(alice))
	AddLinks(cross(cur), created, link1)

	attachUgnot(1)
	uassert.AbortsContains(t, cur, "coo: payment: this call takes no coins", func() { Close(cross(cur), created) })
	detachCoins()

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized: only the campaign creator can close", func() {
		Close(cross(cur), created)
	})

	// Closing keeps working while halted.
	config.halted = true
	aliceBefore := ugnotBalance(alice)

	testing.SetRealm(user(alice))
	uassert.Equal(t, int64(10), Close(cross(cur), created))

	config.halted = false

	uassert.Equal(t, aliceBefore+10, ugnotBalance(alice))

	closed := store.Campaigns().Get(created)
	uassert.True(t, closed.Closed)
	uassert.False(t, closed.Purged, "the link storage stays until Purge")
	uassert.Equal(t, int64(10), closed.RefundedGift)
	uassert.Equal(t, int64(0), store.Reserves().Of(Denom))
	uassert.NotEqual(t, "", LinkJSON(created, link1))
	uassert.AbortsContains(t, cur, "coo: inactive: campaign is already closed", func() { Close(cross(cur), created) })
	uassert.AbortsContains(t, cur, "coo: not_found: campaign 2", func() { Close(cross(cur), 2) })
	uassert.AbortsContains(t, cur, "coo: inactive: campaign is closed", func() { RevokeLink(cross(cur), created, link1) })
}

func TestPurge(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))
	SetCardLength(cross(cur), 4)

	created := createFixed(cur, platform, 1, 3)
	testing.SetRealm(user(platform))
	AddLinks(cross(cur), created, link1+":card,"+link2+":card,"+link3+":card")

	uassert.AbortsContains(t, cur, "coo: invalid_argument: close the campaign before purging", func() {
		Purge(cross(cur), created, 0)
	})
	uassert.AbortsContains(t, cur, "coo: not_found: campaign 9", func() { Purge(cross(cur), 9, 0) })

	Close(cross(cur), created)

	attachUgnot(1)
	uassert.AbortsContains(t, cur, "coo: payment: this call takes no coins", func() { Purge(cross(cur), created, 1) })
	detachCoins()

	// Only the creator may purge, one page at a time; it works while halted.
	// A keeper is refused like anyone else: the storage deposit a purge frees goes to its signer.
	config.halted = true

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized: only the campaign creator can purge", func() {
		Purge(cross(cur), created, 0)
	})

	testing.SetRealm(user(platform))
	uassert.False(t, Purge(cross(cur), created, 1), "the creator purges")
	uassert.False(t, store.Campaigns().Get(created).Purged)

	grantKeeper(cur, bob)
	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized: only the campaign creator can purge", func() {
		Purge(cross(cur), created, 0)
	})
	resetAccess(cur)

	testing.SetRealm(user(platform))
	uassert.True(t, Purge(cross(cur), created, 0), "the creator purges the rest")

	config.halted = false

	uassert.True(t, store.Campaigns().Get(created).Purged)
	uassert.Equal(t, "", LinkJSON(created, link1))
	uassert.Equal(t, "", LinkCard(created, link2))
	uassert.True(t, strings.Contains(CampaignJSON(created), `"closed":true,"purged":true`))
	uassert.AbortsContains(t, cur, "coo: inactive: campaign storage is already purged", func() {
		Purge(cross(cur), created, 0)
	})
}

func TestClose_OnlyTheCreatorAfterTheDeadline(cur realm, t *testing.T) {
	resetRealm()

	created := createFixed(cur, platform, 5, 2)
	platformBefore := ugnotBalance(platform)

	testing.SkipHeights(oneHourInSeconds/5 + 1)
	uassert.Equal(t, "expired", store.Campaigns().Get(created).Status(blockTime()).String())

	// Neither a third party nor a keeper closes an expired campaign:
	// its reserve stays held for the creator.
	testing.SetRealm(user(carol))
	uassert.AbortsContains(t, cur, "coo: unauthorized: only the campaign creator can close", func() {
		Close(cross(cur), created)
	})

	grantKeeper(cur, keeper)
	testing.SetRealm(user(keeper))
	uassert.AbortsContains(t, cur, "coo: unauthorized: only the campaign creator can close", func() {
		Close(cross(cur), created)
	})
	resetAccess(cur)

	expired := store.Campaigns().Get(created)
	uassert.False(t, expired.Closed)
	uassert.Equal(t, int64(10), expired.GiftReserve)
	uassert.Equal(t, int64(10), store.Reserves().Of(Denom))

	testing.SetRealm(user(platform))
	uassert.Equal(t, int64(10), Close(cross(cur), created))
	uassert.Equal(t, platformBefore+10, ugnotBalance(platform))
}

func TestCloseAndPurge_ExpiredWhileHalted(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))
	AddCreator(cross(cur), alice)
	SetCardLength(cross(cur), 4)

	created := createFixed(cur, alice, 5, 2)
	testing.SetRealm(user(alice))
	AddLinks(cross(cur), created, link1+":card,"+link2+":card")

	testing.SetRealm(user(platform))
	SetHalted(cross(cur), true)
	testing.SkipHeights(oneHourInSeconds/5 + 1)

	// An expired campaign of a halted realm is not closed or purged by anyone but its creator.
	for _, other := range []address{bob, platform} {
		testing.SetRealm(user(other))
		uassert.AbortsContains(t, cur, "coo: unauthorized: only the campaign creator can close", func() {
			Close(cross(cur), created)
		})
	}

	uassert.False(t, store.Campaigns().Get(created).Closed)

	aliceBefore := ugnotBalance(alice)

	testing.SetRealm(user(alice))
	uassert.Equal(t, int64(10), Close(cross(cur), created))
	uassert.Equal(t, aliceBefore+10, ugnotBalance(alice))

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized: only the campaign creator can purge", func() {
		Purge(cross(cur), created, 0)
	})

	testing.SetRealm(user(alice))
	uassert.True(t, Purge(cross(cur), created, 0), "the creator purges while halted")
	uassert.True(t, store.Campaigns().Get(created).Purged)

	testing.SetRealm(user(platform))
	SetHalted(cross(cur), false)
}

func TestClose_TokenRefunds(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(alice))
	foo20.Faucet(cross(cur))
	foo20.Approve(cross(cur), Address(), 100)

	testing.SetRealm(user(platform))
	AddCreator(cross(cur), alice)

	testing.SetRealm(user(alice))

	created := CreateCampaign(cross(cur), "Tokens", fooKey, modeFixed, 100, 2, deadline(), "", "", config.cardLength)
	aliceBefore := foo20.BalanceOf(alice)

	uassert.Equal(t, int64(100), Close(cross(cur), created))
	uassert.Equal(t, aliceBefore+100, foo20.BalanceOf(alice))
}

func TestClose_TokenBalanceBelowTheReserve(cur realm, t *testing.T) {
	resetRealm()

	// A token issuer moved the realm's balance away: the campaign closes with what is left.
	held := foo20.BalanceOf(Address())
	short, err := campaign.New(campaign.Params{
		Creator:   carol,
		Title:     "Short",
		Asset:     fooKey,
		Mode:      modeFixed,
		Pot:       held + 1,
		MaxClaims: 1,
		ClaimEnd:  deadline(),
	}, blockTime())
	must(err)
	store.Open(short)
	uassert.True(t, IsSolvent()) // GNOT only: tokens show in ReservesJSON
	uassert.True(t, strings.Contains(ReservesJSON("", 0), `"solvent":false`))

	carolBefore := foo20.BalanceOf(carol)

	testing.SetRealm(user(carol))
	uassert.Equal(t, held, Close(cross(cur), short.ID))
	uassert.Equal(t, carolBefore+held, foo20.BalanceOf(carol))
	uassert.Equal(t, int64(0), foo20.BalanceOf(Address()))
	uassert.Equal(t, held, short.RefundedGift)
	uassert.True(t, IsSolvent())
}

func TestClose_UnregisteredTokenRefundsNothing(cur realm, t *testing.T) {
	resetRealm()

	ghost := openUnregisteredTokenCampaign(carol, 50)

	testing.SetRealm(user(carol))
	uassert.Equal(t, int64(0), Close(cross(cur), ghost.ID))
	uassert.True(t, ghost.Closed)
	uassert.Equal(t, int64(0), store.Reserves().Of(unknownKey))
}

// fakeAsset is a token whose realm balance the test controls.
type fakeAsset struct {
	balance int64
}

func (fakeAsset) IsNative() bool {
	return false
}

func (asset fakeAsset) BalanceOf(_ address) int64 {
	return asset.balance
}
