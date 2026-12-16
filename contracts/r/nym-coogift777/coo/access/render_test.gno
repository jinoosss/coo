package access

import (
	"strings"
	"testing"

	"gno.land/p/nt/uassert/v0"
)

func TestRender(t *testing.T) {
	initialize(deployer)

	out := Render("")
	uassert.False(t, strings.Contains(out, deployer.String()), "the admin account is not shown")
	uassert.True(t, strings.Contains(out, "- role 1 keeper (granted by admin or governance): 0 members"))
	uassert.True(t, strings.Contains(out, "- role 2 treasury_manager (granted by admin): 0 members"))
	uassert.True(t, strings.Contains(out, "- role 3 governance (granted by admin): 0 members"))
}
