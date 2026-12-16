// GRC20 gifts (foo20) in sealed mode:
// approve -> create (no ugnot due without service fees) -> per-link amounts -> keeper + self claims
// -> expiry -> third-party Close refused -> creator Close and Purge (link storage deleted).

// PKGPATH: gno.land/r/nym-pigeon999/rc2/coo/z4_grc20_sealed/main
package main

import (
	"chain"
	"chain/banker"
	"strings"
	"testing"
	"time"

	"gno.land/p/nym-pigeon999/rc2/coo/linkkey/v0"
	"gno.land/p/nt/ufmt/v0"
	"gno.land/r/demo/defi/foo20"
	"gno.land/r/nym-pigeon999/rc2/coo"
	"gno.land/r/nym-pigeon999/rc2/coo/access"
)

const (
	alice  = address("g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh")
	bob    = address("g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq")
	carol  = address("g1mny27n0npx8glqd5gphvp7fan0y0ypzs0kzy8f")
	keeper = address("g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx")

	link1 = "2e18c3a488268dc655ce7efcfcdd78ef29fd4bcadfe6f5bf741228dac2e19811"
	link2 = "d1c07c74b576746cebd75432777724d532cfb6be8e67330dd411bd69e2d0f244"
	link3 = "5311fb7f99871de80e9a233f983dd060a2695f8c89376c7d3f2ce24f33387fa9"
	link9 = "2a20ee4e7fee58843307d67f90c811c0bae3c1b72b15eac21c044f59969ebf7b"
)

const foo = "gno.land/r/demo/defi/foo20.FOO"

func ugnot(a address) int64 { return banker.NewReadonlyBanker().GetCoin(a, "ugnot") }

func expectAbort(name, substr string, fn func()) {
	r := revive(fn)
	if r == nil {
		panic(name + ": expected an abort")
	}
	if s := ufmt.Sprintf("%v", r); !strings.Contains(s, substr) {
		panic(name + ": expected " + substr + ", got " + s)
	}
	println("ok", name)
}

const card = "QUJDREVG................................" // 40 chars, the shortest card

// cards appends the message card to each comma-separated AddLinks entry.
func cards(entries string) string {
	parts := strings.Split(entries, ",")
	for i := range parts {
		parts[i] += ":" + card
	}
	return strings.Join(parts, ",")
}

// platform is the access admin: the access realm's own address, since
// the test runner loads it without a creator.
var platform = access.Address()

func main(cur realm) {
	testing.SetRealm(testing.NewUserRealm(platform))
	// Claim fees are covered in z1; these flows run without them.
	coo.SetClaimFee(cross(cur), 0)
	coo.AddCreator(cross(cur), alice)
	coo.SetCardLength(cross(cur), len(card))

	testing.SetRealm(testing.NewUserRealm(alice))
	foo20.Faucet(cross(cur))
	end := time.Now().Unix() + 3600

	// No allowance yet: the TransferFrom inside CreateCampaign fails.
	testing.SetOriginSend(chain.Coins{})
	expectAbort("create/no-allowance", "allowance", func() {
		coo.CreateCampaign(cross(cur), "Red envelope", foo, "sealed", 1000, 3, end, "", "", len(card), 0)
	})
	foo20.Approve(cross(cur), coo.Address(), 1000)
	id := coo.CreateCampaign(cross(cur), "Red envelope", foo, "sealed", 1000, 3, end, "", "", len(card), 0)
	testing.SetOriginSend(chain.Coins{})
	println("created", id, "realm FOO", foo20.BalanceOf(coo.Address()), "allowance left", foo20.Allowance(alice, coo.Address()))

	// Amounts are sealed: the realm stores only a commitment + an amount encrypted for the link holder
	// (dummy ciphertext here).
	saltA, saltB, saltC := strings.Repeat("a", 32), strings.Repeat("b", 32), strings.Repeat("c", 32)
	seal := func(pk string, amount int64, salt string) string {
		return pk + ":" + linkkey.SealCommit(id, pk, amount, salt) + "0123456789abcdef"
	}
	expectAbort("links/plain-amount", "links of this campaign are <pubkey>:<seal>:<card>", func() { coo.AddLinks(cross(cur), id, cards(link1+":600")) })
	coo.AddLinks(cross(cur), id, cards(seal(link1, 600, saltA)+","+seal(link2, 399, saltB)))
	// 600 + 399 + 50 > 1000: the realm cannot see sealed amounts,
	// so an overcommitted last link is paid what is left.
	coo.AddLinks(cross(cur), id, cards(seal(link3, 50, saltC)))
	println(coo.LinkJSON(id, link1))

	keeper0 := ugnot(keeper)
	testing.SetRealm(testing.NewUserRealm(keeper))
	sig1 := "dfe0ae2b9bc0e9177e7b4e8074d32009bda385e15459e3c5e7a3960ea4e724262d6240a12cb83fc8b45e68e3f7a623f192fc6bec1396dae82cfee89aff6a2503"
	expectAbort("claim/wrong-amount", "amount does not open the sealed link", func() { coo.Claim(cross(cur), id, link1, bob, keeper, sig1, 601, saltA) })
	expectAbort("claim/wrong-salt", "amount does not open the sealed link", func() { coo.Claim(cross(cur), id, link1, bob, keeper, sig1, 600, saltB) })
	expectAbort("claim/no-salt", "reveal the amount", func() { coo.Claim(cross(cur), id, link1, bob, keeper, sig1, 600, "") })
	println("claim link1:", coo.Claim(cross(cur), id, link1, bob, keeper, sig1, 600, saltA),
		"bob FOO", foo20.BalanceOf(bob), "keeper ugnot +", ugnot(keeper)-keeper0)
	println(coo.LinkJSON(id, link1))

	carol0 := ugnot(carol)
	testing.SetRealm(testing.NewUserRealm(carol))
	println("claim link2:", coo.Claim(cross(cur), id, link2, carol, carol, "b7c2d8f0fb2eaac1cb6fe342b3a21d8c92bed8b00ec0676117a2f1e44ff1443388b22658ef2e815fb5bd0988ed250142919d9d08358aff6fc9a5ac885ebe0506", 399, saltB),
		"carol FOO", foo20.BalanceOf(carol), "carol ugnot +", ugnot(carol)-carol0)
	testing.SetRealm(testing.NewUserRealm(keeper))
	println("claim link3 (sealed 50, 1 left):", coo.Claim(cross(cur), id, link3, bob, keeper, "16370d08ace00883850d4f667d941e77c20ade4de605a23a7643d577009dfbb3a11a2a642453f4141ae920a6950a74abf23ed820a17c95fb934b4bbaa9e5c40a", 50, saltC),
		"bob FOO", foo20.BalanceOf(bob))
	println(coo.TokenInfoJSON(foo, bob))
	println("solvent:", coo.IsSolvent())

	// Expired: bob (not the creator) cannot close it;
	// the creator does, with nothing left to refund.
	testing.SkipHeights(800)
	testing.SetRealm(testing.NewUserRealm(bob))
	expectAbort("close/third-party", "only the campaign creator can close", func() { coo.Close(cross(cur), id) })
	aliceFoo, alice0 := foo20.BalanceOf(alice), ugnot(alice)
	testing.SetRealm(testing.NewUserRealm(alice))
	println("refund", coo.Close(cross(cur), id), "alice FOO +", foo20.BalanceOf(alice)-aliceFoo, "alice ugnot +", ugnot(alice)-alice0)
	println("links kept:", coo.LinkJSON(id, link1) != "")
	// Purging refunds storage deposit to its signer: only the creator may do it.
	testing.SetRealm(testing.NewUserRealm(bob))
	expectAbort("purge/third-party", "only the campaign creator can purge", func() { coo.Purge(cross(cur), id, 0) })
	testing.SetRealm(testing.NewUserRealm(alice))
	println("purged:", coo.Purge(cross(cur), id, 0))
	println("links gone:", coo.LinkJSON(id, link1) == "")
	println(coo.CampaignJSON(id))
	println("solvent:", coo.IsSolvent())
}

// Output:
// ok create/no-allowance
// created 1 realm FOO 1000 allowance left 0
// ok links/plain-amount
// {"pubKey":"2e18c3a488268dc655ce7efcfcdd78ef29fd4bcadfe6f5bf741228dac2e19811","amount":"0","sealed":"a3c07631c1eb96fceffe9ebba7823af40123456789abcdef","claimed":false,"revoked":false,"shared":false,"recipient":"","keeper":"","claimedAt":"0"}
// ok claim/wrong-amount
// ok claim/wrong-salt
// ok claim/no-salt
// claim link1: 600 bob FOO 600 keeper ugnot + 0
// {"pubKey":"2e18c3a488268dc655ce7efcfcdd78ef29fd4bcadfe6f5bf741228dac2e19811","amount":"600","sealed":"a3c07631c1eb96fceffe9ebba7823af40123456789abcdef","claimed":true,"revoked":false,"shared":false,"recipient":"g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq","keeper":"g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx","claimedAt":"1234567890"}
// claim link2: 399 carol FOO 399 carol ugnot + 0
// claim link3 (sealed 50, 1 left): 1 bob FOO 601
// {"asset":"gno.land/r/demo/defi/foo20.FOO","name":"Foo","symbol":"FOO","decimals":4,"balance":"601","allowance":"0"}
// solvent: true
// ok close/third-party
// refund 0 alice FOO + 0 alice ugnot + 0
// links kept: true
// ok purge/third-party
// purged: true
// links gone: true
// {"id":"1","creator":"g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh","title":"Red envelope","asset":"gno.land/r/demo/defi/foo20.FOO","mode":"sealed","options":"","gatekeeper":"","pot":"1000","amountPerClaim":"0","maxClaims":"3","linkCount":"3","revoked":"0","claimed":"3","claimedAmount":"1000","giftReserve":"0","refundedGift":"0","claimFee":"0","feeReserve":"0","refundedFee":"0","windowStart":"0","windowClaims":"0","cardLen":"40","createdAt":"1234567890","claimEnd":"1234571490","closedAt":"1234571890","paused":false,"closed":true,"purged":true,"status":"closed"}
// solvent: true
