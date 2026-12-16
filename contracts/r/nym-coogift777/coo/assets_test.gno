package coo

import (
	"chain"
	"testing"

	"gno.land/p/nt/uassert/v0"
	"gno.land/r/demo/defi/foo20"
)

func TestAssetOf(t *testing.T) {
	uassert.True(t, assetOf(Denom).IsNative())
	uassert.False(t, assetOf(fooKey).IsNative())
	uassert.True(t, assetOf("") == nil)
	uassert.True(t, assetOf("no-dot") == nil)
	uassert.True(t, assetOf("gno.land/r/a b.X") == nil)
	uassert.True(t, assetOf(unknownKey) == nil)
}

func TestNativeAsset(cur realm, t *testing.T) {
	native := nativeAsset{}

	testing.IssueCoins(carol, chain.Coins{{Denom: Denom, Amount: 42}})

	uassert.True(t, native.IsNative())
	uassert.Equal(t, ugnotBalance(carol), native.BalanceOf(carol))
	uassert.Equal(t, "", tokenKeyOf(native))

	// Non-positive amounts are nothing to pay, checked before the payee.
	_, ok := payoutOf(native, "", 0)
	uassert.False(t, ok)
	_, ok = payoutOf(native, "", -1)
	uassert.False(t, ok)
	uassert.PanicsWithMessage(t, cur, "coo: invalid_argument: invalid payee address", func() {
		payoutOf(native, "g1bad", 1)
	})

	pay, ok := payoutOf(native, carol, 5)
	uassert.True(t, ok)
	uassert.Equal(t, carol, pay.to)
	uassert.Equal(t, int64(5), pay.amount)
	uassert.Equal(t, "", pay.token)
	uassert.Equal(t, "5ugnot", pay.coins().String())
}

func TestTokenAsset(cur realm, t *testing.T) {
	testing.SetRealm(user(carol))
	foo20.Faucet(cross(cur))

	token := mustAsset(fooKey)
	uassert.False(t, token.IsNative())
	uassert.Equal(t, foo20.BalanceOf(carol), token.BalanceOf(carol))
	uassert.Equal(t, fooKey, tokenKeyOf(token))

	_, ok := payoutOf(token, "", 0)
	uassert.False(t, ok)
	uassert.PanicsWithMessage(t, cur, "coo: invalid_argument: invalid payee address", func() {
		payoutOf(token, "g1bad", 1)
	})

	pay, ok := payoutOf(token, carol, 7)
	uassert.True(t, ok)
	uassert.Equal(t, fooKey, pay.token)
	uassert.Equal(t, int64(7), pay.amount)
}

func TestGiftMoves_OnlyOwnAssetTypes(cur realm, t *testing.T) {
	// Funds only move for this realm's own asset types:
	// any other giftAsset implementation is refused before a payment is built.
	uassert.PanicsWithMessage(t, cur, "coo: invariant: unknown gift asset type", func() {
		tokenKeyOf(fakeAsset{balance: 10})
	})
	uassert.PanicsWithMessage(t, cur, "coo: invariant: unknown gift asset type", func() {
		payoutOf(fakeAsset{balance: 10}, carol, 1)
	})
}

func TestCheckDeposit_Bounds(cur realm, t *testing.T) {
	native, token := mustAsset(Denom), mustAsset(fooKey)

	uassert.PanicsWithMessage(t, cur, "coo: invariant: negative deposit", func() {
		checkDeposit(true, native, -1, 0)
	})
	uassert.PanicsWithMessage(t, cur, "coo: invariant: negative deposit", func() {
		checkDeposit(true, token, 0, -1)
	})

	// Only a direct MsgCall's attachment reaches this realm.
	uassert.PanicsWithMessage(t, cur, "coo: payment: deposits must be made by a direct MsgCall", func() {
		checkDeposit(false, token, 0, 1)
	})

	// A native deposit is fee + pot attached: the sum must fit an int64.
	resetRealm()
	testing.SetRealm(user(platform))
	SetFees(cross(cur), 1, 0)
	// The sum is checked before the attachment is read.
	uassert.AbortsContains(t, cur, "coo: invalid_argument: deposit overflows", func() {
		CreateCampaign(cross(cur), "Gifts", Denom, modeFixed, maxInt64, 1, deadline(), "", "", config.cardLength, config.claimFee)
	})
}

func TestCheckDeposit_ExactNativeAttachment(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))

	create := func() {
		CreateCampaign(cross(cur), "Gifts", Denom, modeFixed, 100, 2, deadline(), "", "", config.cardLength, config.claimFee)
	}

	detachCoins()
	uassert.AbortsContains(t, cur, `coo: payment: attach exactly 100ugnot, got ""`, create)

	attachUgnot(99)
	uassert.AbortsContains(t, cur, `coo: payment: attach exactly 100ugnot, got "99ugnot"`, create)

	attachUgnot(101)
	uassert.AbortsContains(t, cur, `coo: payment: attach exactly 100ugnot, got "101ugnot"`, create)

	testing.SetOriginSend(chain.Coins{{Denom: "uatom", Amount: 100}})
	uassert.AbortsContains(t, cur, `coo: payment: attach exactly 100ugnot, got "100uatom"`, create)

	testing.SetOriginSend(chain.Coins{{Denom: Denom, Amount: 100}, {Denom: "uatom", Amount: 1}})
	uassert.AbortsContains(t, cur, "coo: payment: attach exactly 100ugnot", create)

	attachUgnot(100)
	create()
	detachCoins()
	uassert.Equal(t, int64(100), store.Reserves().Of(Denom))
}

func TestCheckDeposit_TokensArePulled(cur realm, t *testing.T) {
	resetRealm()
	testing.SetRealm(user(platform))
	foo20.Faucet(cross(cur))

	create := func() {
		CreateCampaign(cross(cur), "Tokens", fooKey, modeFixed, 100, 2, deadline(), "", "", config.cardLength, config.claimFee)
	}

	// Without service fees a token campaign takes no ugnot.
	attachUgnot(1)
	uassert.AbortsContains(t, cur, `coo: payment: attach no coins, got "1ugnot"`, create)
	testing.SetOriginSend(chain.Coins{{Denom: Denom, Amount: 0}})
	uassert.AbortsContains(t, cur, "allowance", create) // zero coins are no coins
	detachCoins()

	foo20.Approve(cross(cur), Address(), 99)
	uassert.AbortsContains(t, cur, "allowance", create)

	foo20.Approve(cross(cur), Address(), 100)

	realmBalance := foo20.BalanceOf(Address())

	create()
	uassert.Equal(t, realmBalance+100, foo20.BalanceOf(Address()))
	uassert.Equal(t, int64(0), foo20.Allowance(platform, Address()))
	uassert.Equal(t, int64(100), store.Reserves().Of(fooKey))

	// With fees, the fee is attached in ugnot and the gifts are pulled.
	SetFees(cross(cur), 3, 1)
	foo20.Approve(cross(cur), Address(), 100)
	attachUgnot(5)
	create()
	detachCoins()
	uassert.Equal(t, int64(200), store.Reserves().Of(fooKey))
}

func TestCheckDeposit_OnlyDirectCalls(cur realm, t *testing.T) {
	resetRealm()

	config.openCreation = true

	testing.SetRealm(testing.NewCodeRealm("gno.land/r/demo/proxy"))
	attachUgnot(100)
	uassert.AbortsContains(t, cur, "coo: payment: deposits must be made by a direct MsgCall", func() {
		CreateCampaign(cross(cur), "Gifts", Denom, modeFixed, 100, 2, deadline(), "", "", config.cardLength, config.claimFee)
	})
	// Calls that take no deposit ignore the send of a MsgCall to another realm.
	uassert.AbortsContains(t, cur, "coo: not_found: campaign 1", func() { Close(cross(cur), 1) })
	detachCoins()
}
