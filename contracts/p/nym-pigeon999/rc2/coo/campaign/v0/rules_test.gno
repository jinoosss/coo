package campaign

import (
	"strings"
	"testing"

	"gno.land/p/nym-pigeon999/rc2/coo/fault/v0"
	"gno.land/p/nym-pigeon999/rc2/coo/linkkey/v0"
)

func TestModePredicates(t *testing.T) {
	fixed := mustNew(t, newParams(ModeFixed, 10, 2))
	expectTrue(t, fixed.IsNative() && !fixed.IsShared() && !fixed.IsSealed(), "a native fixed campaign")

	sealed := mustNew(t, newParams(ModeSealed, 10, 2))
	expectTrue(t, sealed.IsSealed() && !sealed.IsShared(), "a sealed campaign")

	shared := mustNew(t, newParams(ModeShared, 10, 2))
	expectTrue(t, shared.IsShared() && !shared.IsSealed(), "a shared campaign")

	params := newParams(ModeFixed, 10, 2)
	params.Asset = tokenKey
	token := mustNew(t, params)
	expectTrue(t, !token.IsNative(), "a token campaign")
}

func TestActiveLinksAndLinkLimit(t *testing.T) {
	fixed := mustNew(t, newParams(ModeFixed, 10, 5))
	fixed.LinkCount = 4
	fixed.RevokedCount = 1
	expectInt(t, 3, fixed.ActiveLinks())
	expectInt(t, 5, fixed.linkLimit())

	shared := mustNew(t, newParams(ModeShared, 10, 5))
	expectInt(t, 0, shared.ActiveLinks())
	expectInt(t, 1, shared.linkLimit())
}

func TestCheckOpen(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))
	expectNoError(t, created.CheckOpen(created.ClaimEnd-1))
	expectError(t, created.CheckOpen(created.ClaimEnd), fault.CodeInactive, "campaign is expired")

	created.Paused = true
	expectNoError(t, created.CheckOpen(startTime))

	created.Closed = true
	expectError(t, created.CheckOpen(startTime), fault.CodeInactive, "campaign is closed")
}

func TestCheckNotClosed(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))
	expectNoError(t, created.CheckNotClosed())

	// Paused and expired campaigns are not closed yet.
	created.Paused = true
	created.ClaimEnd = startTime
	expectNoError(t, created.CheckNotClosed())

	created.Closed = true
	expectError(t, created.CheckNotClosed(), fault.CodeInactive, "campaign is closed")
}

func TestCheckClaimable(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))
	expectNoError(t, created.CheckClaimable(created.ClaimEnd-1))
	expectError(t, created.CheckClaimable(created.ClaimEnd), fault.CodeInactive, "campaign is expired")

	created.Paused = true
	expectError(t, created.CheckClaimable(startTime), fault.CodeInactive, "campaign is paused")

	created.Closed = true
	expectError(t, created.CheckClaimable(startTime), fault.CodeInactive, "campaign is closed")
}

func TestCheckCreator(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))
	expectNoError(t, created.CheckCreator(alice, "extend"))
	expectError(t, created.CheckCreator(bob, "extend"), fault.CodeUnauthorized, "only the campaign creator can extend")
	expectError(t, created.CheckCreator("", "pause"), fault.CodeUnauthorized, "only the campaign creator can pause")

	// An empty account never matches, even a corrupt empty creator.
	created.Creator = ""
	expectError(t, created.CheckCreator("", "pause"), fault.CodeUnauthorized, "creator")
}

func TestCheckSubmitter(t *testing.T) {
	fixed := mustNew(t, newParams(ModeFixed, 10, 2))
	expectNoError(t, fixed.CheckSubmitter(carol, carol))
	expectError(t, fixed.CheckSubmitter(alice, carol), fault.CodeUnauthorized,
		"the signed keeper "+carol.String()+" must submit the claim")
	expectError(t, fixed.CheckSubmitter("", ""), fault.CodeUnauthorized, "must submit the claim")

	shared := mustNew(t, newParams(ModeShared, 4, 4))
	expectNoError(t, shared.CheckSubmitter(bob, bob))
	expectError(t, shared.CheckSubmitter(alice, bob), fault.CodeUnauthorized,
		"through the campaign gatekeeper "+bob.String())
	expectError(t, shared.CheckSubmitter(bob, alice), fault.CodeUnauthorized, "through the campaign gatekeeper")

	shared.ClaimedCount = 3
	expectNoError(t, shared.CheckSubmitter(bob, bob))

	shared.ClaimedCount = 4
	expectError(t, shared.CheckSubmitter(bob, bob), fault.CodeAlreadyClaimed, "all gifts of this shared link are taken")
}

func TestCheckClose(t *testing.T) {
	const onlyCreator = "only the campaign creator can close"

	created := mustNew(t, newParams(ModeFixed, 10, 2))
	expectNoError(t, created.CheckClose(alice))
	expectError(t, created.CheckClose(bob), fault.CodeUnauthorized, onlyCreator)
	expectError(t, created.CheckClose(""), fault.CodeUnauthorized, onlyCreator)

	// The claim window being over changes nothing: only the creator closes.
	created.ClaimEnd = startTime
	expectNoError(t, created.CheckClose(alice))
	expectError(t, created.CheckClose(bob), fault.CodeUnauthorized, onlyCreator)

	created.Paused = true
	expectNoError(t, created.CheckClose(alice))
	expectError(t, created.CheckClose(bob), fault.CodeUnauthorized, onlyCreator)

	created.Closed = true
	expectError(t, created.CheckClose(alice), fault.CodeInactive, "campaign is already closed")
}

func TestCheckAddLinksCount(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10_000, 10_000))

	for _, count := range []int64{-1, 0, 201} {
		expectError(t, created.CheckAddLinks(count, startTime), fault.CodeInvalidArgument, "add 1..200 links per call")
	}

	expectNoError(t, created.CheckAddLinks(1, startTime))
	expectNoError(t, created.CheckAddLinks(200, startTime))
	expectError(t, created.CheckAddLinks(1, created.ClaimEnd), fault.CodeInactive, "campaign is expired")

	created.Closed = true
	expectError(t, created.CheckAddLinks(1, startTime), fault.CodeInactive, "campaign is closed")
}

func TestCheckAddLinksActiveLimit(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 5))
	created.LinkCount = 3
	expectNoError(t, created.CheckAddLinks(2, startTime))
	expectError(t, created.CheckAddLinks(3, startTime), fault.CodeInvalidArgument, "active links would exceed 5")

	// Revoked links free their place.
	created.RevokedCount = 1
	expectNoError(t, created.CheckAddLinks(3, startTime))

	shared := mustNew(t, newParams(ModeShared, 4, 4))
	expectNoError(t, shared.CheckAddLinks(1, startTime))
	expectError(t, shared.CheckAddLinks(2, startTime), fault.CodeInvalidArgument, "active links would exceed 1")

	shared.LinkCount = 1
	expectError(t, shared.CheckAddLinks(1, startTime), fault.CodeInvalidArgument, "active links would exceed 1")
}

func TestCheckAddLinksSequenceLimit(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 5))
	created.LinkCount = MaxSequence
	created.RevokedCount = MaxSequence
	expectNoError(t, created.CheckAddLinks(1, startTime))
	expectError(t, created.CheckAddLinks(2, startTime), fault.CodeInvalidArgument, "registered too many links")

	created.LinkCount = MaxSequence + 1
	created.RevokedCount = MaxSequence + 1
	expectError(t, created.CheckAddLinks(1, startTime), fault.CodeInvalidArgument, "registered too many links")
}

func TestCheckTopUpArguments(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))

	for _, amounts := range [][2]int64{{0, 0}, {-1, 0}, {0, -5}, {-1, -5}} {
		expectError(t, created.CheckTopUp(amounts[0], amounts[1], startTime), fault.CodeInvalidArgument,
			"add some claims or pot")
	}

	expectNoError(t, created.CheckTopUp(3, 15, startTime))
	expectError(t, created.CheckTopUp(3, 14, startTime), fault.CodeInvalidArgument,
		"addPot must be addClaims * amountPerClaim (5)")
	expectError(t, created.CheckTopUp(0, 5, startTime), fault.CodeInvalidArgument, "addPot must be addClaims")
	expectError(t, created.CheckTopUp(1, 5, created.ClaimEnd), fault.CodeInactive, "campaign is expired")

	created.Closed = true
	expectError(t, created.CheckTopUp(1, 5, startTime), fault.CodeInactive, "campaign is closed")
}

func TestCheckTopUpClaimLimit(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))
	expectNoError(t, created.CheckTopUp(9_998, 49_990, startTime))
	expectError(t, created.CheckTopUp(9_999, 49_995, startTime), fault.CodeInvalidArgument,
		"maxClaims would exceed 10000")

	full := mustNew(t, newParams(ModeSealed, 10_000, 10_000))
	expectError(t, full.CheckTopUp(1, 1, startTime), fault.CodeInvalidArgument, "maxClaims would exceed 10000")
	// Sealed mode takes more pot without more claims.
	expectNoError(t, full.CheckTopUp(0, 1, startTime))
}

func TestCheckTopUpSealedMode(t *testing.T) {
	created := mustNew(t, newParams(ModeSealed, 10, 2))
	expectNoError(t, created.CheckTopUp(0, 7, startTime))
	expectNoError(t, created.CheckTopUp(3, 0, startTime))
	expectNoError(t, created.CheckTopUp(3, 1, startTime))
	// The pot keeps at least 1 per gift: 10 for 2+8 gifts, not 2+9.
	expectNoError(t, created.CheckTopUp(8, 0, startTime))
	expectError(t, created.CheckTopUp(9, 0, startTime), fault.CodeInvalidArgument,
		"pot must stay at least 1 per link in sealed mode")
	expectNoError(t, created.CheckTopUp(9, 1, startTime))
}

func TestCheckTopUpOverflow(t *testing.T) {
	// addedClaims * AmountPerClaim overflows.
	fixed := mustNew(t, newParams(ModeFixed, maxInt64, 1))
	expectError(t, fixed.CheckTopUp(2, 0, startTime), fault.CodeInvalidArgument, "addPot must be addClaims")

	sealed := mustNew(t, newParams(ModeSealed, 10, 2))
	sealed.Pot = maxInt64 - 1
	expectNoError(t, sealed.CheckTopUp(0, 1, startTime))
	expectError(t, sealed.CheckTopUp(0, 2, startTime), fault.CodeInvalidArgument, "pot overflows")

	sealed.Pot = 10
	sealed.GiftReserve = maxInt64 - 1
	expectError(t, sealed.CheckTopUp(0, 2, startTime), fault.CodeInvalidArgument, "pot overflows")

	sealed.GiftReserve = 10
	expectNoError(t, sealed.CheckTopUp(0, maxInt64-10, startTime))
	expectError(t, sealed.CheckTopUp(0, maxInt64-9, startTime), fault.CodeInvalidArgument, "pot overflows")
}

func TestRecordLinksAdded(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10_000, 10_000))
	created.RecordLinksAdded(1)
	created.RecordLinksAdded(200)
	expectInt(t, 201, created.LinkCount)

	expectPanic(t, "unchecked link registration", func() { created.RecordLinksAdded(0) })
	expectPanic(t, "unchecked link registration", func() { created.RecordLinksAdded(-1) })
	expectPanic(t, "unchecked link registration", func() { created.RecordLinksAdded(201) })

	created.LinkCount = MaxSequence
	created.RevokedCount = MaxSequence
	created.RecordLinksAdded(1)
	expectInt(t, MaxSequence+1, created.LinkCount)
	expectPanic(t, "link sequence exhausted", func() { created.RecordLinksAdded(1) })

	small := mustNew(t, newParams(ModeFixed, 10, 2))
	small.RecordLinksAdded(2)
	expectPanic(t, "coo: invariant: active links exceed the limit", func() { small.RecordLinksAdded(1) })

	shared := mustNew(t, newParams(ModeShared, 4, 4))
	expectPanic(t, "active links exceed the limit", func() { shared.RecordLinksAdded(2) })
}

func TestRecordRevoked(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))
	expectPanic(t, "more revoked than registered links", created.RecordRevoked)

	created.RecordLinksAdded(2)
	created.RecordRevoked()
	created.RecordRevoked()
	expectInt(t, 2, created.RevokedCount)
	expectInt(t, 0, created.ActiveLinks())
	expectPanic(t, "more revoked than registered links", created.RecordRevoked)
}

func TestApplyTopUp(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))
	created.GiftReserve = 5
	created.ApplyTopUp(3, 15, startTime)
	expectInt(t, 5, created.MaxClaims)
	expectInt(t, 25, created.Pot)
	expectInt(t, 20, created.GiftReserve)

	expectPanic(t, "unchecked top-up", func() { created.ApplyTopUp(1, 4, startTime) })
	expectPanic(t, "unchecked top-up", func() { created.ApplyTopUp(1, 5, created.ClaimEnd) })
	expectInt(t, 25, created.Pot)
}

func TestExtend(t *testing.T) {
	const day int64 = 24 * 3600

	created := mustNew(t, newParams(ModeFixed, 10, 2))
	claimEnd := created.ClaimEnd

	expectError(t, created.Extend(claimEnd, startTime), fault.CodeInvalidArgument, "later than the current one")
	expectError(t, created.Extend(claimEnd-1, startTime), fault.CodeInvalidArgument, "later than the current one")
	expectError(t, created.Extend(startTime+366*day+1, startTime), fault.CodeInvalidArgument,
		"newClaimEnd must be between")
	expectInt(t, claimEnd, created.ClaimEnd)

	expectNoError(t, created.Extend(claimEnd+1, startTime))
	expectInt(t, claimEnd+1, created.ClaimEnd)

	expectNoError(t, created.Extend(startTime+366*day, startTime))
	expectInt(t, startTime+366*day, created.ClaimEnd)
}

func TestExtendRevivesExpired(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))
	now := created.ClaimEnd + 1000
	expectString(t, "expired", created.Status(now).String())

	// Later than the current deadline, but less than a minute from now.
	expectError(t, created.Extend(now+59, now), fault.CodeInvalidArgument, "newClaimEnd must be between")
	expectNoError(t, created.Extend(now+60, now))
	expectString(t, "active", created.Status(now).String())

	created.Closed = true
	expectError(t, created.Extend(now+120, now), fault.CodeInactive, "campaign is closed")
}

func TestSetPaused(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))

	changed, err := created.SetPaused(false)
	expectNoError(t, err)
	expectTrue(t, !changed && !created.Paused, "no change when already resumed")

	changed, err = created.SetPaused(true)
	expectNoError(t, err)
	expectTrue(t, changed && created.Paused, "paused")

	changed, err = created.SetPaused(true)
	expectNoError(t, err)
	expectTrue(t, !changed, "no change when already paused")

	changed, err = created.SetPaused(false)
	expectNoError(t, err)
	expectTrue(t, changed && !created.Paused, "resumed")

	created.Closed = true
	_, err = created.SetPaused(true)
	expectError(t, err, fault.CodeInactive, "campaign is closed")
	expectTrue(t, !created.Paused, "a closed campaign is not paused")
}

func TestCheckPurge(t *testing.T) {
	const onlyCreator = "only the campaign creator can purge"

	created := mustNew(t, newParams(ModeFixed, 10, 2))
	expectError(t, created.CheckPurge(alice), fault.CodeInvalidArgument, "close the campaign before purging")
	expectError(t, created.CheckPurge(bob), fault.CodeInvalidArgument, "close the campaign before purging")

	created.RecordClose(startTime, 0)
	expectNoError(t, created.CheckPurge(alice))
	expectError(t, created.CheckPurge(bob), fault.CodeUnauthorized, onlyCreator)
	expectError(t, created.CheckPurge(""), fault.CodeUnauthorized, onlyCreator)

	created.MarkPurged()
	expectError(t, created.CheckPurge(alice), fault.CodeInactive, "already purged")
}

func TestSetGatekeeper(t *testing.T) {
	fixed := mustNew(t, newParams(ModeFixed, 10, 2))
	_, err := fixed.SetGatekeeper(carol)
	expectError(t, err, fault.CodeInvalidArgument, "only shared campaigns have a gatekeeper")

	shared := mustNew(t, newParams(ModeShared, 10, 2))
	_, err = shared.SetGatekeeper("")
	expectError(t, err, fault.CodeInvalidArgument, "invalid gatekeeper address")
	_, err = shared.SetGatekeeper("g1bad")
	expectError(t, err, fault.CodeInvalidArgument, "invalid gatekeeper address")

	changed, err := shared.SetGatekeeper(bob)
	expectNoError(t, err)
	expectTrue(t, !changed, "no change for the same gatekeeper")

	changed, err = shared.SetGatekeeper(carol)
	expectNoError(t, err)
	expectTrue(t, changed && shared.Gatekeeper == carol, "replaced")
	expectNoError(t, shared.CheckSubmitter(carol, carol))
	expectError(t, shared.CheckSubmitter(bob, bob), fault.CodeUnauthorized, "campaign gatekeeper")

	shared.Closed = true
	_, err = shared.SetGatekeeper(bob)
	expectError(t, err, fault.CodeInactive, "campaign is closed")
	expectTrue(t, shared.Gatekeeper == carol, "a closed campaign keeps its gatekeeper")
}

func TestRecordClaimFixed(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))
	expectPanic(t, "claim amount differs from the amount per claim", func() { created.RecordClaim(4) })
	expectPanic(t, "claim exceeds the reserve", func() { created.RecordClaim(0) })
	expectPanic(t, "claim exceeds the reserve", func() { created.RecordClaim(-5) })
	expectPanic(t, "claim exceeds the reserve", func() { created.RecordClaim(11) })

	created.RecordClaim(5)
	created.RecordClaim(5)
	expectInt(t, 2, created.ClaimedCount)
	expectInt(t, 10, created.ClaimedAmount)
	expectInt(t, 0, created.GiftReserve)
	expectPanic(t, "claim exceeds the reserve", func() { created.RecordClaim(5) })
}

func TestRecordClaimGiftCount(t *testing.T) {
	shared := mustNew(t, newParams(ModeShared, 4, 2))
	shared.ClaimedCount = 2

	expectPanic(t, "all gifts are claimed", func() { shared.RecordClaim(2) })

	shared.ClaimedCount = -1

	expectPanic(t, "all gifts are claimed", func() { shared.RecordClaim(2) })

	sealed := mustNew(t, newParams(ModeSealed, 10, 2))
	sealed.RecordClaim(9)
	sealed.RecordClaim(1)
	expectInt(t, 10, sealed.ClaimedAmount)

	sealed.GiftReserve = 5

	expectPanic(t, "all gifts are claimed", func() { sealed.RecordClaim(1) })
}

func TestRecordClaimSealedOverflow(t *testing.T) {
	sealed := mustNew(t, newParams(ModeSealed, 10, 2))
	sealed.ClaimedAmount = maxInt64 - 1
	sealed.RecordClaim(1)
	expectInt(t, maxInt64, sealed.ClaimedAmount)
	expectPanic(t, "claimed amount overflows", func() { sealed.RecordClaim(1) })
}

func TestRecordClose(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))
	expectPanic(t, "refund out of range", func() { created.RecordClose(startTime, -1) })
	expectPanic(t, "refund out of range", func() { created.RecordClose(startTime, 11) })

	released := created.RecordClose(startTime+5, 10)
	expectInt(t, 10, released)
	expectTrue(t, created.Closed, "closed")
	expectInt(t, startTime+5, created.ClosedAt)
	expectInt(t, 0, created.GiftReserve)
	expectInt(t, 10, created.RefundedGift)
	expectString(t, "closed", created.Status(startTime).String())
	expectPanic(t, "campaign closed twice", func() { created.RecordClose(startTime, 0) })
}

func TestRecordClosePartialRefund(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))
	created.RecordClaim(5)

	released := created.RecordClose(startTime, 0)
	expectInt(t, 5, released)
	expectInt(t, 0, created.RefundedGift)
	expectInt(t, 0, created.GiftReserve)
}

const (
	sealedCampaignID uint64 = 9
	sealedAmount     int64  = 60
	// encryptedAmount stands for the 16 hex chars of the amount encrypted for the link holder,
	// not interpreted on chain.
	encryptedAmount = "0123456789abcdef"
)

var sealSalt = strings.Repeat("5", linkkey.SaltLength)

// sealedLink is a sealed-mode link of campaign sealedCampaignID sealing sealedAmount with sealSalt.
func sealedLink() *Link {
	key := publicKey("a", "1")

	return &Link{
		PublicKey: key,
		Seal:      linkkey.SealCommit(sealedCampaignID, key, sealedAmount, sealSalt) + encryptedAmount,
	}
}

// newSealedCampaign returns a sealed-mode campaign of id sealedCampaignID with a pot of 100.
func newSealedCampaign(t *testing.T) *Campaign {
	t.Helper()

	created := mustNew(t, newParams(ModeSealed, 100, 3))
	created.ID = sealedCampaignID

	return created
}

func TestResolveClaimMissingLink(t *testing.T) {
	sealed := newSealedCampaign(t)
	_, _, err := sealed.ResolveClaim(nil, sealedAmount, sealSalt)
	expectError(t, err, fault.CodeNotFound, "link is not registered for this campaign")

	fixed := mustNew(t, newParams(ModeFixed, 10, 2))
	_, _, err = fixed.ResolveClaim(nil, 0, "")
	expectError(t, err, fault.CodeNotFound, "not registered")
}

func TestResolveClaimFixedModes(t *testing.T) {
	for _, mode := range []Mode{ModeFixed, ModeShared} {
		created := mustNew(t, newParams(mode, 10, 2))

		amount, shortfall, err := created.ResolveClaim(&Link{Amount: 5}, 999, "ignored")
		expectNoError(t, err)
		expectInt(t, 5, amount)
		expectInt(t, 0, shortfall)
	}
}

func TestResolveClaimSealedArguments(t *testing.T) {
	sealed := newSealedCampaign(t)
	link := sealedLink()

	cases := []struct {
		amount int64
		salt   string
	}{
		{0, sealSalt},
		{-1, sealSalt},
		{sealedAmount, ""},
		{sealedAmount, sealSalt[1:]},
		{sealedAmount, sealSalt + "5"},
		{sealedAmount, strings.Repeat("A", linkkey.SaltLength)},
		{sealedAmount, strings.Repeat("g", linkkey.SaltLength)},
	}

	for _, testCase := range cases {
		_, _, err := sealed.ResolveClaim(link, testCase.amount, testCase.salt)
		expectError(t, err, fault.CodeInvalidArgument, "reveal the amount and a 32 hex char salt")
	}
}

func TestResolveClaimWrongOpening(t *testing.T) {
	sealed := newSealedCampaign(t)
	link := sealedLink()

	_, _, err := sealed.ResolveClaim(link, sealedAmount+1, sealSalt)
	expectError(t, err, fault.CodeBadSignature, "amount does not open the sealed link")

	_, _, err = sealed.ResolveClaim(link, sealedAmount, strings.Repeat("6", linkkey.SaltLength))
	expectError(t, err, fault.CodeBadSignature, "does not open")

	// The seal binds the campaign and the link key.
	sealed.ID = sealedCampaignID + 1
	_, _, err = sealed.ResolveClaim(link, sealedAmount, sealSalt)
	expectError(t, err, fault.CodeBadSignature, "does not open")

	sealed.ID = sealedCampaignID
	link.PublicKey = publicKey("b", "1")
	_, _, err = sealed.ResolveClaim(link, sealedAmount, sealSalt)
	expectError(t, err, fault.CodeBadSignature, "does not open")
}

func TestResolveClaimCorruptSeal(t *testing.T) {
	sealed := newSealedCampaign(t)
	link := sealedLink()
	resolve := func() {
		_, _, err := sealed.ResolveClaim(link, sealedAmount, sealSalt)
		t.Fatalf("expected a corrupt seal panic, got %v", err)
	}

	link.Seal = link.Seal[1:]

	expectPanic(t, "corrupt seal", resolve)

	link.Seal = ""

	expectPanic(t, "corrupt seal", resolve)
}

func TestResolveClaimPaysSealedAmount(t *testing.T) {
	sealed := newSealedCampaign(t)

	amount, shortfall, err := sealed.ResolveClaim(sealedLink(), sealedAmount, sealSalt)
	expectNoError(t, err)
	expectInt(t, sealedAmount, amount)
	expectInt(t, 0, shortfall)

	sealed.GiftReserve = sealedAmount
	amount, shortfall, err = sealed.ResolveClaim(sealedLink(), sealedAmount, sealSalt)
	expectNoError(t, err)
	expectInt(t, sealedAmount, amount)
	expectInt(t, 0, shortfall)
}

func TestResolveClaimShortfall(t *testing.T) {
	sealed := newSealedCampaign(t)

	sealed.GiftReserve = sealedAmount - 1
	amount, shortfall, err := sealed.ResolveClaim(sealedLink(), sealedAmount, sealSalt)
	expectNoError(t, err)
	expectInt(t, sealedAmount-1, amount)
	expectInt(t, 1, shortfall)

	sealed.GiftReserve = 1
	amount, shortfall, err = sealed.ResolveClaim(sealedLink(), sealedAmount, sealSalt)
	expectNoError(t, err)
	expectInt(t, 1, amount)
	expectInt(t, sealedAmount-1, shortfall)
}

func TestResolveClaimEmptyPot(t *testing.T) {
	sealed := newSealedCampaign(t)
	sealed.GiftReserve = 0

	_, _, err := sealed.ResolveClaim(sealedLink(), sealedAmount, sealSalt)
	expectError(t, err, fault.CodeInactive, "the pot is empty")

	// A wrong opening is reported before the empty pot.
	_, _, err = sealed.ResolveClaim(sealedLink(), sealedAmount+1, sealSalt)
	expectError(t, err, fault.CodeBadSignature, "does not open")
}

func TestLinkCheckClaimable(t *testing.T) {
	var missing *Link

	expectError(t, missing.CheckClaimable(), fault.CodeNotFound, "not registered")
	expectNoError(t, (&Link{}).CheckClaimable())
	expectError(t, (&Link{Revoked: true}).CheckClaimable(), fault.CodeInactive, "revoked by the creator")
	expectError(t, (&Link{Claimed: true}).CheckClaimable(), fault.CodeAlreadyClaimed, "already claimed")
}

func TestLinkCheckRevocable(t *testing.T) {
	var missing *Link

	expectError(t, missing.CheckRevocable(), fault.CodeNotFound, "not registered")
	expectNoError(t, (&Link{}).CheckRevocable())
	expectError(t, (&Link{Revoked: true}).CheckRevocable(), fault.CodeInactive, "already revoked")
	expectError(t, (&Link{Claimed: true}).CheckRevocable(), fault.CodeAlreadyClaimed, "already claimed")
}

func TestFeesValidate(t *testing.T) {
	expectNoError(t, Fees{}.Validate())
	expectNoError(t, Fees{PerCampaign: 500, PerLink: 7}.Validate())
	expectError(t, Fees{PerCampaign: -1}.Validate(), fault.CodeInvalidArgument, "fees must not be negative")
	expectError(t, Fees{PerLink: -1}.Validate(), fault.CodeInvalidArgument, "fees must not be negative")
}

func TestFeesValidateOverflowAtLargestCampaign(t *testing.T) {
	largestPerLink := maxInt64 / MaxLinksPerCampaign
	expectNoError(t, Fees{PerLink: largestPerLink}.Validate())
	expectError(t, Fees{PerLink: largestPerLink + 1}.Validate(), fault.CodeInvalidArgument, "link fees overflow")

	room := maxInt64 - largestPerLink*MaxLinksPerCampaign
	expectNoError(t, Fees{PerCampaign: room, PerLink: largestPerLink}.Validate())
	expectError(t, Fees{PerCampaign: room + 1, PerLink: largestPerLink}.Validate(), fault.CodeInvalidArgument,
		"service fee overflows")
	expectNoError(t, Fees{PerCampaign: maxInt64}.Validate())
}

func TestFeesCreationFee(t *testing.T) {
	fees := Fees{PerCampaign: 500, PerLink: 7}

	fee, err := fees.CreationFee(2)
	expectNoError(t, err)
	expectInt(t, 514, fee)

	fee, err = fees.CreationFee(0)
	expectNoError(t, err)
	expectInt(t, 500, fee)

	_, err = fees.CreationFee(-1)
	expectError(t, err, fault.CodeInvalidArgument, "gift count must not be negative")

	_, err = Fees{PerLink: maxInt64}.CreationFee(2)
	expectError(t, err, fault.CodeInvalidArgument, "link fees overflow")

	_, err = Fees{PerCampaign: maxInt64, PerLink: 1}.CreationFee(1)
	expectError(t, err, fault.CodeInvalidArgument, "service fee overflows")
}

func TestFeesTopUpFee(t *testing.T) {
	fees := Fees{PerCampaign: 500, PerLink: 7}

	fee, err := fees.TopUpFee(3)
	expectNoError(t, err)
	expectInt(t, 21, fee)

	fee, err = fees.TopUpFee(0)
	expectNoError(t, err)
	expectInt(t, 0, fee)

	_, err = fees.TopUpFee(-1)
	expectError(t, err, fault.CodeInvalidArgument, "gift count must not be negative")

	_, err = Fees{PerLink: maxInt64/2 + 1}.TopUpFee(2)
	expectError(t, err, fault.CodeInvalidArgument, "link fees overflow")
}

func TestValidateAssetKey(t *testing.T) {
	expectNoError(t, ValidateAssetKey(NativeDenom))
	expectNoError(t, ValidateAssetKey(tokenKey))
	expectNoError(t, ValidateAssetKey("!.~"))
	expectNoError(t, ValidateAssetKey(strings.Repeat("a", 127)+"."))

	invalid := []string{
		"",
		"ugnot2",
		"nodot",
		strings.Repeat("a", 128) + ".",
		"a b.C",
		"a.\x7f",
		"a.\x1f",
		"a.\x80",
		"a.\t",
		"a.é",
	}

	for _, asset := range invalid {
		expectError(t, ValidateAssetKey(asset), fault.CodeInvalidArgument, "asset must be ugnot or a grc20reg token key")
	}
}

// claimEndError is the error of claimEnd at now, naming the argument name.
func claimEndError(claimEnd, now int64, name string) error {
	return (&Campaign{}).checkClaimEnd(claimEnd, now, name)
}

func TestCheckClaimEnd(t *testing.T) {
	const day int64 = 24 * 3600

	expectError(t, claimEndError(startTime+59, startTime, "claimEnd"), fault.CodeInvalidArgument,
		"claimEnd must be between now+60s and now+31622400s")
	expectNoError(t, claimEndError(startTime+60, startTime, "claimEnd"))
	expectNoError(t, claimEndError(startTime+366*day, startTime, "claimEnd"))
	expectError(t, claimEndError(startTime+366*day+1, startTime, "newClaimEnd"), fault.CodeInvalidArgument,
		"newClaimEnd must be between")
	expectError(t, claimEndError(-1, startTime, "claimEnd"), fault.CodeInvalidArgument, "claimEnd must be")
}

func TestCheckClaimEndNearMaxInt64(t *testing.T) {
	// now+60 overflows.
	expectError(t, claimEndError(maxInt64, maxInt64-59, "claimEnd"), fault.CodeInvalidArgument, "claimEnd must be")
	// now+60 fits but now+366 days overflows: the window is refused as a whole.
	expectError(t, claimEndError(maxInt64, maxInt64-60, "claimEnd"), fault.CodeInvalidArgument, "claimEnd must be")
	expectError(t, claimEndError(maxInt64, maxInt64-MaxClaimWindowSeconds+1, "claimEnd"),
		fault.CodeInvalidArgument, "claimEnd must be")
	// The latest now whose window fits.
	expectNoError(t, claimEndError(maxInt64, maxInt64-MaxClaimWindowSeconds, "claimEnd"))
}

func TestValidateAddress(t *testing.T) {
	expectNoError(t, ValidateAddress(alice, "recipient"))
	expectError(t, ValidateAddress("", "keeper"), fault.CodeInvalidArgument, "invalid keeper address")
	expectError(t, ValidateAddress("g1nope", "recipient"), fault.CodeInvalidArgument, "invalid recipient address")

	expectTrue(t, upperBob.IsValid(), "an all-caps bech32 address is valid")
	expectError(t, ValidateAddress(upperBob, "recipient"), fault.CodeInvalidArgument,
		"recipient address must be lowercase")
}

func TestFeesTopUpFeeBoundaries(t *testing.T) {
	// The largest PerLink whose fee fits, for 7 gifts, and its negative counterpart
	// (fees are validated by Validate, not here).
	fee, err := Fees{PerLink: maxInt64 / 7}.TopUpFee(7)
	expectNoError(t, err)
	expectInt(t, maxInt64/7*7, fee)

	_, err = Fees{PerLink: maxInt64/7 + 1}.TopUpFee(7)
	expectError(t, err, fault.CodeInvalidArgument, "link fees overflow")

	fee, err = Fees{PerLink: minInt64 / 8}.TopUpFee(8)
	expectNoError(t, err)
	expectInt(t, minInt64, fee)

	_, err = Fees{PerLink: minInt64/8 - 1}.TopUpFee(8)
	expectError(t, err, fault.CodeInvalidArgument, "link fees overflow")

	fee, err = Fees{PerLink: maxInt64}.TopUpFee(1)
	expectNoError(t, err)
	expectInt(t, maxInt64, fee)

	fee, err = Fees{PerLink: maxInt64}.TopUpFee(0)
	expectNoError(t, err)
	expectInt(t, 0, fee)
}

func TestFeesCreationFeeBoundaries(t *testing.T) {
	fee, err := Fees{PerCampaign: maxInt64 - 10, PerLink: 5}.CreationFee(2)
	expectNoError(t, err)
	expectInt(t, maxInt64, fee)

	_, err = Fees{PerCampaign: maxInt64 - 9, PerLink: 5}.CreationFee(2)
	expectError(t, err, fault.CodeInvalidArgument, "service fee overflows")

	// Negative fees (refused by Validate) are summed without underflow.
	fee, err = Fees{PerCampaign: minInt64 + 10, PerLink: -5}.CreationFee(2)
	expectNoError(t, err)
	expectInt(t, minInt64, fee)

	_, err = Fees{PerCampaign: minInt64 + 9, PerLink: -5}.CreationFee(2)
	expectError(t, err, fault.CodeInvalidArgument, "service fee overflows")

	fee, err = Fees{PerCampaign: -3, PerLink: 5}.CreationFee(2)
	expectNoError(t, err)
	expectInt(t, 7, fee)
}

func TestCheckTopUpProductBoundary(t *testing.T) {
	// AmountPerClaim * addedClaims at exactly MaxInt64, then one gift more.
	fixed := mustNew(t, newParams(ModeFixed, 7, 7))
	fixed.AmountPerClaim = maxInt64 / 7
	fixed.Pot = 0
	fixed.GiftReserve = 0
	expectNoError(t, fixed.CheckTopUp(7, maxInt64/7*7, startTime))
	expectError(t, fixed.CheckTopUp(8, maxInt64/7*7, startTime), fault.CodeInvalidArgument, "addPot must be addClaims")
}

func TestRecordClaimAmountBoundary(t *testing.T) {
	sealed := mustNew(t, newParams(ModeSealed, 10, 2))
	sealed.ClaimedAmount = maxInt64 - 10
	sealed.RecordClaim(10)
	expectInt(t, maxInt64, sealed.ClaimedAmount)
	expectInt(t, 0, sealed.GiftReserve)
}

func TestAssignID(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))
	expectPanic(t, "campaign id must be positive", func() { created.AssignID(0) })

	created.AssignID(1)
	expectInt(t, 1, int64(created.ID))
	expectPanic(t, "campaign already has an id", func() { created.AssignID(2) })

	largest := mustNew(t, newParams(ModeFixed, 10, 2))
	largest.AssignID(^uint64(0))
	expectTrue(t, largest.ID == ^uint64(0), "the largest id")
}

func TestMarkShardedAndPurged(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))
	created.SetShardDepth(1)
	created.SetShardDepth(1)
	created.SetShardDepth(2)
	expectInt(t, 2, int64(created.ShardDepth))
	expectPanic(t, "shard depth cannot shrink", func() { created.SetShardDepth(1) })

	expectPanic(t, "only a closed campaign is purged", created.MarkPurged)

	created.RecordClose(created.CreatedAt, 0)
	created.MarkPurged()
	expectTrue(t, created.Purged, "a closed campaign is purged")
}

func TestLinkTransitions(t *testing.T) {
	link := &Link{PublicKey: strings.Repeat("a", linkkey.PublicKeyLength), Amount: 5}

	link.RecordClaim(bob, carol, 0, maxInt64)
	expectTrue(t, link.Recipient == bob && link.Keeper == carol, "claim parties")
	expectInt(t, 0, link.ClaimedAt)
	expectInt(t, maxInt64, link.Amount)
	expectTrue(t, !link.Claimed, "recording a claim leaves a shared link open")

	link.MarkClaimed()
	expectError(t, link.CheckClaimable(), fault.CodeAlreadyClaimed, "")

	revoked := &Link{}
	revoked.MarkRevoked()
	expectError(t, revoked.CheckClaimable(), fault.CodeInactive, "revoked")
}
