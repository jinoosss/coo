package coo

import (
	"chain"
	"testing"

	"gno.land/p/nt/uassert/v0"
)

func TestAddress_IsTheRealmPackageAddress(t *testing.T) {
	uassert.Equal(t, chain.PackageAddress("gno.land/r/nym-pigeon999/rc2/coo"), Address())
	uassert.Equal(t, "gno.land/r/nym-pigeon999/rc2/coo", realmPath)
}
