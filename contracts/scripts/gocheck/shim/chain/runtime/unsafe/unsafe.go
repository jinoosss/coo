// Package unsafe is a Go stub of Gno's chain/runtime/unsafe.
package unsafe

import (
	"gno.land/zgnoshim"
	"gno.land/zgnoshim/chain"
	"gno.land/zgnoshim/chain/runtime"
)

// PreviousRealm: see runtime.PreviousRealm.
func PreviousRealm() runtime.Realm { return runtime.PreviousRealm() }

// CurrentRealm: see runtime.CurrentRealm.
func CurrentRealm() runtime.Realm { return runtime.CurrentRealm() }

// OriginCaller: see runtime.OriginCaller.
func OriginCaller() gnoshim.Address { return runtime.OriginCaller() }

// OriginSend returns the coins set by testing.SetOriginSend.
func OriginSend() chain.Coins {
	out := make(chain.Coins, 0, len(gnoshim.Ctx.SendOrder))
	for _, d := range gnoshim.Ctx.SendOrder {
		out = append(out, chain.Coin{Denom: d, Amount: gnoshim.Ctx.OriginSend[d]})
	}

	return out
}
