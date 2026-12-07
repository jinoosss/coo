package access

import (
	"chain"
	"chain/runtime"
	"testing"

	"gno.land/p/nt/uassert/v0"
)

const (
	deployer   = address("g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5")
	alice      = address("g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh")
	bob        = address("g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq")
	governance = address("g1mny27n0npx8glqd5gphvp7fan0y0ypzs0kzy8f")

	invalidAddress = address("g1bad")
	// upperAlice is alice in all caps: valid bech32, refused.
	upperAlice = address("G1G5X3W5GKKT8TUHUV4S9CQHWDWZ9YRK95ZEDVJH")
)

// user is account as the caller of the next crossing calls, with no coins attached.
// testing.SetRealm must be called from the test itself.
func user(account address) runtime.Realm {
	testing.SetOriginSend(chain.Coins{})

	return testing.NewUserRealm(account)
}

// userSending is account as the caller, with ugnot attached.
func userSending(account address, amount int64) runtime.Realm {
	testing.SetOriginSend(chain.Coins{{Denom: "ugnot", Amount: amount}})

	return testing.NewUserRealm(account)
}

func TestProposeAndAcceptAdmin(cur realm, t *testing.T) {
	initialize(deployer)

	testing.SetRealm(user(alice))
	uassert.AbortsContains(t, cur, "access: unauthorized: admin only", func() {
		ProposeAdmin(cross(cur), alice)
	})

	testing.SetRealm(user(deployer))
	uassert.AbortsContains(t, cur, "access: invalid_argument: invalid address", func() {
		ProposeAdmin(cross(cur), invalidAddress)
	})
	uassert.AbortsContains(t, cur, "access: invalid_argument: address must be lowercase", func() {
		ProposeAdmin(cross(cur), upperAlice)
	})
	testing.SetRealm(userSending(deployer, 1))
	uassert.AbortsContains(t, cur, "access: invalid_argument: this call takes no coins", func() {
		ProposeAdmin(cross(cur), bob)
	})

	testing.SetRealm(user(deployer))
	ProposeAdmin(cross(cur), bob)
	uassert.Equal(t, bob, PendingAdmin())
	uassert.Equal(t, deployer, Admin())

	testing.SetRealm(user(alice))
	uassert.AbortsContains(t, cur, "access: unauthorized: only the proposed admin can accept", func() {
		AcceptAdmin(cross(cur))
	})

	testing.SetRealm(user(bob))
	AcceptAdmin(cross(cur))
	uassert.Equal(t, bob, Admin())
	uassert.Equal(t, address(""), PendingAdmin())
	uassert.False(t, IsAuthority(deployer))
	uassert.True(t, IsAuthority(bob))

	testing.SetRealm(user(deployer))
	uassert.AbortsContains(t, cur, "access: unauthorized", func() { ProposeAdmin(cross(cur), deployer) })
}

func TestGovernanceRole(cur realm, t *testing.T) {
	initialize(deployer)

	// Only the admin appoints governance.
	testing.SetRealm(user(alice))
	uassert.AbortsContains(t, cur, "access: unauthorized: admin only", func() {
		GrantRole(cross(cur), RoleGovernance, alice)
	})

	testing.SetRealm(user(deployer))
	GrantRole(cross(cur), RoleGovernance, governance)
	uassert.True(t, IsAuthority(governance))
	uassert.False(t, IsAdmin(governance))

	// Governance cannot take the admin seat, grow its own role or create roles.
	testing.SetRealm(user(governance))
	uassert.AbortsContains(t, cur, "access: unauthorized: admin only", func() { ProposeAdmin(cross(cur), governance) })
	uassert.AbortsContains(t, cur, "access: unauthorized: admin only", func() {
		GrantRole(cross(cur), RoleGovernance, alice)
	})
	uassert.AbortsContains(t, cur, "access: unauthorized: admin only", func() { AddRole(cross(cur), "ops") })
	uassert.AbortsContains(t, cur, "access: unauthorized: admin only", func() {
		SetRoleLabel(cross(cur), RoleKeeper, "relay")
	})
	uassert.Equal(t, deployer, Admin())
	uassert.Equal(t, 1, RoleSize(RoleGovernance))

	// It grants and revokes keepers, not treasury managers.
	GrantRole(cross(cur), RoleKeeper, alice)
	uassert.True(t, HasRole(RoleKeeper, alice))
	RevokeRole(cross(cur), RoleKeeper, alice)
	uassert.False(t, HasRole(RoleKeeper, alice))
	uassert.AbortsContains(t, cur, "access: unauthorized: admin only", func() {
		GrantRole(cross(cur), RoleTreasuryManager, governance)
	})
	uassert.False(t, HasRole(RoleTreasuryManager, governance))

	// It can step down; the admin can remove it.
	RenounceRole(cross(cur), RoleGovernance, governance)
	uassert.False(t, IsAuthority(governance))

	testing.SetRealm(user(deployer))
	GrantRole(cross(cur), RoleGovernance, governance)
	RevokeRole(cross(cur), RoleGovernance, governance)
	uassert.False(t, IsAuthority(governance))

	testing.SetRealm(user(governance))
	uassert.AbortsContains(t, cur, "access: unauthorized: admin or role 3 only", func() {
		GrantRole(cross(cur), RoleKeeper, alice)
	})
}

func TestHandAdminSeatToGovernance(cur realm, t *testing.T) {
	initialize(deployer)

	testing.SetRealm(user(deployer))
	ProposeAdmin(cross(cur), governance)

	testing.SetRealm(user(governance))
	AcceptAdmin(cross(cur))
	uassert.Equal(t, governance, Admin())
	uassert.True(t, IsAdmin(governance))
	uassert.False(t, IsAuthority(deployer))
}

func TestRoles(cur realm, t *testing.T) {
	initialize(deployer)

	testing.SetRealm(user(alice))
	uassert.AbortsContains(t, cur, "access: unauthorized", func() { GrantRole(cross(cur), RoleKeeper, alice) })
	uassert.AbortsContains(t, cur, "access: unauthorized", func() { AddRole(cross(cur), "ops") })

	testing.SetRealm(user(deployer))
	uassert.AbortsContains(t, cur, "access: not_found: role 99", func() { GrantRole(cross(cur), 99, alice) })
	uassert.AbortsContains(t, cur, "access: invalid_argument: invalid address", func() {
		GrantRole(cross(cur), RoleKeeper, invalidAddress)
	})
	uassert.AbortsContains(t, cur, "access: invalid_argument: address must be lowercase", func() {
		GrantRole(cross(cur), RoleKeeper, upperAlice)
	})

	GrantRole(cross(cur), RoleKeeper, alice)
	GrantRole(cross(cur), RoleTreasuryManager, bob)
	uassert.True(t, HasRole(RoleKeeper, alice))
	uassert.False(t, HasRole(RoleKeeper, bob))
	uassert.True(t, HasRole(RoleTreasuryManager, bob))
	uassert.Equal(t, 1, RoleSize(RoleKeeper))

	roleID := AddRole(cross(cur), "ops")
	uassert.Equal(t, uint64(4), roleID)
	uassert.Equal(t, uint64(0), RoleGrantor(roleID))
	SetRoleLabel(cross(cur), roleID, "operators")
	uassert.Equal(t, "operators", RoleLabel(roleID))

	RevokeRole(cross(cur), RoleKeeper, alice)
	uassert.False(t, HasRole(RoleKeeper, alice))
	uassert.AbortsContains(t, cur, "access: not_found: account does not have role 1", func() {
		RevokeRole(cross(cur), RoleKeeper, alice)
	})

	// A member can drop its own role.
	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "access: invalid_argument: callerConfirmation", func() {
		RenounceRole(cross(cur), RoleTreasuryManager, alice)
	})
	RenounceRole(cross(cur), RoleTreasuryManager, bob)
	uassert.False(t, HasRole(RoleTreasuryManager, bob))
}
