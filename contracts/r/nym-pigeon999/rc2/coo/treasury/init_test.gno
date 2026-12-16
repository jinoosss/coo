package treasury

import (
	"chain"
	"chain/runtime"
	"testing"

	"gno.land/p/nt/uassert/v0"
	"gno.land/r/nym-pigeon999/rc2/coo/access"
)

// deployer is the access admin in tests: the access realm's own address,
// since the test runner loads it without a creator.
var deployer = access.Address()

const (
	alice = address("g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh")
	bob   = address("g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq")

	callerRealmPath = "gno.land/r/nym-pigeon999/rc2/coo/testcaller"
	invalidAddress  = address("g1bad")
	// upperAlice is alice in all caps: valid bech32, refused.
	upperAlice = address("G1G5X3W5GKKT8TUHUV4S9CQHWDWZ9YRK95ZEDVJH")
)

// The helpers below return the realm to pass to testing.SetRealm,
// which must be called from the test function itself: it sets the caller of the calling frame only.
// SetOriginSend resets the current realm, so they set the attached coins first.

// user is account as the caller of the next crossing calls, with no coins attached.
func user(account address) runtime.Realm {
	return userSending(account, chain.Coins{})
}

// userSending is account as the caller, with coins attached to the call.
func userSending(account address, coins chain.Coins) runtime.Realm {
	testing.SetOriginSend(coins)

	return testing.NewUserRealm(account)
}

// codeRealmSending is the code realm at pkgPath as the caller,
// with coins attached to the outer user call.
func codeRealmSending(pkgPath string, coins chain.Coins) runtime.Realm {
	testing.SetOriginSend(coins)

	return testing.NewCodeRealm(pkgPath)
}

// ugnot is amount of the native coin.
func ugnot(amount int64) chain.Coin {
	return chain.Coin{Denom: Denom, Amount: amount}
}

// atom is amount of a foreign denom.
func atom(amount int64) chain.Coin {
	return chain.Coin{Denom: "uatom", Amount: amount}
}

// setManager grants (on) or revokes the access realm's treasury manager role, as the access admin.
func setManager(cur realm, account address, on bool) {
	testing.SetRealm(user(deployer))

	switch {
	case on && !access.HasRole(access.RoleTreasuryManager, account):
		access.GrantRole(cross(cur), access.RoleTreasuryManager, account)
	case !on && access.HasRole(access.RoleTreasuryManager, account):
		access.RevokeRole(cross(cur), access.RoleTreasuryManager, account)
	}
}

func TestInit_NoManagerByDefault(t *testing.T) {
	uassert.True(t, access.IsAdmin(deployer))
	uassert.False(t, access.HasRole(access.RoleTreasuryManager, deployer), "the deployer must be granted the role")
}
