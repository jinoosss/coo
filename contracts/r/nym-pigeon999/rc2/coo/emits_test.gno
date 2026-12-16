package coo

import (
	"testing"

	"gno.land/p/nym-pigeon999/rc2/coo/campaign/v0"
	"gno.land/p/nt/uassert/v0"
)

// Unit tests cannot read emitted events:
// the attribute values are checked byte for byte by filetests/z3_events_filetest.gno.
// These tests pin the number formats and check that every emitter accepts boundary values.
func TestEmitters_AcceptBoundaryValues(cur realm, t *testing.T) {
	resetRealm()

	target := &campaign.Campaign{
		ID:             ^uint64(0),
		Creator:        alice,
		Asset:          Denom,
		Mode:           campaign.ModeShared,
		Gatekeeper:     keeper,
		Pot:            maxInt64,
		AmountPerClaim: maxInt64,
		MaxClaims:      campaign.MaxLinksPerCampaign,
		CardLength:     campaign.MaxCardLength,
		ClaimEnd:       maxInt64,
	}
	link := &campaign.Link{PublicKey: link1, Recipient: bob, Keeper: keeper}

	uassert.NotPanics(t, cur, func() {
		emitCampaignCreated(target, maxInt64)
		emitLinksAdded(target, 0)
		emitLinkRevoked(target, link1)
		emitClaimed(target, link, maxInt64, maxInt64, maxInt64, "")
		emitToppedUp(target, 0, 0, 0)
		emitExtended(target)
		emitPaused(target)
		emitGatekeeperChanged(target, carol)
		emitClosed(target, carol)
		emitPurged(target, carol, 0, true)
		emitCreatorChanged(EventCreatorAdded, alice)
		emitCreatorChanged(EventCreatorRemoved, "")
		emitKeeperChanged(EventKeeperRegistered, keeper, "https://keeper.example")
		emitKeeperChanged(EventKeeperUnregistered, keeper, "")
		emitSwept(Denom, bob, maxInt64, platform)
		emitConfigChanged()
	})
}
