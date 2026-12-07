package coo

import (
	"testing"

	"gno.land/p/nt/uassert/v0"
)

func TestRegisterKeeper(cur realm, t *testing.T) {
	resetAccess(cur)
	resetRealm()
	testing.SetRealm(user(platform))
	uassert.False(t, IsKeeper(keeper))
	uassert.Equal(t, "", KeeperURL(keeper))

	attachUgnot(1)
	uassert.AbortsContains(t, cur, "coo: payment: this call takes no coins", func() {
		RegisterKeeper(cross(cur), keeper, "")
	})
	detachCoins()
	uassert.AbortsContains(t, cur, "coo: invalid_argument: invalid keeper address", func() {
		RegisterKeeper(cross(cur), "g1bad", "")
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: the coo realm cannot be a keeper", func() {
		RegisterKeeper(cross(cur), Address(), "")
	})

	// Listing needs the keeper role from the access realm first.
	uassert.AbortsContains(t, cur, "coo: not_found: grant the keeper role in the access realm first",
		func() { RegisterKeeper(cross(cur), keeper, "https://keeper.example") })

	grantKeeper(cur, keeper)
	uassert.True(t, IsKeeper(keeper), "the role alone makes a keeper")
	uassert.Equal(t, "", KeeperURL(keeper))

	testing.SetRealm(user(platform))
	uassert.AbortsContains(t, cur, "coo: invalid_argument: keeper url must start with https:// or http://", func() {
		RegisterKeeper(cross(cur), keeper, "ftp://keeper.example")
	})

	testing.SetRealm(user(keeper))
	uassert.AbortsContains(t, cur, "coo: unauthorized: admin or governance only", func() {
		RegisterKeeper(cross(cur), keeper, "")
	})

	testing.SetRealm(user(platform))
	RegisterKeeper(cross(cur), keeper, "https://keeper.example")
	uassert.True(t, IsKeeper(keeper))
	uassert.Equal(t, "https://keeper.example", KeeperURL(keeper))

	registeredAt := blockTime()
	uassert.Equal(t, registeredAt, keeperOf(keeper).registeredAt)

	// Updating the URL keeps the registration time.
	testing.SkipHeights(10)
	RegisterKeeper(cross(cur), keeper, "")
	uassert.True(t, IsKeeper(keeper))
	uassert.Equal(t, "", KeeperURL(keeper))
	uassert.Equal(t, registeredAt, keeperOf(keeper).registeredAt)

	// Revoking the role in the access realm ends it, listing or not.
	RegisterKeeper(cross(cur), keeper, "https://keeper.example")
	resetAccess(cur)
	uassert.False(t, IsKeeper(keeper))
	uassert.Equal(t, "", KeeperURL(keeper))
}

func TestUnregisterKeeper(cur realm, t *testing.T) {
	resetAccess(cur)
	resetRealm()
	grantKeeper(cur, keeper)
	testing.SetRealm(user(platform))
	RegisterKeeper(cross(cur), keeper, "http://localhost:8080")

	attachUgnot(1)
	uassert.AbortsContains(t, cur, "coo: payment: this call takes no coins", func() {
		UnregisterKeeper(cross(cur), keeper)
	})
	detachCoins()

	testing.SetRealm(user(keeper))
	uassert.AbortsContains(t, cur, "coo: unauthorized: admin or governance only", func() {
		UnregisterKeeper(cross(cur), keeper)
	})

	testing.SetRealm(user(platform))
	UnregisterKeeper(cross(cur), keeper)
	uassert.Equal(t, "", KeeperURL(keeper))
	uassert.True(t, keeperOf(keeper) == nil)
	uassert.True(t, IsKeeper(keeper), "unlisting keeps the role")
	uassert.AbortsContains(t, cur, "coo: not_found: not a listed keeper", func() {
		UnregisterKeeper(cross(cur), keeper)
	})
	uassert.AbortsContains(t, cur, "coo: invalid_argument: invalid keeper address", func() {
		UnregisterKeeper(cross(cur), "")
	})

	resetAccess(cur)
}
