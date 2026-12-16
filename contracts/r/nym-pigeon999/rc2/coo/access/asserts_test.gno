package access

import (
	"errors"
	"testing"

	"gno.land/p/nt/uassert/v0"
)

func TestMust(cur realm, t *testing.T) {
	must(nil)
	uassert.PanicsWithMessage(t, cur, "access: invalid_argument: boom", func() { must(errors.New("boom")) })
	uassert.PanicsWithMessage(t, cur, "access: invariant: broken", func() { invariant(false, "broken") })
	invariant(true, "fine")
}
