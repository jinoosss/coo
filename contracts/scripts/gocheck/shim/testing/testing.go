// Package testing re-exports Go's testing types and adds Gno's testing
// context helpers (SetRealm, NewUserRealm, IssueCoins, ...).
package testing

import (
	gotesting "testing"

	"gno.land/zgnoshim"
	"gno.land/zgnoshim/chain"
	"gno.land/zgnoshim/chain/runtime"
)

type (
	T  = gotesting.T
	B  = gotesting.B
	M  = gotesting.M
	F  = gotesting.F
	TB = gotesting.TB
)

type address = gnoshim.Address

// Short mirrors testing.Short.
func Short() bool { return gotesting.Short() }

// Verbose mirrors testing.Verbose.
func Verbose() bool { return gotesting.Verbose() }

// NewUserRealm returns a user realm.
func NewUserRealm(user address) runtime.Realm { return runtime.NewRealm(user, "") }

// NewCodeRealm returns a package realm.
func NewCodeRealm(pkgPath string) runtime.Realm {
	return runtime.NewRealm(gnoshim.PackageAddress(pkgPath), pkgPath)
}

// SetRealm sets the caller seen by the next cross(cur) from a test.
func SetRealm(rlm runtime.Realm) {
	gnoshim.Ctx.Caller = &gnoshim.Frame{Addr: rlm.Address(), Path: rlm.PkgPath()}
}

// SetOriginCaller sets the caller to a user realm.
func SetOriginCaller(origCaller address) { SetRealm(NewUserRealm(origCaller)) }

// SetOriginSend sets the coins attached to the call.
func SetOriginSend(send chain.Coins) {
	gnoshim.Ctx.OriginSend = map[string]int64{}
	gnoshim.Ctx.SendOrder = nil

	for _, c := range send {
		if _, ok := gnoshim.Ctx.OriginSend[c.Denom]; !ok {
			gnoshim.Ctx.SendOrder = append(gnoshim.Ctx.SendOrder, c.Denom)
		}

		gnoshim.Ctx.OriginSend[c.Denom] += c.Amount
	}
}

// SetOriginSpend is a no-op.
func SetOriginSpend(chain.Coins) {}

// SetHeight sets the block height.
func SetHeight(height int64) { gnoshim.Ctx.Height = height }

// SkipHeights advances the block height.
func SkipHeights(count int64) {
	gnoshim.Ctx.Height += count
	gnoshim.Ctx.Time += count * 5
}

// SetChainID sets the chain id.
func SetChainID(id string) { gnoshim.Ctx.ChainID = id }

// IssueCoins mints coins to addr.
func IssueCoins(addr address, coins chain.Coins) {
	for _, c := range coins {
		gnoshim.AddBalance(addr, c.Denom, c.Amount)
	}
}
