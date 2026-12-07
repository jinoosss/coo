package gno

import (
	"strings"
	"testing"

	"github.com/jinoosss/coo/keeper/internal/domain"
)

// A CampaignJSON of the realm (z1 filetest), with a shared window set.
const campaignView = `{"id":"1","creator":"g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh","title":"Meetup gifts",` +
	`"asset":"ugnot","mode":"shared","options":"","gatekeeper":"g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx",` +
	`"pot":"3000","amountPerClaim":"1000","maxClaims":"3","linkCount":"1","revoked":"0","claimed":"2",` +
	`"claimedAmount":"2000","giftReserve":"1000","refundedGift":"0","claimFee":"50000","feeReserve":"100000",` +
	`"refundedFee":"0","windowStart":"1234567890","windowClaims":"2","cardLen":"400","createdAt":"1234567890",` +
	`"claimEnd":"1234571490","closedAt":"0","paused":false,"closed":false,"purged":false,"status":"active"}`

func TestParseCampaign(t *testing.T) {
	c, err := parseCampaign(1, campaignView)
	if err != nil {
		t.Fatal(err)
	}

	want := domain.Campaign{
		ID: 1, Title: "Meetup gifts", Creator: "g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh", Asset: "ugnot",
		Mode: domain.ModeShared, Gatekeeper: "g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx", AmountPerClaim: 1000,
		ClaimFee: 50_000, FeeReserve: 100_000, WindowStart: 1_234_567_890, WindowClaims: 2,
		MaxClaims: 3, Claimed: 2, ClaimEnd: 1_234_571_490, Status: domain.StatusActive,
	}
	if *c != want {
		t.Fatalf("got %+v\nwant %+v", *c, want)
	}

	// A view without the claim fee (an older realm) is refused, not read
	// as a free campaign.
	old := strings.Replace(campaignView, `"claimFee":"50000",`, "", 1)
	if _, err := parseCampaign(1, old); err == nil || !strings.Contains(err.Error(), "claimFee") {
		t.Fatalf("missing claimFee: %v", err)
	}

	if _, err := parseCampaign(1, "{"); err == nil {
		t.Fatal("malformed JSON accepted")
	}
}

func TestParseConfig(t *testing.T) {
	view := `{"realm":"gno.land/r/jinoosss/coo","address":"g1x","chainId":"dev","denom":"ugnot","halted":false,` +
		`"openCreation":true,"campaignFee":"0","linkFee":"0","cardLen":"400","claimFee":"50000",` +
		`"sharedClaimsPerHour":"300","feeCollector":"g1y","campaigns":"0","maxLinksPerCall":"50",` +
		`"maxLinksPerCampaign":"1000","now":"1234567890"}`

	c, err := parseConfig(view)
	if err != nil {
		t.Fatal(err)
	}

	if *c != (domain.RealmConfig{ChainID: "dev", ClaimFee: 50_000, SharedClaimsPerHour: 300}) {
		t.Fatalf("%+v", *c)
	}

	old := strings.Replace(view, `"sharedClaimsPerHour":"300",`, "", 1)
	if _, err := parseConfig(old); err == nil || !strings.Contains(err.Error(), "sharedClaimsPerHour") {
		t.Fatalf("missing sharedClaimsPerHour: %v", err)
	}
}
