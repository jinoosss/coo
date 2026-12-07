package coo

import (
	"testing"

	"gno.land/p/nt/uassert/v0"
)

func TestPayableRefund(t *testing.T) {
	uassert.Equal(t, int64(0), payableRefund(nil, 10))
	uassert.Equal(t, int64(10), payableRefund(nativeAsset{}, 10))
	uassert.Equal(t, int64(10), payableRefund(fakeAsset{balance: 11}, 10))
	uassert.Equal(t, int64(10), payableRefund(fakeAsset{balance: 10}, 10))
	uassert.Equal(t, int64(9), payableRefund(fakeAsset{balance: 9}, 10))
	uassert.Equal(t, int64(0), payableRefund(fakeAsset{balance: 0}, 10))
	uassert.Equal(t, int64(0), payableRefund(fakeAsset{balance: -1}, 10))
}

func TestKeeperOf_CorruptRecord(cur realm, t *testing.T) {
	resetRealm()
	keepers.Set(keeper.String(), "not a record")
	uassert.PanicsWithMessage(t, cur, "coo: invariant: corrupt keeper record", func() { keeperOf(keeper) })
}
