package coo

import (
	"chain"
	"strconv"
	"strings"
	"testing"

	"gno.land/p/nym-pigeon999/rc2/coo/campaign/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/r/demo/defi/foo20"
	"gno.land/r/nym-pigeon999/rc2/coo/access"
	"gno.land/r/nym-pigeon999/rc2/coo/treasury"
)

func TestAddCreator(cur realm, t *testing.T) {
	resetRealm()

	config.openCreation = false

	testing.SetRealm(user(platform))
	uassert.False(t, CanCreate(bob))

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized: admin or governance only", func() { AddCreator(cross(cur), bob) })

	testing.SetRealm(user(platform))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: invalid creator address", func() {
		AddCreator(cross(cur), "g1bad")
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: invalid creator address", func() {
		AddCreator(cross(cur), "")
	})

	AddCreator(cross(cur), bob)
	uassert.True(t, CanCreate(bob))

	AddCreator(cross(cur), bob) // idempotent
	uassert.True(t, CanCreate(bob))
}

func TestRemoveCreator(cur realm, t *testing.T) {
	resetRealm()

	config.openCreation = false

	testing.SetRealm(user(platform))
	AddCreator(cross(cur), bob)

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized: admin or governance only", func() {
		RemoveCreator(cross(cur), bob)
	})

	testing.SetRealm(user(platform))
	RemoveCreator(cross(cur), bob)
	uassert.False(t, CanCreate(bob))
	uassert.AbortsContains(t, cur, "coo: not_found: not a creator", func() { RemoveCreator(cross(cur), bob) })
}

func TestSetOpenCreation(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized", func() { SetOpenCreation(cross(cur), true) })

	testing.SetRealm(user(platform))
	uassert.True(t, CanCreate(bob)) // open by default

	SetOpenCreation(cross(cur), false)
	uassert.False(t, CanCreate(bob))
	uassert.True(t, strings.Contains(ConfigJSON(), `"openCreation":false`))

	SetOpenCreation(cross(cur), true)
	uassert.True(t, CanCreate(bob))
}

func TestSetFees(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))
	uassert.Equal(t, int64(0), serviceFee(5))

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized", func() { SetFees(cross(cur), 1, 1) })

	testing.SetRealm(user(platform))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: fees must not be negative", func() {
		SetFees(cross(cur), -1, 0)
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: fees must not be negative", func() {
		SetFees(cross(cur), 0, -1)
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: link fees overflow", func() {
		SetFees(cross(cur), 0, maxInt64/campaign.MaxLinksPerCampaign+1)
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: service fee overflows", func() {
		SetFees(cross(cur), maxInt64, 1)
	})

	// The largest fees that fit the largest campaign.
	SetFees(cross(cur), 0, maxInt64/campaign.MaxLinksPerCampaign)
	SetFees(cross(cur), 500, 7)
	uassert.Equal(t, int64(514), serviceFee(2))
	uassert.True(t, strings.Contains(ConfigJSON(), `"campaignFee":"500","linkFee":"7"`))
}

func TestSetFeeCollector(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	uassert.Equal(t, treasury.Address(), config.feeCollector)

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized: admin only", func() { SetFeeCollector(cross(cur), bob) })

	// Governance cannot redirect the fees.
	grantGovernance(cur)
	testing.SetRealm(user(carol))
	uassert.AbortsContains(t, cur, "coo: unauthorized: admin only", func() { SetFeeCollector(cross(cur), carol) })
	revokeGovernance(cur)

	testing.SetRealm(user(platform))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: invalid fee collector address", func() {
		SetFeeCollector(cross(cur), "g1bad")
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: fees cannot go to the coo realm itself", func() {
		SetFeeCollector(cross(cur), Address())
	})

	SetFeeCollector(cross(cur), bob)
	uassert.True(t, strings.Contains(ConfigJSON(), `"feeCollector":"`+bob.String()+`"`))
}

func TestSetCardLength(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized", func() { SetCardLength(cross(cur), 4) })

	testing.SetRealm(user(platform))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: card length must be 0 or 40..4096", func() {
		SetCardLength(cross(cur), campaign.MaxCardLength+1)
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: card length must be 0 or 40..4096", func() {
		SetCardLength(cross(cur), -1)
	})
	// A card shorter than the sealed header of an empty message is refused.
	for _, short := range []int{1, campaign.MinCardLength - 1} {
		uassert.AbortsContains(t, cur, "coo: invalid_argument: card length must be 0 or 40..4096", func() {
			SetCardLength(cross(cur), short)
		})
	}

	SetCardLength(cross(cur), campaign.MaxCardLength)
	uassert.Equal(t, campaign.MaxCardLength, config.cardLength)

	// The card size is fixed when a campaign is created.
	SetCardLength(cross(cur), campaign.MinCardLength)

	withCards := createFixed(cur, platform, 1, 2)

	testing.SetRealm(user(platform))
	SetCardLength(cross(cur), 0)

	withoutCards := createFixed(cur, platform, 1, 2)

	uassert.Equal(t, campaign.MinCardLength, store.Campaigns().Get(withCards).CardLength)
	uassert.Equal(t, 0, store.Campaigns().Get(withoutCards).CardLength)

	AddLinks(cross(cur), withCards, link1+":"+testCard("abcd"))
	AddLinks(cross(cur), withoutCards, link1)
	uassert.Equal(t, testCard("abcd"), LinkCard(withCards, link1))
	uassert.Equal(t, "", LinkCard(withoutCards, link1))
}

func TestSetHalted(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized", func() { SetHalted(cross(cur), true) })

	testing.SetRealm(user(platform))
	SetHalted(cross(cur), true)
	uassert.True(t, strings.Contains(Render(""), "- Status: halted"))

	SetHalted(cross(cur), false)
	uassert.True(t, strings.Contains(Render(""), "- Status: running"))
}

func TestAuthorityFollowsTheAccessRealm(cur realm, t *testing.T) {
	resetAccess(cur)
	resetRealm()

	config.openCreation = false

	// A governance member of the access realm has authority here.
	grantGovernance(cur)
	uassert.True(t, access.IsAuthority(carol))

	testing.SetRealm(user(carol))
	SetCardLength(cross(cur), campaign.MinCardLength)
	uassert.True(t, CanCreate(carol))

	// An admin handover in the access realm moves the authority here too.
	testing.SetRealm(user(platform))
	access.ProposeAdmin(cross(cur), bob)
	uassert.True(t, access.IsAdmin(platform), "a proposal alone moves nothing")

	testing.SetRealm(user(bob))
	access.AcceptAdmin(cross(cur))
	uassert.True(t, access.IsAdmin(bob))
	uassert.True(t, CanCreate(bob))
	uassert.False(t, CanCreate(platform))
	SetHalted(cross(cur), true)
	SetHalted(cross(cur), false)

	testing.SetRealm(user(platform))
	uassert.AbortsContains(t, cur, "coo: unauthorized", func() { SetHalted(cross(cur), true) })

	// Hand it back for the other tests; the new admin removes governance.
	testing.SetRealm(user(bob))
	access.RevokeRole(cross(cur), access.RoleGovernance, carol)
	access.ProposeAdmin(cross(cur), platform)

	testing.SetRealm(user(platform))
	access.AcceptAdmin(cross(cur))
	uassert.True(t, access.IsAdmin(platform))
	uassert.False(t, access.IsAuthority(carol))

	testing.SetRealm(user(carol))
	uassert.AbortsContains(t, cur, "coo: unauthorized", func() { SetHalted(cross(cur), true) })
}

func TestSweep(cur realm, t *testing.T) {
	resetAccess(cur)
	resetRealm()
	createFixed(cur, platform, 5, 2) // reserves 10 ugnot

	// Coins sent to the realm directly are the only ugnot beyond the reserve.
	testing.IssueCoins(Address(), chain.Coins{{Denom: Denom, Amount: 100}})

	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "coo: unauthorized", func() { Sweep(cross(cur), Denom, bob, 1) })

	testing.SetRealm(user(platform))

	surplus := ugnotBalance(Address()) - 10

	uassert.AbortsContains(t, cur, "coo: invalid_argument: invalid recipient address", func() {
		Sweep(cross(cur), Denom, "g1bad", 1)
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: cannot sweep to the coo realm itself", func() {
		Sweep(cross(cur), Denom, Address(), 1)
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: unknown GRC20 token", func() {
		Sweep(cross(cur), unknownKey, bob, 1)
	})

	exceeds := "coo: invalid_argument: amount exceeds the sweepable " + strconv.FormatInt(surplus, 10)
	uassert.AbortsContains(t, cur, exceeds, func() { Sweep(cross(cur), Denom, bob, surplus+1) })

	bob0 := ugnotBalance(bob)
	uassert.Equal(t, int64(7), Sweep(cross(cur), Denom, bob, 7))
	uassert.Equal(t, bob0+7, ugnotBalance(bob))

	// Works while halted; 0 takes the rest and leaves the reserve covered.
	SetHalted(cross(cur), true)
	uassert.Equal(t, surplus-7, Sweep(cross(cur), Denom, bob, 0))
	uassert.Equal(t, int64(10), ugnotBalance(Address()))
	uassert.True(t, IsSolvent())
	uassert.AbortsContains(t, cur, "coo: inactive: nothing to sweep", func() { Sweep(cross(cur), Denom, bob, 0) })

	// Tokens credited to the realm directly.
	foo20.Faucet(cross(cur))
	foo20.Transfer(cross(cur), Address(), 40)
	held := foo20.BalanceOf(Address())
	uassert.Equal(t, held, Sweep(cross(cur), fooKey, carol, -1))
	uassert.Equal(t, int64(0), foo20.BalanceOf(Address()))

	// Governance cannot sweep: it moves funds.
	grantGovernance(cur)
	testing.IssueCoins(Address(), chain.Coins{{Denom: Denom, Amount: 3}})
	testing.SetRealm(user(carol))
	uassert.AbortsContains(t, cur, "coo: unauthorized: admin only", func() { Sweep(cross(cur), Denom, carol, 0) })
	resetAccess(cur)
}
