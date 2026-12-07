package access

import (
	"strings"
	"testing"

	"gno.land/p/nt/uassert/v0"
)

const (
	admin      = address("g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5")
	alice      = address("g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh")
	bob        = address("g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq")
	governance = address("g1mny27n0npx8glqd5gphvp7fan0y0ypzs0kzy8f")

	// All-caps spellings: valid bech32 for the same accounts, refused.
	upperAdmin = address("G1JG8MTUTU9KHHFWC4NXMUHCPFTF0PAJDHFVSQF5")
	upperAlice = address("G1G5X3W5GKKT8TUHUV4S9CQHWDWZ9YRK95ZEDVJH")
	upperBob   = address("G1XHFPU0KGCQF549PUFG9R6APX5FXYZMJRKP7MGQ")
)

// assertCodedError fails unless err is an *Error with code and a detail containing detail.
func assertCodedError(t *testing.T, err error, code, detail string) {
	t.Helper()

	if err == nil {
		t.Fatalf("expected a %s error, got nil", code)
	}

	coded, ok := err.(*Error)
	if !ok {
		t.Fatalf("expected *Error, got %q", err.Error())
	}

	if coded.Code != code || !strings.Contains(coded.Detail, detail) {
		t.Fatalf("got %q, want %s: ...%s...", err.Error(), code, detail)
	}
}

func TestError_Format(t *testing.T) {
	err := &Error{Code: ErrNotFound, Detail: "role 7"}
	uassert.Equal(t, "not_found: role 7", err.Error())

	empty := &Error{}
	uassert.Equal(t, ": ", empty.Error())
}

func TestNewError_IsCodedError(t *testing.T) {
	err := newError(ErrUnauthorized, "admin or governance only")
	uassert.Equal(t, "unauthorized: admin or governance only", err.Error())
	assertCodedError(t, err, ErrUnauthorized, "admin or governance only")
}

func TestErrorCodes(t *testing.T) {
	uassert.Equal(t, "unauthorized", ErrUnauthorized)
	uassert.Equal(t, "invalid_argument", ErrInvalidArgument)
	uassert.Equal(t, "not_found", ErrNotFound)
}
