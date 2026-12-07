package coo

import (
	"strings"
	"testing"

	"gno.land/p/nt/uassert/v0"
)

func TestRender(cur realm, t *testing.T) {
	resetRealm()

	summary := func(status, campaigns, held, covered string) string {
		return "# Coo\n\n" +
			"Gift links that pay GNOT or GRC20 tokens to any wallet, gas included.\n\n" +
			"- Status: " + status + "\n" +
			"- Campaigns: " + campaigns + "\n" +
			"- Held for unclaimed gifts: " + held + " ugnot\n" +
			"- GNOT reserves covered: " + covered + "\n"
	}

	uassert.Equal(t, summary("running", "0", "0", "yes"), Render(""))

	createFixed(cur, platform, 5, 2)
	uassert.Equal(t, summary("running", "1", "10", "yes"), Render(""))

	// The path is ignored: campaigns are read with CampaignJSON.
	uassert.Equal(t, Render(""), Render("campaign/1"))

	config.halted = true

	// A token reserve the realm does not cover leaves the GNOT line alone.
	openUnregisteredTokenCampaign(carol, 1)
	uassert.Equal(t, summary("halted", "2", "10", "yes"), Render(""))

	// GNOT reserves the realm does not hold.
	store.Reserves().Change(Denom, ugnotBalance(Address()))
	uassert.True(t, strings.HasSuffix(Render(""), "- GNOT reserves covered: NO\n"))
}
