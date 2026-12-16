package coo

import (
	"strings"
	"testing"

	"gno.land/p/nym-pigeon999/rc2/coo/campaign/v0"
	"gno.land/p/nt/uassert/v0"
)

func TestSetClaimFee(cur realm, t *testing.T) {
	resetAccess(cur)
	resetRealm()

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized", func() { SetClaimFee(cross(cur), 1) })

	testing.SetRealm(user(platform))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: claim fee must be 0..1000000 ugnot", func() {
		SetClaimFee(cross(cur), -1)
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: claim fee must be 0..1000000 ugnot", func() {
		SetClaimFee(cross(cur), 1_000_001)
	})

	SetClaimFee(cross(cur), 7)
	uassert.True(t, strings.Contains(ConfigJSON(), `"claimFee":"7"`))

	// Governance members set it too.
	grantGovernance(cur)
	testing.SetRealm(user(carol))
	SetClaimFee(cross(cur), 0)
	uassert.Equal(t, int64(0), config.claimFee)
}

func TestSetSharedClaimsPerHour(cur realm, t *testing.T) {
	resetAccess(cur)
	resetRealm()
	uassert.Equal(t, DefaultSharedClaimsPerHour, config.sharedClaimsPerHour)

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized", func() { SetSharedClaimsPerHour(cross(cur), 5) })

	testing.SetRealm(user(platform))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: shared claims per hour must be 1..10000", func() {
		SetSharedClaimsPerHour(cross(cur), 0)
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: shared claims per hour must be 1..10000", func() {
		SetSharedClaimsPerHour(cross(cur), MaxSharedClaimsPerHour+1)
	})

	SetSharedClaimsPerHour(cross(cur), 5)
	uassert.True(t, strings.Contains(ConfigJSON(), `"sharedClaimsPerHour":"5"`))
}

func TestCreateCampaign_ClaimFeeDeposit(cur realm, t *testing.T) {
	resetAccess(cur)
	resetRealm()
	testing.SetRealm(user(platform))
	SetClaimFee(cross(cur), 10)

	create := func(expectedFee int64) func() {
		return func() {
			CreateCampaign(cross(cur), "Gifts", Denom, modeFixed, 30, 3, deadline(), "", "", config.cardLength, expectedFee)
		}
	}

	// The creator confirms the fee it was quoted.
	attachUgnot(60)
	uassert.AbortsContains(t, cur, "coo: invalid_argument: claim fee changed: the realm now takes 10ugnot per claim, not 0",
		create(0))

	// The deposit is the pot plus one claim fee per gift.
	attachUgnot(30)
	uassert.AbortsContains(t, cur, `coo: payment: attach exactly 60ugnot, got "30ugnot"`, create(10))

	attachUgnot(60)
	created := CreateCampaign(cross(cur), "Gifts", Denom, modeFixed, 30, 3, deadline(), "", "", config.cardLength, 10)
	detachCoins()

	target := store.Campaigns().Get(created)
	uassert.Equal(t, int64(10), target.ClaimFee)
	uassert.Equal(t, int64(30), target.FeeReserve)
	uassert.Equal(t, int64(60), store.Reserves().Of(Denom))

	// A later fee change leaves the campaign's fee as it was; top-ups deposit the campaign's fee.
	SetClaimFee(cross(cur), 99)
	attachUgnot(20)
	uassert.Equal(t, int64(4), TopUp(cross(cur), created, 1, 10))
	detachCoins()
	uassert.Equal(t, int64(40), target.FeeReserve)
	uassert.Equal(t, int64(80), store.Reserves().Of(Denom))
}

func TestClaim_FeeGoesToKeepers(cur realm, t *testing.T) {
	resetAccess(cur)
	resetRealm()
	testing.SetRealm(user(platform))
	SetClaimFee(cross(cur), 10)

	created := createFixed(cur, platform, 1000, 3)
	AddLinks(cross(cur), created, link1+","+link2+","+link3)

	// A keeper-role submitter is paid the claim fee with the gift.
	grantKeeper(cur, keeper)
	bobBefore, keeperBefore := ugnotBalance(bob), ugnotBalance(keeper)

	testing.SetRealm(user(keeper))
	Claim(cross(cur), created, link1, bob, keeper, sig1BobKeeper, 0, "")
	uassert.Equal(t, bobBefore+1000, ugnotBalance(bob))
	uassert.Equal(t, keeperBefore+10, ugnotBalance(keeper))

	// A recipient claiming with its own wallet pays its gas and gets no fee: it stays with the campaign.
	// Holding the keeper role does not change that: the fee pays for relaying someone else's claim.
	grantKeeper(cur, bob)

	bobBefore = ugnotBalance(bob)
	testing.SetRealm(user(bob))
	Claim(cross(cur), created, link2, bob, bob, sig2BobSelf, 0, "")
	uassert.Equal(t, bobBefore+1000, ugnotBalance(bob))

	target := store.Campaigns().Get(created)
	uassert.Equal(t, int64(20), target.FeeReserve)
	uassert.Equal(t, int64(1020), store.Reserves().Of(Denom))
	uassert.True(t, IsSolvent())

	// The unpaid fees are reserved: Sweep cannot take them.
	testing.SetRealm(user(platform))
	uassert.AbortsContains(t, cur, "coo: inactive: nothing to sweep", func() { Sweep(cross(cur), Denom, bob, 0) })

	// Close refunds the unclaimed gift and the unpaid fees.
	platformBefore := ugnotBalance(platform)
	uassert.Equal(t, int64(1000), Close(cross(cur), created))
	uassert.Equal(t, platformBefore+1020, ugnotBalance(platform))
	uassert.Equal(t, int64(20), target.RefundedFee)
	uassert.Equal(t, int64(0), store.Reserves().Of(Denom))
	uassert.True(t, strings.Contains(CampaignJSON(created), `"claimFee":"10","feeReserve":"0","refundedFee":"20"`))
}

func TestClaim_SharedHourlyLimit(cur realm, t *testing.T) {
	resetAccess(cur)
	resetRealm()
	testing.SetRealm(user(platform))
	SetCardLength(cross(cur), campaign.MinCardLength)
	SetSharedClaimsPerHour(cross(cur), 1)

	created := createShared(cur, 100, 3)
	AddLinks(cross(cur), created, withCard(link1, testCard("card")))

	testing.SetRealm(user(keeper))
	Claim(cross(cur), created, link1, bob, keeper, sig1BobKeeper, 0, "")

	limited := "coo: rate_limited: this shared link took its 1 claims of the hour"
	uassert.AbortsContains(t, cur, limited, func() {
		Claim(cross(cur), created, link1, carol, keeper, sig1CarolKeeper, 0, "")
	})
	uassert.False(t, HasClaimed(created, carol))

	// Once the window is an hour old, a new one opens.
	// (The window is moved back instead of skipping blocks:
	// the test runner reports no chain id after testing.SkipHeights, which breaks the signatures.)
	target := store.Campaigns().Get(created)
	target.WindowStart -= oneHourInSeconds
	Claim(cross(cur), created, link1, carol, keeper, sig1CarolKeeper, 0, "")
	uassert.True(t, HasClaimed(created, carol))
	uassert.Equal(t, int64(1), target.WindowClaims)
	uassert.Equal(t, blockTime(), target.WindowStart)
}
