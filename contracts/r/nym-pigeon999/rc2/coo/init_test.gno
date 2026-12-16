package coo

import (
	"testing"

	"gno.land/p/nym-pigeon999/rc2/coo/campaign/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/r/nym-pigeon999/rc2/coo/access"
	"gno.land/r/nym-pigeon999/rc2/coo/treasury"
)

func TestInit_Defaults(cur realm, t *testing.T) {
	// The access realm's init ran with the test deployer.
	resetAccess(cur)
	resetRealm()
	uassert.True(t, access.IsAdmin(platform))
	uassert.False(t, access.IsAuthority(carol))
	uassert.Equal(t, treasury.Address(), config.feeCollector)
	uassert.Equal(t, uint64(0), store.Campaigns().Count())

	initialize()
	uassert.Equal(t, campaign.DefaultCardLength, config.cardLength)
	uassert.False(t, config.halted)
	uassert.True(t, config.openCreation)
}

func TestBlockClock(t *testing.T) {
	now := blockTime()

	testing.SkipHeights(2)
	uassert.True(t, blockTime() > now)
}

func TestPublicNames(t *testing.T) {
	uassert.Equal(t, "ugnot", Denom)
	uassert.Equal(t, "fixed", modeFixed)
	uassert.Equal(t, "sealed", modeSealed)
	uassert.Equal(t, "shared", modeShared)
}
