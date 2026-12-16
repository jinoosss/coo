package access

import (
	"chain"
	"testing"

	"gno.land/p/nt/uassert/v0"
)

func TestAddress_IsThePackageAddress(t *testing.T) {
	uassert.Equal(t, chain.PackageAddress("gno.land/r/jinoosss/rc4/coo/access"), Address())
}
