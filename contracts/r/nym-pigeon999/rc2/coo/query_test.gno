package coo

import (
	"strings"
	"testing"

	"gno.land/p/nym-pigeon999/rc2/coo/campaign/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/r/demo/defi/foo20"
)

// The claims below use campaign 1 (fresh realm state) and the signatures of helpers_test.gno.
func TestClaimMessage(t *testing.T) {
	uassert.Equal(t,
		"coo:claim:v1|dev|gno.land/r/nym-pigeon999/rc2/coo|1|"+bob.String()+"|"+keeper.String(),
		ClaimMessage(1, bob, keeper))
}

func TestCanCreate(cur realm, t *testing.T) {
	resetRealm()

	config.openCreation = false

	grantGovernance(cur)
	defer revokeGovernance(cur)

	creators.Set(alice.String(), true)

	uassert.True(t, canCreate(platform))
	uassert.True(t, canCreate(carol))
	uassert.True(t, canCreate(alice))
	uassert.False(t, canCreate(bob))
	uassert.False(t, canCreate(""))
	uassert.True(t, isAllowlisted(alice))
	uassert.False(t, isAllowlisted(""))

	config.openCreation = true

	uassert.True(t, canCreate(bob))
	uassert.False(t, canCreate(""))
	uassert.False(t, isAllowlisted(bob))
}

func TestIsKeeper(cur realm, t *testing.T) {
	resetAccess(cur)
	resetRealm()
	uassert.False(t, isKeeper(""))
	uassert.False(t, isKeeper(keeper))
	uassert.False(t, IsKeeper(platform)) // the admin is not a keeper

	grantKeeper(cur, keeper)
	uassert.True(t, isKeeper(keeper))
	resetAccess(cur)
}

func TestHasClaimed(cur realm, t *testing.T) {
	resetRealm()

	created := createFixed(cur, platform, 1, 1)
	uassert.False(t, HasClaimed(created, bob))
	uassert.False(t, HasClaimed(99, bob))
}

func TestIsSolvent(t *testing.T) {
	resetRealm()
	uassert.True(t, IsSolvent())

	// Reserves the realm does not hold.
	short, err := campaign.New(campaign.Params{
		Creator:   carol,
		Title:     "Short",
		Asset:     Denom,
		Mode:      modeFixed,
		Pot:       ugnotBalance(Address()) + 1,
		MaxClaims: 1,
		ClaimEnd:  deadline(),
	}, blockTime())
	must(err)
	store.Open(short)
	uassert.False(t, IsSolvent())
	uassert.True(t, strings.Contains(Render(""), "- GNOT reserves covered: NO\n"))

	// A token reserve the realm does not cover (here, a token no longer registered)
	// shows in ReservesJSON but leaves the GNOT signal alone.
	resetRealm()
	openUnregisteredTokenCampaign(carol, 1)
	uassert.True(t, IsSolvent())
	uassert.True(t, strings.Contains(ReservesJSON("", 0), `"solvent":false`))
	uassert.False(t, coversReserve(unknownKey, 1))
	uassert.True(t, coversReserve(Denom, ugnotBalance(Address())))
	uassert.False(t, coversReserve(Denom, ugnotBalance(Address())+1))
}

func TestIsSolvent_WithHeldReserves(cur realm, t *testing.T) {
	resetRealm()
	createFixed(cur, platform, 5, 2)

	testing.SetRealm(user(platform))
	foo20.Faucet(cross(cur))
	foo20.Approve(cross(cur), Address(), 10)
	CreateCampaign(cross(cur), "Tokens", fooKey, modeFixed, 10, 1, deadline(), "", "", config.cardLength, config.claimFee)
	uassert.True(t, IsSolvent())
}

func TestLinkJSONAndLinkCard(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))
	SetCardLength(cross(cur), campaign.MinCardLength)

	created := createFixed(cur, platform, 3, 2)
	AddLinks(cross(cur), created, withCard(link1, testCard("card")))

	expected := `{"pubKey":"` + link1 + `","amount":"3","sealed":"","claimed":false,"revoked":false,"shared":false,` +
		`"recipient":"","keeper":"","claimedAt":"0"}`
	uassert.Equal(t, expected, LinkJSON(created, link1))
	uassert.Equal(t, expected, LinkJSON(created, strings.ToUpper(link1)))
	uassert.Equal(t, testCard("card"), LinkCard(created, link1))

	for _, missing := range []struct {
		campaignID uint64
		publicKey  string
	}{
		{99, link1},
		{created, "00"},
		{created, link2},
	} {
		uassert.Equal(t, "", LinkJSON(missing.campaignID, missing.publicKey))
		uassert.Equal(t, "", LinkCard(missing.campaignID, missing.publicKey))
	}

	// Purge (after Close) deletes the link storage.
	Close(cross(cur), created)
	uassert.NotEqual(t, "", LinkJSON(created, link1))
	Purge(cross(cur), created, 0)
	uassert.Equal(t, "", LinkJSON(created, link1))
	uassert.Equal(t, "", LinkCard(created, link1))
}
