package treasury

import (
	"strings"
	"testing"

	"gno.land/p/nt/uassert/v0"
	"gno.land/r/nym-pigeon999/rc2/coo/access"
)

func TestRender(t *testing.T) {
	out := Render("")
	uassert.True(t, strings.HasPrefix(out, "# Coo treasury\n"))
	uassert.True(t, strings.Contains(out, "- address: `"+Address().String()+"`"))
	uassert.True(t, strings.Contains(out, "- withdrawals: role 2 treasury_manager of the access realm `"+
		access.Address().String()+"`"))
	uassert.True(t, strings.Contains(out, " "+Denom+"\n"))
	uassert.Equal(t, out, Render("any/path"))
}
