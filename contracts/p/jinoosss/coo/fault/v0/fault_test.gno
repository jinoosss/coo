package fault

import (
	"errors"
	"testing"

	"gno.land/p/nt/uassert/v0"
)

func TestCodes(t *testing.T) {
	uassert.Equal(t, "unauthorized", CodeUnauthorized)
	uassert.Equal(t, "invalid_argument", CodeInvalidArgument)
	uassert.Equal(t, "not_found", CodeNotFound)
	uassert.Equal(t, "payment", CodePayment)
	uassert.Equal(t, "inactive", CodeInactive)
	uassert.Equal(t, "already_claimed", CodeAlreadyClaimed)
	uassert.Equal(t, "bad_signature", CodeBadSignature)
	uassert.Equal(t, "halted", CodeHalted)
	uassert.Equal(t, "invariant", CodeInvariant)
}

func TestError_Format(t *testing.T) {
	uassert.Equal(t, "not_found: campaign 7", (&Error{Code: CodeNotFound, Detail: "campaign 7"}).Error())
	uassert.Equal(t, "payment: ", (&Error{Code: CodePayment}).Error())
	uassert.Equal(t, ": ", (&Error{}).Error())
}

func TestNew(t *testing.T) {
	err := New(CodePayment, "send exactly 10ugnot")
	uassert.True(t, err != nil)
	uassert.Equal(t, CodePayment, err.Code)
	uassert.Equal(t, "send exactly 10ugnot", err.Detail)
	uassert.Equal(t, "payment: send exactly 10ugnot", err.Error())

	other := New(CodePayment, "send exactly 10ugnot")
	uassert.True(t, err != other, "each call returns a new value")
}

func TestConstructors(t *testing.T) {
	cases := []struct {
		err  *Error
		code string
	}{
		{Unauthorized("admin only"), CodeUnauthorized},
		{InvalidArgument("admin only"), CodeInvalidArgument},
		{NotFound("admin only"), CodeNotFound},
		{Inactive("admin only"), CodeInactive},
		{AlreadyClaimed("admin only"), CodeAlreadyClaimed},
		{BadSignature("admin only"), CodeBadSignature},
	}

	for _, current := range cases {
		uassert.Equal(t, current.code, current.err.Code)
		uassert.Equal(t, "admin only", current.err.Detail)
		uassert.Equal(t, current.code+": admin only", current.err.Error())
	}

	uassert.Equal(t, "", InvalidArgument("").Detail)
}

func TestFail(cur realm, t *testing.T) {
	uassert.PanicsWithMessage(t, cur, "coo: halted: the realm is halted", func() {
		Fail(CodeHalted, "the realm is halted")
	})
	uassert.PanicsWithMessage(t, cur, "coo: : ", func() { Fail("", "") })
}

func TestPanic_NilIsNoOp(cur realm, t *testing.T) {
	uassert.NotPanics(t, cur, func() { Panic(nil) })
}

func TestPanic_CodedErrorKeepsItsCode(cur realm, t *testing.T) {
	uassert.PanicsWithMessage(t, cur, "coo: not_found: campaign 3", func() {
		Panic(NotFound("campaign 3"))
	})

	var err error = BadSignature("signature does not match")

	uassert.PanicsWithMessage(t, cur, "coo: bad_signature: signature does not match", func() { Panic(err) })
}

func TestPanic_PlainErrorIsInvariant(cur realm, t *testing.T) {
	uassert.PanicsWithMessage(t, cur, "coo: invariant: disk on fire", func() {
		Panic(errors.New("disk on fire"))
	})
}

func TestPanic_TypedNilIsInvariant(cur realm, t *testing.T) {
	var coded *Error

	var err error = coded

	uassert.PanicsWithMessage(t, cur, "coo: invariant: nil *fault.Error passed as a non-nil error", func() {
		Panic(err)
	})
}

func TestInvariant(cur realm, t *testing.T) {
	uassert.NotPanics(t, cur, func() { Invariant(true, "never shown") })
	uassert.PanicsWithMessage(t, cur, "coo: invariant: balance went negative", func() {
		Invariant(false, "balance went negative")
	})
}
