package access

import (
	"chain"
	"testing"

	"gno.land/p/nt/uassert/v0"
)

func TestAddress_IsThePackageAddress(t *testing.T) {
	uassert.Equal(t, chain.PackageAddress("gno.land/r/nym-pigeon999/rc2/coo/access"), Address())
}
