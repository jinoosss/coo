package treasury

import (
	"chain"
	"math"
	"testing"

	"gno.land/p/nt/uassert/v0"
)

func TestAttachedAmount(cur realm, t *testing.T) {
	uassert.Equal(t, int64(1), attachedAmount(chain.Coins{ugnot(1)}))
	uassert.Equal(t, int64(7), attachedAmount(chain.Coins{ugnot(3), ugnot(4)}))
	uassert.Equal(t, int64(5), attachedAmount(chain.Coins{ugnot(0), atom(0), ugnot(5)}))
	uassert.Equal(t, int64(math.MaxInt64), attachedAmount(chain.Coins{ugnot(math.MaxInt64)}))
	uassert.Equal(t, int64(math.MaxInt64), attachedAmount(chain.Coins{ugnot(math.MaxInt64 - 1), ugnot(1)}))

	uassert.PanicsWithMessage(t, cur, "treasury: invalid_argument: attached amount overflows", func() {
		attachedAmount(chain.Coins{ugnot(math.MaxInt64), ugnot(1)})
	})
	uassert.PanicsWithMessage(t, cur, "treasury: invalid_argument: attach ugnot to a direct MsgCall", func() {
		attachedAmount(nil)
	})
	uassert.PanicsWithMessage(t, cur, "treasury: invalid_argument: attach ugnot to a direct MsgCall", func() {
		attachedAmount(chain.Coins{ugnot(0)})
	})
	uassert.PanicsWithMessage(t, cur, "treasury: invalid_argument: only ugnot can be attached", func() {
		attachedAmount(chain.Coins{ugnot(1), atom(1)})
	})
	uassert.PanicsWithMessage(t, cur, "treasury: invalid_argument: only ugnot can be attached", func() {
		attachedAmount(chain.Coins{ugnot(-1)})
	})
}

func TestAddress_IsThePackageAddress(t *testing.T) {
	uassert.Equal(t, chain.PackageAddress("gno.land/r/jinoosss/coo/treasury"), Address())
	uassert.True(t, Address().IsValid())
}

func TestFail_Format(cur realm, t *testing.T) {
	uassert.PanicsWithMessage(t, cur, "treasury: some_code: some detail", func() { fail("some_code", "some detail") })
}

func TestHasCoins(t *testing.T) {
	uassert.False(t, hasCoins(nil))
	uassert.False(t, hasCoins(chain.Coins{}))
	uassert.False(t, hasCoins(chain.Coins{ugnot(0), atom(0)}))
	uassert.True(t, hasCoins(chain.Coins{ugnot(0), atom(1)}))
	uassert.True(t, hasCoins(chain.Coins{ugnot(-1)}))
}
