package access

import (
	"testing"

	"gno.land/p/nt/uassert/v0"
)

const maxRoleID = ^uint64(0)

// newManagerWithRole returns a manager administered by admin with one role, "manager",
// that only the admin grants, and returns the role's id.
func newManagerWithRole(t *testing.T) (*Manager, uint64) {
	t.Helper()

	manager := New(admin)

	id, err := manager.AddRole(admin, "manager")
	uassert.NoError(t, err)

	return manager, id
}

// newManagerWithGovernance returns a manager administered by admin
// with a "governance" role held by governance and a "keeper" role that governance grants,
// and their ids.
func newManagerWithGovernance(t *testing.T) (*Manager, uint64, uint64) {
	t.Helper()

	manager := New(admin)

	keeperRole, err := manager.AddRole(admin, "keeper")
	uassert.NoError(t, err)

	governanceRole, err := manager.AddRole(admin, "governance")
	uassert.NoError(t, err)
	uassert.NoError(t, manager.SetRoleGrantor(admin, keeperRole, governanceRole))
	uassert.NoError(t, manager.Grant(admin, governanceRole, governance))

	return manager, keeperRole, governanceRole
}

func TestNew_ValidAdmin(t *testing.T) {
	manager := New(admin)
	uassert.Equal(t, admin, manager.Admin())
	uassert.Equal(t, address(""), manager.PendingAdmin())
	uassert.True(t, manager.Role(1) == nil, "no roles yet")
}

func TestNew_InvalidAdminPanics(cur realm, t *testing.T) {
	uassert.PanicsWithMessage(t, cur, `access: invalid admin address ""`, func() { New("") })
	uassert.PanicsWithMessage(t, cur, `access: invalid admin address "g1nope"`, func() { New("g1nope") })
	uassert.PanicsWithMessage(t, cur, `access: invalid admin address " `+admin.String()+`"`, func() {
		New(" " + admin)
	})
	uassert.True(t, upperAdmin.IsValid(), "an all-caps bech32 address is valid")
	uassert.PanicsWithMessage(t, cur, `access: admin address must be lowercase "`+upperAdmin.String()+`"`, func() {
		New(upperAdmin)
	})
}

func TestIsAdminAndCheckAdmin(t *testing.T) {
	manager, _, _ := newManagerWithGovernance(t)
	uassert.True(t, manager.IsAdmin(admin))
	uassert.False(t, manager.IsAdmin(""))
	uassert.False(t, manager.IsAdmin(alice))
	uassert.False(t, manager.IsAdmin(governance), "a governance member is not the admin")
	uassert.False(t, manager.IsAdmin(upperAdmin), "the seat is compared as a string")

	uassert.NoError(t, manager.CheckAdmin(admin))
	assertCodedError(t, manager.CheckAdmin(governance), ErrUnauthorized, "admin only")
	assertCodedError(t, manager.CheckAdmin(""), ErrUnauthorized, "admin only")
}

func TestProposeAndAcceptAdmin(t *testing.T) {
	manager := New(admin)
	assertCodedError(t, manager.ProposeAdmin(alice, bob), ErrUnauthorized, "admin only")
	assertCodedError(t, manager.ProposeAdmin(admin, "g1bad"), ErrInvalidArgument, "invalid address")
	assertCodedError(t, manager.ProposeAdmin(admin, upperAlice), ErrInvalidArgument, "address must be lowercase")
	uassert.Equal(t, address(""), manager.PendingAdmin())

	// Nothing to accept yet.
	assertCodedError(t, manager.AcceptAdmin(bob), ErrUnauthorized, "only the proposed admin can accept")
	assertCodedError(t, manager.AcceptAdmin(""), ErrUnauthorized, "only the proposed admin can accept")

	// The proposal alone moves nothing.
	uassert.NoError(t, manager.ProposeAdmin(admin, bob))
	uassert.Equal(t, bob, manager.PendingAdmin())
	uassert.Equal(t, admin, manager.Admin())
	uassert.False(t, manager.IsAdmin(bob))
	assertCodedError(t, manager.AcceptAdmin(alice), ErrUnauthorized, "only the proposed admin can accept")

	// A new proposal replaces it; "" withdraws it.
	uassert.NoError(t, manager.ProposeAdmin(admin, alice))
	assertCodedError(t, manager.AcceptAdmin(bob), ErrUnauthorized, "")
	uassert.NoError(t, manager.ProposeAdmin(admin, ""))
	assertCodedError(t, manager.AcceptAdmin(alice), ErrUnauthorized, "")

	uassert.NoError(t, manager.ProposeAdmin(admin, bob))
	uassert.NoError(t, manager.AcceptAdmin(bob))
	uassert.Equal(t, bob, manager.Admin())
	uassert.Equal(t, address(""), manager.PendingAdmin())
	uassert.False(t, manager.IsAdmin(admin), "the previous admin loses its seat")
	assertCodedError(t, manager.ProposeAdmin(admin, admin), ErrUnauthorized, "")
	assertCodedError(t, manager.AcceptAdmin(bob), ErrUnauthorized, "") // a proposal is accepted once
}

func TestGovernanceCannotTakeTheAdminSeat(t *testing.T) {
	manager, _, governanceRole := newManagerWithGovernance(t)

	assertCodedError(t, manager.ProposeAdmin(governance, governance), ErrUnauthorized, "admin only")
	assertCodedError(t, manager.AcceptAdmin(governance), ErrUnauthorized, "only the proposed admin can accept")
	uassert.Equal(t, admin, manager.Admin())

	// Nor grow its own role, or give itself a role only the admin grants.
	assertCodedError(t, manager.Grant(governance, governanceRole, alice), ErrUnauthorized, "admin only")
	assertCodedError(t, manager.Revoke(governance, governanceRole, governance), ErrUnauthorized, "admin only")

	// The admin may hand the seat to a governance account (or realm).
	uassert.NoError(t, manager.ProposeAdmin(admin, governance))
	uassert.NoError(t, manager.AcceptAdmin(governance))
	uassert.Equal(t, governance, manager.Admin())
	uassert.False(t, manager.IsAdmin(admin))
}

func TestAddRole(t *testing.T) {
	manager, _, _ := newManagerWithGovernance(t)

	_, err := manager.AddRole(alice, "ops")
	assertCodedError(t, err, ErrUnauthorized, "admin only")

	_, err = manager.AddRole(governance, "ops")
	assertCodedError(t, err, ErrUnauthorized, "admin only")

	_, err = manager.AddRole(admin, "")
	assertCodedError(t, err, ErrInvalidArgument, "label must be 1..32 chars")

	_, err = manager.AddRole(admin, "bad\nlabel")
	assertCodedError(t, err, ErrInvalidArgument, "label may only contain a-z 0-9 _")

	first, err := manager.AddRole(admin, "manager")
	uassert.NoError(t, err)
	uassert.Equal(t, uint64(3), first)

	second, err := manager.AddRole(admin, "manager")
	uassert.NoError(t, err, "labels need not be unique")
	uassert.Equal(t, uint64(4), second)

	role := manager.Role(first)
	uassert.Equal(t, first, role.ID())
	uassert.Equal(t, "manager", role.Label())
	uassert.Equal(t, NoGrantor, role.Grantor(), "a new role is granted by the admin only")
	uassert.Equal(t, 0, role.Size())
}

func TestAddRole_IDsExhausted(t *testing.T) {
	manager := New(admin)
	manager.lastRoleID = maxRoleID - 1

	id, err := manager.AddRole(admin, "last")
	uassert.NoError(t, err)
	uassert.Equal(t, maxRoleID, id)
	uassert.Equal(t, "last", manager.Role(maxRoleID).Label())

	id, err = manager.AddRole(admin, "overflow")
	assertCodedError(t, err, ErrInvalidArgument, "role ids exhausted")
	uassert.Equal(t, uint64(0), id)
}

func TestSetRoleGrantor(t *testing.T) {
	manager, keeperRole, governanceRole := newManagerWithGovernance(t)
	uassert.Equal(t, governanceRole, manager.Role(keeperRole).Grantor())

	ops, err := manager.AddRole(admin, "ops")
	uassert.NoError(t, err)

	assertCodedError(t, manager.SetRoleGrantor(alice, ops, governanceRole), ErrUnauthorized, "admin only")
	assertCodedError(t, manager.SetRoleGrantor(governance, ops, governanceRole), ErrUnauthorized, "admin only")
	assertCodedError(t, manager.SetRoleGrantor(admin, 9, governanceRole), ErrNotFound, "role 9")
	assertCodedError(t, manager.SetRoleGrantor(admin, ops, 9), ErrNotFound, "role 9")
	assertCodedError(t, manager.SetRoleGrantor(admin, ops, NoGrantor), ErrNotFound, "role 0")
	assertCodedError(t, manager.SetRoleGrantor(admin, ops, ops), ErrInvalidArgument, "a role cannot grant itself")
	assertCodedError(t, manager.SetRoleGrantor(admin, keeperRole, ops), ErrInvalidArgument,
		"role 1 already has a grantor")
	uassert.Equal(t, NoGrantor, manager.Role(ops).Grantor())

	uassert.NoError(t, manager.SetRoleGrantor(admin, ops, keeperRole))
	uassert.Equal(t, keeperRole, manager.Role(ops).Grantor())
}

func TestSetRoleLabel(t *testing.T) {
	manager, id := newManagerWithRole(t)
	assertCodedError(t, manager.SetRoleLabel(bob, id, "x"), ErrUnauthorized, "admin only")
	assertCodedError(t, manager.SetRoleLabel(admin, id, ""), ErrInvalidArgument, "label must be")
	assertCodedError(t, manager.SetRoleLabel(admin, 9, "x"), ErrNotFound, "role 9")
	uassert.Equal(t, "manager", manager.Role(id).Label())

	uassert.NoError(t, manager.SetRoleLabel(admin, id, "treasurer"))
	uassert.Equal(t, "treasurer", manager.Role(id).Label())
}

func TestCanGrant(t *testing.T) {
	manager, keeperRole, governanceRole := newManagerWithGovernance(t)

	uassert.True(t, manager.CanGrant(admin, keeperRole))
	uassert.True(t, manager.CanGrant(admin, governanceRole))
	uassert.True(t, manager.CanGrant(governance, keeperRole))
	uassert.False(t, manager.CanGrant(governance, governanceRole))
	uassert.False(t, manager.CanGrant(alice, keeperRole))
	uassert.False(t, manager.CanGrant("", keeperRole))
	uassert.False(t, manager.CanGrant(governance, 9), "unknown role")
	uassert.True(t, manager.CanGrant(admin, 9), "the admin passes; Grant then reports the unknown role")
}

func TestGrant(t *testing.T) {
	manager, id := newManagerWithRole(t)
	assertCodedError(t, manager.Grant(alice, id, alice), ErrUnauthorized, "admin only")
	assertCodedError(t, manager.Grant(admin, id, ""), ErrInvalidArgument, "invalid address")
	assertCodedError(t, manager.Grant(admin, id, "g1bad"), ErrInvalidArgument, "invalid address")
	assertCodedError(t, manager.Grant(admin, id, upperAlice), ErrInvalidArgument, "address must be lowercase")
	assertCodedError(t, manager.Grant(admin, 0, alice), ErrNotFound, "role 0")
	assertCodedError(t, manager.Grant(admin, id+1, alice), ErrNotFound, "role 2")

	uassert.NoError(t, manager.Grant(admin, id, alice))
	uassert.True(t, manager.HasRole(id, alice))

	uassert.NoError(t, manager.Grant(admin, id, bob))
	uassert.Equal(t, 2, manager.Role(id).Size())

	assertCodedError(t, manager.Grant(admin, id, alice), ErrInvalidArgument, "account already has role 1")
}

func TestGrantAndRevoke_ByGrantor(t *testing.T) {
	manager, keeperRole, governanceRole := newManagerWithGovernance(t)

	treasuryRole, err := manager.AddRole(admin, "treasury_manager")
	uassert.NoError(t, err)

	// A member of the grantor grants and revokes the role.
	uassert.NoError(t, manager.Grant(governance, keeperRole, alice))
	uassert.True(t, manager.HasRole(keeperRole, alice))
	uassert.NoError(t, manager.Revoke(governance, keeperRole, alice))
	uassert.False(t, manager.HasRole(keeperRole, alice))

	// Not a role it is the grantor of.
	assertCodedError(t, manager.Grant(governance, treasuryRole, governance), ErrUnauthorized, "admin only")
	uassert.NoError(t, manager.Grant(admin, treasuryRole, bob))
	assertCodedError(t, manager.Revoke(governance, treasuryRole, bob), ErrUnauthorized, "admin only")

	// Others get the grantor in the error.
	assertCodedError(t, manager.Grant(alice, keeperRole, alice), ErrUnauthorized, "admin or role 2 only")
	assertCodedError(t, manager.Revoke(alice, keeperRole, alice), ErrUnauthorized, "admin or role 2 only")

	// Losing the grantor role loses the power.
	uassert.NoError(t, manager.Grant(governance, keeperRole, alice))
	uassert.NoError(t, manager.Revoke(admin, governanceRole, governance))
	assertCodedError(t, manager.Grant(governance, keeperRole, bob), ErrUnauthorized, "admin or role 2 only")
	assertCodedError(t, manager.Revoke(governance, keeperRole, alice), ErrUnauthorized, "admin or role 2 only")
	uassert.True(t, manager.HasRole(keeperRole, alice), "members it granted keep the role")
}

func TestRevoke(t *testing.T) {
	manager, id := newManagerWithRole(t)
	uassert.NoError(t, manager.Grant(admin, id, bob))

	assertCodedError(t, manager.Revoke(alice, id, bob), ErrUnauthorized, "admin only")
	assertCodedError(t, manager.Revoke(admin, 9, bob), ErrNotFound, "role 9")
	assertCodedError(t, manager.Revoke(admin, id, alice), ErrNotFound, "account does not have role 1")
	assertCodedError(t, manager.Revoke(admin, id, ""), ErrNotFound, "account does not have role 1")
	assertCodedError(t, manager.Revoke(admin, id, upperBob), ErrInvalidArgument, "address must be lowercase")

	uassert.NoError(t, manager.Revoke(admin, id, bob))
	uassert.False(t, manager.HasRole(id, bob))
	assertCodedError(t, manager.Revoke(admin, id, bob), ErrNotFound, "account does not have role 1")
}

func TestRenounce(t *testing.T) {
	manager, id := newManagerWithRole(t)
	uassert.NoError(t, manager.Grant(admin, id, alice))

	assertCodedError(t, manager.Renounce(alice, id, bob), ErrInvalidArgument, "callerConfirmation")
	assertCodedError(t, manager.Renounce(alice, id, ""), ErrInvalidArgument, "callerConfirmation")
	assertCodedError(t, manager.Renounce("", id, ""), ErrInvalidArgument, "callerConfirmation")
	assertCodedError(t, manager.Renounce(alice, 9, alice), ErrNotFound, "role 9")
	assertCodedError(t, manager.Renounce(bob, id, bob), ErrNotFound, "caller does not have role 1")
	uassert.True(t, manager.HasRole(id, alice))

	uassert.NoError(t, manager.Renounce(alice, id, alice))
	uassert.False(t, manager.HasRole(id, alice))
	assertCodedError(t, manager.Renounce(alice, id, alice), ErrNotFound, "caller does not have role 1")
}

func TestHasRole(t *testing.T) {
	manager, id := newManagerWithRole(t)
	uassert.NoError(t, manager.Grant(admin, id, alice))

	uassert.True(t, manager.HasRole(id, alice))
	uassert.False(t, manager.HasRole(id, bob))
	uassert.False(t, manager.HasRole(id, ""))
	uassert.False(t, manager.HasRole(0, alice))
	uassert.False(t, manager.HasRole(id+1, alice))
}

func TestCorruptRoleEntryPanics(cur realm, t *testing.T) {
	manager := New(admin)
	manager.roles.Set(roleKey(1), "not a role")
	manager.roles.Set(roleKey(2), (*Role)(nil))

	const message = "access: corrupt role entry"

	uassert.PanicsWithMessage(t, cur, message, func() { manager.Role(1) })
	uassert.PanicsWithMessage(t, cur, message, func() { manager.Role(2) })
	uassert.PanicsWithMessage(t, cur, message, func() { manager.HasRole(1, alice) })
}

func TestRoleKey(t *testing.T) {
	uassert.Equal(t, "00000000000000000000", roleKey(0))
	uassert.Equal(t, "00000000000000000001", roleKey(1))
	uassert.Equal(t, "00000000000000000010", roleKey(10))
	uassert.Equal(t, "18446744073709551615", roleKey(maxRoleID))
	uassert.True(t, roleKey(9) < roleKey(10))
	uassert.True(t, roleKey(maxRoleID-1) < roleKey(maxRoleID))
}

func TestFormatID(t *testing.T) {
	uassert.Equal(t, "0", formatID(0))
	uassert.Equal(t, "18446744073709551615", formatID(maxRoleID))
}
