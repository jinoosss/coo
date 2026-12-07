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
	assertCodedError(t, ValidateLabel(""), ErrInvalidArgument, "label must be 1..32 bytes")
	uassert.NoError(t, ValidateLabel("a"))
	uassert.NoError(t, ValidateLabel(strings.Repeat("a", MaxLabelLen-1)))
	uassert.NoError(t, ValidateLabel(strings.Repeat("a", MaxLabelLen)))
	assertCodedError(t, ValidateLabel(strings.Repeat("a", MaxLabelLen+1)), ErrInvalidArgument, "1..32 bytes")

	// The bound is in bytes: 16 two-byte runes fit, 11 three-byte runes don't.
	uassert.NoError(t, ValidateLabel(strings.Repeat("é", 16)))
	assertCodedError(t, ValidateLabel(strings.Repeat("한", 11)), ErrInvalidArgument, "1..32 bytes")
}

func TestValidateLabel_UTF8(t *testing.T) {
	assertCodedError(t, ValidateLabel("\xff"), ErrInvalidArgument, "valid UTF-8")
	assertCodedError(t, ValidateLabel("ok\xc3"), ErrInvalidArgument, "valid UTF-8")
	uassert.NoError(t, ValidateLabel("관리자"))
}

func TestValidateLabel_ControlCharacters(t *testing.T) {
	for _, label := range []string{"\x00", "a\x1fb", "\t", "x\n", "\x7f", "\u0080", "\u009f"} {
		assertCodedError(t, ValidateLabel(label), ErrInvalidArgument, "must not contain control characters")
	}

	for _, label := range []string{" ", "~", " ", "with space", "a-b_c.d"} {
		uassert.NoError(t, ValidateLabel(label), "label "+label)
	}
}

func TestIsControl(t *testing.T) {
	uassert.True(t, isControl(0x00))
	uassert.True(t, isControl(0x1f))
	uassert.False(t, isControl(0x20))
	uassert.False(t, isControl(0x7e))
	uassert.True(t, isControl(0x7f))
	uassert.True(t, isControl(0x9f))
	uassert.False(t, isControl(0xa0))
}
