package coo

import (
	"chain"
	"errors"
	"strings"
	"testing"

	"gno.land/p/jinoosss/coo/fault/v0"
	"gno.land/p/nt/uassert/v0"
)

func TestMustAsset(cur realm, t *testing.T) {
	uassert.True(t, mustAsset(Denom).IsNative())
	uassert.False(t, mustAsset(fooKey).IsNative())
	uassert.PanicsWithMessage(t, cur, "coo: invalid_argument: asset must be ugnot or a grc20reg token key", func() {
		mustAsset("UGNOT")
	})
	uassert.PanicsWithMessage(t, cur, `coo: invalid_argument: unknown GRC20 token "`+unknownKey+`"`, func() {
		mustAsset(unknownKey)
	})
}

func TestAssertNoCoins(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	attachUgnot(1)
	uassert.AbortsContains(t, cur, "coo: payment: this call takes no coins", func() { Close(cross(cur), 1) })

	testing.SetOriginSend(chain.Coins{{Denom: Denom, Amount: 0}})
	uassert.AbortsContains(t, cur, "coo: not_found", func() { Close(cross(cur), 1) })
	detachCoins()
}

func TestMust_MapsErrorsToCodedPanics(cur realm, t *testing.T) {
	must(nil)
	uassert.PanicsWithMessage(t, cur, "coo: not_found: no campaign", func() {
		must(fault.NotFound("no campaign"))
	})
	uassert.PanicsWithMessage(t, cur, "coo: invariant: boom", func() {
		must(errors.New("boom"))
	})
}

func TestAssertAuthority(cur realm, t *testing.T) {
	resetRealm()

	grantGovernance(cur)
	defer revokeGovernance(cur)

	assertAuthority(platform)
	assertAuthority(carol)
	uassert.PanicsWithMessage(t, cur, "coo: unauthorized: admin or governance only", func() { assertAuthority(bob) })
	uassert.PanicsWithMessage(t, cur, "coo: unauthorized: admin or governance only", func() { assertAuthority("") })
}

func TestAssertAdmin(cur realm, t *testing.T) {
	resetRealm()

	grantGovernance(cur)
	defer revokeGovernance(cur)

	assertAdmin(platform)
	uassert.PanicsWithMessage(t, cur, "coo: unauthorized: admin only", func() { assertAdmin(carol) })
	uassert.PanicsWithMessage(t, cur, "coo: unauthorized: admin only", func() { assertAdmin(bob) })
	uassert.PanicsWithMessage(t, cur, "coo: unauthorized: admin only", func() { assertAdmin("") })
}

func TestAssertNotHalted(cur realm, t *testing.T) {
	resetRealm()
	assertNotHalted()

	config.halted = true

	uassert.PanicsWithMessage(t, cur, "coo: halted: coo is halted by the admin", assertNotHalted)
}

func TestMustCampaign(cur realm, t *testing.T) {
	resetRealm()

	created := createFixed(cur, platform, 1, 1)
	uassert.Equal(t, created, mustCampaign(created).ID)
	uassert.PanicsWithMessage(t, cur, "coo: not_found: campaign 0", func() { mustCampaign(0) })
	uassert.PanicsWithMessage(t, cur, "coo: not_found: campaign 2", func() { mustCampaign(created + 1) })
}

func TestMustOwnedCampaign(cur realm, t *testing.T) {
	resetRealm()

	created := createFixed(cur, platform, 1, 1)
	uassert.Equal(t, created, mustOwnedCampaign(platform, created, "test").ID)
	uassert.PanicsWithMessage(t, cur, "coo: unauthorized: only the campaign creator can test", func() {
		mustOwnedCampaign(bob, created, "test")
	})
	uassert.PanicsWithMessage(t, cur, "coo: not_found: campaign 9", func() { mustOwnedCampaign(platform, 9, "test") })
}

func TestMustLink(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	created := createFixed(cur, platform, 1, 2)
	AddLinks(cross(cur), created, link1)

	target := mustCampaign(created)
	uassert.Equal(t, link1, mustLink(target, link1).PublicKey)
	uassert.Equal(t, link1, mustLink(target, " "+strings.ToUpper(link1)+" ").PublicKey)
	uassert.PanicsWithMessage(t, cur, "coo: invalid_argument: public key must be 64 hex chars", func() {
		mustLink(target, "ab")
	})
	uassert.PanicsWithMessage(t, cur, "coo: not_found: link is not registered for this campaign", func() {
		mustLink(target, link2)
	})
}

// Every call taking an address refuses all-caps spellings:
// they are valid bech32 for the same account, but addresses are compared and stored as strings.
func TestAddressArguments_MustBeLowercase(cur realm, t *testing.T) {
	resetAccess(cur)
	resetRealm()

	uassert.True(t, upperBob.IsValid() && upperKeeper.IsValid(), "all-caps bech32 addresses are valid")

	shared := createShared(cur, 1, 2)
	fixed := createFixed(cur, platform, 1, 1)

	testing.SetRealm(user(platform))
	AddLinks(cross(cur), fixed, link1)

	refused := func(role string, call func()) {
		uassert.AbortsContains(t, cur, "coo: invalid_argument: "+role+" address must be lowercase", call)
	}

	refused("creator", func() { AddCreator(cross(cur), upperBob) })
	refused("creator", func() { RemoveCreator(cross(cur), upperBob) })
	refused("fee collector", func() { SetFeeCollector(cross(cur), upperBob) })
	refused("recipient", func() { Sweep(cross(cur), Denom, upperBob, 1) })
	refused("keeper", func() { RegisterKeeper(cross(cur), upperKeeper, "") })
	refused("keeper", func() { UnregisterKeeper(cross(cur), upperKeeper) })
	refused("gatekeeper", func() { SetGatekeeper(cross(cur), shared, upperKeeper) })

	attachUgnot(2)
	refused("gatekeeper", func() {
		CreateCampaign(cross(cur), "Booth", Denom, modeShared, 2, 2, deadline(), upperKeeper, "", config.cardLength)
	})
	detachCoins()

	testing.SetRealm(user(keeper))
	refused("recipient", func() { Claim(cross(cur), fixed, link1, upperBob, keeper, sig1BobKeeper, 0, "") })
	refused("keeper", func() { Claim(cross(cur), fixed, link1, bob, upperKeeper, sig1BobKeeper, 0, "") })

	resetAccess(cur)
}

func TestValidateKeeperURL(t *testing.T) {
	longest := "https://" + strings.Repeat("a", maxKeeperURLLength-len("https://"))
	uassert.Equal(t, maxKeeperURLLength, len(longest))

	for _, valid := range []string{
		"",
		"http://x",
		"https://keeper.example/v1?x=1&y=%20#top",
		longest,
	} {
		uassert.NoError(t, validateKeeperURL(valid), valid)
	}

	for url, detail := range map[string]string{
		longest + "a":         "keeper url must be at most 256 chars",
		"keeper.example":      "keeper url must start with https:// or http://",
		"https:/keeper":       "keeper url must start with https:// or http://",
		"HTTPS://keeper":      "keeper url must start with https:// or http://",
		"https://a b":         "keeper url must be printable ASCII without spaces or quotes",
		"https://a\tb":        "keeper url must be printable ASCII without spaces or quotes",
		"https://a\x7fb":      "keeper url must be printable ASCII without spaces or quotes",
		"https://a\"b":        "keeper url must be printable ASCII without spaces or quotes",
		"https://a\\b":        "keeper url must be printable ASCII without spaces or quotes",
		"https://k\u00e9eper": "keeper url must be printable ASCII without spaces or quotes",
		"https://a\x00":       "keeper url must be printable ASCII without spaces or quotes",
	} {
		uassert.ErrorContains(t, validateKeeperURL(url), "invalid_argument: "+detail, url)
	}
}
