package coo

import (
	"strconv"
	"strings"
	"testing"

	"gno.land/p/nt/uassert/v0"
	"gno.land/r/demo/defi/foo20"
)

func TestQuoteJSON(t *testing.T) {
	for text, quoted := range map[string]string{
		"":                         `""`,
		"plain <a&b> 'x' /":        `"plain <a&b> 'x' /"`,
		`say "hi" \ 👋`:             `"say \"hi\" \\ 👋"`,
		"\x00\t\n\r\x1f":           `"\u0000\u0009\u000a\u000d\u001f"`,
		" ~\x7f":                   `" ~\u007f"`,
		"\u2027\u2028\u2029\u202a": "\"\u2027\\u2028\\u2029\u202a\"",
		"bad \xff byte":            "\"bad \ufffd byte\"",
	} {
		uassert.Equal(t, quoted, quoteJSON(text), text)
	}
}

func TestJSONObject(t *testing.T) {
	uassert.Equal(t, "{}", jsonObject())
	uassert.Equal(t, `{"a\"b":"x"}`, jsonObject(jsonString(`a"b`, "x")))
	uassert.Equal(t,
		`{"int":"-9223372036854775808","max":"9223372036854775807","uint":"18446744073709551615",`+
			`"zero":"0","yes":true,"no":false,"small":-6,"text":"`+"\\u2028"+`"}`,
		jsonObject(
			jsonInt("int", -maxInt64-1),
			jsonInt("max", maxInt64),
			jsonUint("uint", ^uint64(0)),
			jsonUint("zero", 0),
			jsonBool("yes", true),
			jsonBool("no", false),
			jsonNumber("small", -6),
			jsonString("text", "\u2028"),
		))
}

func TestJSONArray(t *testing.T) {
	uassert.Equal(t, "[]", jsonArray(nil))
	uassert.Equal(t, "[]", jsonArray([]string{}))
	uassert.Equal(t, `["1"]`, jsonArray([]string{`"1"`}))
	uassert.Equal(t, `[{},"x"]`, jsonArray([]string{jsonObject(), quoteJSON("x")}))
}

func TestConfigJSON(cur realm, t *testing.T) {
	resetAccess(cur)
	resetRealm()
	uassert.Equal(t, `{"realm":"gno.land/r/nym-pigeon999/rc2/coo"`+
		`,"address":"`+Address().String()+`"`+
		`,"chainId":"dev"`+
		`,"denom":"ugnot"`+
		`,"halted":false`+
		`,"openCreation":true`+
		`,"campaignFee":"0"`+
		`,"linkFee":"0"`+
		`,"cardLen":"0"`+
		`,"claimFee":"0"`+
		`,"sharedClaimsPerHour":"300"`+
		`,"feeCollector":"`+config.feeCollector.String()+`"`+
		`,"campaigns":"0"`+
		`,"maxLinksPerCall":"200"`+
		`,"maxLinksPerCampaign":"10000"`+
		`,"now":"`+strconv.FormatInt(blockTime(), 10)+`"}`, ConfigJSON())

	initialize()
	createFixed(cur, platform, 1, 1)
	uassert.True(t, strings.Contains(ConfigJSON(), `"cardLen":"400","claimFee":"50000","sharedClaimsPerHour":"300",`))
	uassert.True(t, strings.Contains(ConfigJSON(), `"campaigns":"1"`))
}

func TestTokenInfoJSON(cur realm, t *testing.T) {
	uassert.Equal(t, "", TokenInfoJSON("", bob))
	uassert.Equal(t, "", TokenInfoJSON("UGNOT", bob))
	uassert.Equal(t, "", TokenInfoJSON(unknownKey, bob))
	uassert.Equal(t, "", TokenInfoJSON(Denom, bob), "clients know the native coin")

	testing.SetRealm(user(bob))
	foo20.Faucet(cross(cur))
	foo20.Approve(cross(cur), Address(), 7)
	uassert.Equal(t, `{"asset":"gno.land/r/demo/defi/foo20.FOO","name":"Foo","symbol":"FOO","decimals":4,`+
		`"balance":"`+strconv.FormatInt(foo20.BalanceOf(bob), 10)+`","allowance":"7"}`, TokenInfoJSON(fooKey, bob))
}

func TestCampaignJSON(cur realm, t *testing.T) {
	resetRealm()
	uassert.Equal(t, "", CampaignJSON(0))
	uassert.Equal(t, "", CampaignJSON(1))

	testing.SetRealm(user(platform))
	attachUgnot(30)

	created := CreateCampaign(cross(cur), "Say \"hi\" \\ \u2028 👋", Denom, modeSealed, 30, 3, deadline(), "", "pin",
		config.cardLength, config.claimFee)

	detachCoins()

	target := store.Campaigns().Get(created)
	uassert.Equal(t, `{"id":"1"`+
		`,"creator":"`+platform.String()+`"`+
		`,"title":"Say \"hi\" \\ `+"\\u2028"+` 👋"`+
		`,"asset":"ugnot"`+
		`,"mode":"sealed"`+
		`,"options":"pin"`+
		`,"gatekeeper":""`+
		`,"pot":"30"`+
		`,"amountPerClaim":"0"`+
		`,"maxClaims":"3"`+
		`,"linkCount":"0"`+
		`,"revoked":"0"`+
		`,"claimed":"0"`+
		`,"claimedAmount":"0"`+
		`,"giftReserve":"30"`+
		`,"refundedGift":"0"`+
		`,"claimFee":"0"`+
		`,"feeReserve":"0"`+
		`,"refundedFee":"0"`+
		`,"windowStart":"0"`+
		`,"windowClaims":"0"`+
		`,"cardLen":"0"`+
		`,"createdAt":"`+strconv.FormatInt(target.CreatedAt, 10)+`"`+
		`,"claimEnd":"`+strconv.FormatInt(target.ClaimEnd, 10)+`"`+
		`,"closedAt":"0"`+
		`,"paused":false`+
		`,"closed":false`+
		`,"purged":false`+
		`,"status":"active"}`, CampaignJSON(created))

	Close(cross(cur), created)
	uassert.True(t, strings.HasSuffix(CampaignJSON(created),
		`"refundedGift":"30","claimFee":"0","feeReserve":"0","refundedFee":"0","windowStart":"0","windowClaims":"0",`+
			`"cardLen":"0","createdAt":"`+strconv.FormatInt(target.CreatedAt, 10)+`","claimEnd":"`+
			strconv.FormatInt(target.ClaimEnd, 10)+`","closedAt":"`+strconv.FormatInt(blockTime(), 10)+
			`","paused":false,"closed":true,"purged":false,"status":"closed"}`))

	Purge(cross(cur), created, 0)

	uassert.True(t, strings.HasSuffix(CampaignJSON(created), `"closed":true,"purged":true,"status":"closed"}`))
}

func TestCampaignsByCreatorJSON(cur realm, t *testing.T) {
	resetRealm()
	uassert.Equal(t, "[]", CampaignsByCreatorJSON(platform, 0, 0))

	first := createFixed(cur, platform, 1, 1)
	second := createFixed(cur, platform, 1, 1)
	all := CampaignsByCreatorJSON(platform, 0, 0)
	uassert.True(t, strings.HasPrefix(all, `[{"id":"2",`))
	uassert.True(t, strings.Contains(all, `},{"id":"1",`))
	uassert.Equal(t, all, CampaignsByCreatorJSON(platform, 0, 101))
	uassert.Equal(t, `[`+CampaignJSON(second)+`]`, CampaignsByCreatorJSON(platform, 0, 1))
	uassert.Equal(t, `[`+CampaignJSON(second)+`,`+CampaignJSON(first)+`]`, CampaignsByCreatorJSON(platform, 0, 2))
	uassert.Equal(t, "[]", CampaignsByCreatorJSON(bob, 0, 10))
	uassert.Equal(t, "[]", CampaignsByCreatorJSON("", 0, 10))

	// The next page starts below the last id returned.
	uassert.Equal(t, `[`+CampaignJSON(first)+`]`, CampaignsByCreatorJSON(platform, second, 1))
	uassert.Equal(t, "[]", CampaignsByCreatorJSON(platform, first, 1))
	uassert.Equal(t, all, CampaignsByCreatorJSON(platform, 99, 0))
}

func TestReservesJSON(cur realm, t *testing.T) {
	resetRealm()
	uassert.Equal(t, "[]", ReservesJSON("", 0))

	createFixed(cur, platform, 5, 2)

	testing.SetRealm(user(platform))
	foo20.Faucet(cross(cur))
	foo20.Approve(cross(cur), Address(), 10)
	CreateCampaign(cross(cur), "Tokens", fooKey, modeFixed, 10, 1, deadline(), "", "", config.cardLength, config.claimFee)

	foo := `{"asset":"` + fooKey + `","reserve":"10","balance":"` +
		strconv.FormatInt(foo20.BalanceOf(Address()), 10) + `","solvent":true}`
	native := `{"asset":"ugnot","reserve":"10","balance":"` +
		strconv.FormatInt(ugnotBalance(Address()), 10) + `","solvent":true}`
	uassert.Equal(t, `[`+foo+`,`+native+`]`, ReservesJSON("", 0))
	uassert.Equal(t, `[`+foo+`]`, ReservesJSON("", 1))
	uassert.Equal(t, `[`+native+`]`, ReservesJSON(fooKey, 1))
	uassert.Equal(t, "[]", ReservesJSON(Denom, 0))

	// An asset no longer registered has no balance to cover its reserve.
	resetRealm()
	openUnregisteredTokenCampaign(carol, 3)
	uassert.Equal(t, `[{"asset":"`+unknownKey+`","reserve":"3","balance":"0","solvent":false}]`, ReservesJSON("", 0))
}

func TestKeepersJSON(cur realm, t *testing.T) {
	resetAccess(cur)
	resetRealm()
	uassert.Equal(t, "[]", KeepersJSON("", 0))

	grantKeeper(cur, keeper)
	grantKeeper(cur, carol)
	testing.SetRealm(user(platform))
	RegisterKeeper(cross(cur), keeper, "https://keeper.example")
	RegisterKeeper(cross(cur), carol, "")

	now := strconv.FormatInt(blockTime(), 10)
	carolJSON := `{"address":"` + carol.String() + `","url":"","registeredAt":"` + now + `","active":true}`
	keeperJSON := `{"address":"` + keeper.String() + `","url":"https://keeper.example","registeredAt":"` + now +
		`","active":true}`

	// Address order: carol (g1mny…) before keeper (g1uma…).
	uassert.Equal(t, `[`+carolJSON+`,`+keeperJSON+`]`, KeepersJSON("", 0))
	uassert.Equal(t, `[`+carolJSON+`]`, KeepersJSON("", 1))
	uassert.Equal(t, `[`+keeperJSON+`]`, KeepersJSON(carol, 1))
	uassert.Equal(t, "[]", KeepersJSON(keeper, 0))

	// A listed keeper whose role was revoked shows as inactive.
	resetAccess(cur)

	revoked := `"url":"https://keeper.example","registeredAt":"` + now + `","active":false}`
	uassert.True(t, strings.Contains(KeepersJSON("", 0), revoked))

	keepers.Set(bob.String(), "not a record")
	uassert.PanicsWithMessage(t, cur, "coo: invariant: corrupt keeper record", func() { KeepersJSON("", 0) })
}

func TestLinksJSON_Paging(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	created := createFixed(cur, platform, 1, 101)
	AddLinks(cross(cur), created, numberedKeys(101))

	count := func(page string) int {
		return strings.Count(page, `"pubKey"`)
	}

	uassert.Equal(t, 100, count(LinksJSON(created, "", 0)))
	uassert.Equal(t, 100, count(LinksJSON(created, "", -1)))
	uassert.Equal(t, 1, count(LinksJSON(created, "", 1)))
	uassert.Equal(t, 100, count(LinksJSON(created, "", 100)))
	uassert.Equal(t, 100, count(LinksJSON(created, "", 101)))
	uassert.Equal(t, `[`+LinkJSON(created, numberedKey(1))+`]`, LinksJSON(created, "", 1))
	uassert.Equal(t, `[`+LinkJSON(created, numberedKey(2))+`]`, LinksJSON(created, numberedKey(1), 1))

	// The next page starts after the last returned key.
	uassert.Equal(t, `[`+LinkJSON(created, numberedKey(101))+`]`, LinksJSON(created, numberedKey(100), 0))
	uassert.Equal(t, `[`+LinkJSON(created, numberedKey(101))+`]`, LinksJSON(created, strings.ToUpper(numberedKey(100)), 0))
	uassert.Equal(t, "[]", LinksJSON(created, numberedKey(101), 0))

	uassert.Equal(t, "[]", LinksJSON(created, "not-a-key", 10))
	uassert.Equal(t, "[]", LinksJSON(99, "", 10))
}

func TestLinksJSON_SharedFlag(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	created := createShared(cur, 1, 2)
	AddLinks(cross(cur), created, link1)
	uassert.True(t, strings.Contains(LinksJSON(created, "", 0), `"shared":true`))
}
