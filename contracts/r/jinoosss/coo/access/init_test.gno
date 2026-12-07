package access

import (
	"testing"

	"gno.land/p/nt/uassert/v0"
)

func TestInit_DeployerIsAdmin(t *testing.T) {
	initialize(deployer)
	uassert.Equal(t, deployer, Admin())
	uassert.Equal(t, address(""), PendingAdmin())
	uassert.Equal(t, "keeper", RoleLabel(RoleKeeper))
	uassert.Equal(t, "treasury_manager", RoleLabel(RoleTreasuryManager))
	uassert.Equal(t, "governance", RoleLabel(RoleGovernance))
	uassert.Equal(t, 0, RoleSize(RoleGovernance))
	uassert.Equal(t, "", RoleLabel(99))
	uassert.Equal(t, 0, RoleSize(RoleKeeper))
	uassert.Equal(t, 0, RoleSize(99))
	uassert.False(t, HasRole(RoleTreasuryManager, deployer), "the deployer manages no funds by default")
	uassert.True(t, IsAdmin(deployer))
	uassert.False(t, IsAdmin(""))
	uassert.False(t, IsAuthority(""))
	uassert.Equal(t, RoleGovernance, RoleGrantor(RoleKeeper), "governance grants the keeper role")
	uassert.Equal(t, uint64(0), RoleGrantor(RoleTreasuryManager), "only the admin grants the treasury manager role")
	uassert.Equal(t, uint64(0), RoleGrantor(RoleGovernance), "only the admin grants the governance role")
	uassert.Equal(t, uint64(0), RoleGrantor(99))
}

func TestAdminOf(t *testing.T) {
	uassert.Equal(t, alice, adminOf(alice, Address()))
	uassert.Equal(t, Address(), adminOf("", Address()), "no creator: the keyless realm address")
}
