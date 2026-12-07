package access

import (
	"strings"
	"testing"

	"gno.land/p/nt/uassert/v0"
)

func TestNewRole(t *testing.T) {
	role := newRole(4, "keeper")
	uassert.Equal(t, uint64(4), role.ID())
	uassert.Equal(t, "keeper", role.Label())
	uassert.Equal(t, NoGrantor, role.Grantor())
	uassert.Equal(t, 0, role.Size())
	uassert.False(t, role.Has(alice))
}

func TestRole_AddRemove(t *testing.T) {
	role := newRole(1, "keeper")
	role.add(alice)
	role.add(bob)

	uassert.Equal(t, 2, role.Size())
	uassert.True(t, role.Has(alice))
	uassert.True(t, role.Has(bob))
	uassert.False(t, role.Has(""))

	role.add(alice)
	uassert.Equal(t, 2, role.Size(), "adding a member twice keeps one entry")

	uassert.True(t, role.remove(alice))
	uassert.False(t, role.remove(alice))
	uassert.False(t, role.remove(""))
	uassert.False(t, role.Has(alice))
	uassert.Equal(t, 1, role.Size())
}

func TestValidateLabel_Length(t *testing.T) {
	uassert.Equal(t, 32, MaxLabelLen)
	assertCodedError(t, ValidateLabel(""), ErrInvalidArgument, "label must be 1..32 chars")
	uassert.NoError(t, ValidateLabel("a"))
	uassert.NoError(t, ValidateLabel(strings.Repeat("a", MaxLabelLen-1)))
	uassert.NoError(t, ValidateLabel(strings.Repeat("a", MaxLabelLen)))
	assertCodedError(t, ValidateLabel(strings.Repeat("a", MaxLabelLen+1)), ErrInvalidArgument, "1..32 chars")
}

func TestValidateLabel_Charset(t *testing.T) {
	for _, label := range []string{"keeper", "treasury_manager", "ops2", "_", "0"} {
		uassert.NoError(t, ValidateLabel(label), "label "+label)
	}

	for _, label := range []string{
		"Keeper", "with space", "a-b", "a.b", "[x](y)", "`code`", "*bold*", "관리자", "é", "\x00", "x\n", "\xff",
	} {
		assertCodedError(t, ValidateLabel(label), ErrInvalidArgument, "label may only contain a-z 0-9 _")
	}
}
