// Package runtime is a Go stub of Gno's chain/runtime.
package runtime

import "gno.land/zgnoshim"

type address = gnoshim.Address

// Realm mirrors runtime.Realm (a plain address + package path).
type Realm struct {
	addr    address
	pkgPath string
}

// NewRealm builds a Realm value.
func NewRealm(addr address, pkgPath string) Realm { return Realm{addr, pkgPath} }

func (r Realm) Address() address { return r.addr }
func (r Realm) PkgPath() string  { return r.pkgPath }
func (r Realm) IsUser() bool     { return r.pkgPath == "" }
func (r Realm) IsCode() bool     { return r.pkgPath != "" }
func (r Realm) IsUserCall() bool { return r.pkgPath == "" }
func (r Realm) IsUserRun() bool  { return false }
func (r Realm) IsEphemeral() bool {
	return false
}

func (r Realm) CoinDenom(coinName string) string { return "/" + r.pkgPath + ":" + coinName }

func (r Realm) String() string {
	if r.pkgPath == "" {
		return "UserRealm{ " + r.addr.String() + " }"
	}

	return "CodeRealm{ " + r.addr.String() + ", " + r.pkgPath + " }"
}

// ChainID is "dev", as under `gno test`.
func ChainID() string { return gnoshim.Ctx.ChainID }

// ChainDomain is "gno.land".
func ChainDomain() string { return "gno.land" }

// ChainHeight is the simulated height (starts at 123, as under `gno test`).
func ChainHeight() int64 { return gnoshim.Ctx.Height }

// AssertOriginCall is a no-op.
func AssertOriginCall() {}

// CurrentRealm is approximated as the realm set by testing.SetRealm.
func CurrentRealm() Realm { return caller() }

// PreviousRealm is approximated as the realm set by testing.SetRealm.
func PreviousRealm() Realm { return caller() }

// OriginCaller is the address of the realm set by testing.SetRealm.
func OriginCaller() address { return caller().addr }

func caller() Realm {
	if c := gnoshim.Ctx.Caller; c != nil {
		return Realm{c.Addr, c.Path}
	}

	return Realm{}
}
