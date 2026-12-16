// Rejection paths of CreateCampaign, AddLinks, Claim, RevokeLink, SetPaused, SetHalted and Close.
// Aborted calls are reverted.

// PKGPATH: gno.land/r/nym-coogift777/coo/z2_rejections/main
package main

import (
	"chain"
	"chain/banker"
	"strings"
	"testing"
	"time"

	"gno.land/p/nt/ufmt/v0"
	"gno.land/r/nym-coogift777/coo"
	"gno.land/r/nym-coogift777/coo/access"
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

func expectAbort(name, substr string, fn func()) {
	r := revive(fn)
	if r == nil {
		panic(name + ": expected an abort")
	}
	s := ufmt.Sprintf("%v", r)
	if !strings.Contains(s, substr) {
		panic(name + ": expected " + substr + ", got " + s)
	}
	println("ok", name)
}

// fund simulates the MsgCall deposit. IssueCoins is not reverted when the
// call aborts, so the realm ends up holding more than its reserves here.
func fund(amount int64) {
	testing.IssueCoins(coo.Address(), chain.Coins{{"ugnot", amount}})
	testing.SetOriginSend(chain.Coins{{"ugnot", amount}})
}

func bal(a address) int64 { return banker.NewReadonlyBanker().GetCoin(a, "ugnot") }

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
	end := time.Now().Unix() + 3600

	testing.SetRealm(testing.NewUserRealm(platform))
	// Claim fees are covered in z1; these flows run without them.
	coo.SetClaimFee(cross(cur), 0)
	coo.SetCardLength(cross(cur), len(card))
	coo.SetFees(cross(cur), 20, 10)
	coo.SetOpenCreation(cross(cur), false)

	testing.SetRealm(testing.NewUserRealm(alice))
	fund(3050)
	expectAbort("create/not-allowlisted", "coo: unauthorized: creator is not allowed", func() {
		coo.CreateCampaign(cross(cur), "Gifts", "ugnot", "fixed", 3000, 3, end, "", "", len(card), 0)
	})

	testing.SetOriginSend(chain.Coins{})

	testing.SetRealm(testing.NewUserRealm(bob))
	expectAbort("admin/non-admin", "coo: unauthorized: admin or governance only", func() { coo.AddCreator(cross(cur), bob) })
	testing.SetRealm(testing.NewUserRealm(platform))
	coo.AddCreator(cross(cur), alice)

	testing.SetRealm(testing.NewUserRealm(alice))
	fund(3000)
	expectAbort("create/wrong-deposit", "coo: payment: attach exactly 3050ugnot", func() {
		coo.CreateCampaign(cross(cur), "Gifts", "ugnot", "fixed", 3000, 3, end, "", "", len(card), 0)
	})
	fund(3050)
	expectAbort("create/zero-claims", "coo: invalid_argument: maxClaims", func() {
		coo.CreateCampaign(cross(cur), "Gifts", "ugnot", "fixed", 3000, 0, end, "", "", len(card), 0)
	})
	expectAbort("create/window", "coo: invalid_argument: claimEnd", func() {
		coo.CreateCampaign(cross(cur), "Gifts", "ugnot", "fixed", 3000, 3, time.Now().Unix()+5, "", "", len(card), 0)
	})
	expectAbort("create/title", "coo: invalid_argument: title", func() {
		coo.CreateCampaign(cross(cur), "  ", "ugnot", "fixed", 3000, 3, end, "", "", len(card), 0)
	})
	expectAbort("create/control-char", "coo: invalid_argument: title must not contain", func() {
		coo.CreateCampaign(cross(cur), "a\nb", "ugnot", "fixed", 3000, 3, end, "", "", len(card), 0)
	})
	id := coo.CreateCampaign(cross(cur), "Gifts", "ugnot", "fixed", 3000, 3, end, "", "", len(card), 0)
	testing.SetOriginSend(chain.Coins{})
	println("created", id)

	testing.SetRealm(testing.NewUserRealm(bob))
	expectAbort("links/not-creator", "coo: unauthorized: only the campaign creator", func() {
		coo.AddLinks(cross(cur), id, cards(link1))
	})
	testing.SetRealm(testing.NewUserRealm(alice))
	expectAbort("links/bad-hex", "coo: invalid_argument: public key is not hex", func() {
		coo.AddLinks(cross(cur), id, cards(strings.Repeat("z", 64)))
	})
	expectAbort("links/no-card", "coo: invalid_argument: links of this campaign are <pubkey>:<card>", func() {
		coo.AddLinks(cross(cur), id, link1)
	})
	expectAbort("links/short-card", "coo: invalid_argument: links of this campaign are <pubkey>:<card> (seal: 48 hex chars, card: 40 chars)", func() {
		coo.AddLinks(cross(cur), id, link1+":QUJD")
	})
	expectAbort("links/duplicate", "coo: invalid_argument: duplicate", func() {
		coo.AddLinks(cross(cur), id, cards(link1+","+link1))
	})
	expectAbort("links/over-max", "coo: invalid_argument: active links would exceed 3", func() {
		coo.AddLinks(cross(cur), id, cards(link1+","+link2+","+link3+","+link9))
	})
	coo.AddLinks(cross(cur), id, cards(link1+","+link2))
	expectAbort("links/already-registered", "coo: invalid_argument: duplicate", func() {
		coo.AddLinks(cross(cur), id, cards(link2))
	})
	coo.AddLinks(cross(cur), id, cards(link3))

	testing.SetRealm(testing.NewUserRealm(keeper))
	expectAbort("claim/unknown-campaign", "coo: not_found: campaign", func() {
		coo.Claim(cross(cur), 99, link1, bob, keeper, "3176dbe140745234952f79703f80170a11536eed987397cafee73d370bdece9e92639b11f84815206dbfa46f2a1b6416b661d81400f7b547d0dd296564dc0400", 0, "")
	})
	expectAbort("claim/unknown-link", "coo: not_found: link", func() {
		coo.Claim(cross(cur), id, link9, bob, keeper, "993a82eebc7bf9685d5c7b174f734150671abbcf6f24682fa04957c66ef3d57887e504bd9c880af8bb6e260164de270f25faf1cb2049cec9a72a4cd1b5152b0d", 0, "")
	})
	expectAbort("claim/redirected-recipient", "coo: bad_signature", func() {
		coo.Claim(cross(cur), id, link1, carol, keeper, "3176dbe140745234952f79703f80170a11536eed987397cafee73d370bdece9e92639b11f84815206dbfa46f2a1b6416b661d81400f7b547d0dd296564dc0400", 0, "")
	})
	expectAbort("claim/redirected-fee", "coo: unauthorized: the signed keeper", func() {
		coo.Claim(cross(cur), id, link1, bob, carol, "3176dbe140745234952f79703f80170a11536eed987397cafee73d370bdece9e92639b11f84815206dbfa46f2a1b6416b661d81400f7b547d0dd296564dc0400", 0, "")
	})
	expectAbort("claim/wrong-link-key", "coo: bad_signature", func() {
		coo.Claim(cross(cur), id, link2, bob, keeper, "3176dbe140745234952f79703f80170a11536eed987397cafee73d370bdece9e92639b11f84815206dbfa46f2a1b6416b661d81400f7b547d0dd296564dc0400", 0, "")
	})
	expectAbort("claim/short-signature", "coo: invalid_argument: signature", func() {
		coo.Claim(cross(cur), id, link1, bob, keeper, "abcd", 0, "")
	})
	coo.Claim(cross(cur), id, link1, bob, keeper, "3176dbe140745234952f79703f80170a11536eed987397cafee73d370bdece9e92639b11f84815206dbfa46f2a1b6416b661d81400f7b547d0dd296564dc0400", 0, "")
	expectAbort("claim/replay", "coo: already_claimed", func() {
		coo.Claim(cross(cur), id, link1, bob, keeper, "3176dbe140745234952f79703f80170a11536eed987397cafee73d370bdece9e92639b11f84815206dbfa46f2a1b6416b661d81400f7b547d0dd296564dc0400", 0, "")
	})

	testing.SetRealm(testing.NewUserRealm(bob))
	expectAbort("revoke/not-creator", "coo: unauthorized", func() { coo.RevokeLink(cross(cur), id, link3) })
	testing.SetRealm(testing.NewUserRealm(alice))
	expectAbort("revoke/claimed", "coo: already_claimed", func() { coo.RevokeLink(cross(cur), id, link1) })
	coo.RevokeLink(cross(cur), id, link3)
	testing.SetRealm(testing.NewUserRealm(keeper))
	expectAbort("claim/revoked", "coo: inactive: link was revoked", func() {
		coo.Claim(cross(cur), id, link3, bob, keeper, "6b6e904b5dd79c6ecda886768493a3d033b555c64de42ac8303ce05c9089eb27853fc603ac28e851a9e90f74bb9bae5d9c2a0cae7476ce490e604b6746386000", 0, "")
	})

	testing.SetRealm(testing.NewUserRealm(bob))
	expectAbort("pause/not-creator", "coo: unauthorized", func() { coo.SetPaused(cross(cur), id, true) })
	testing.SetRealm(testing.NewUserRealm(alice))
	coo.SetPaused(cross(cur), id, true)
	testing.SetRealm(testing.NewUserRealm(carol))
	expectAbort("claim/paused", "coo: inactive: campaign is paused", func() {
		coo.Claim(cross(cur), id, link2, carol, carol, "2e830169f6f0fef7481a7f649b2c20707bdfc3432c2aa71dd79f27fd4d11a2fcaac949ae933a001a89f5a3cf9ddbad67665ded410718bcdd6461b3e723ed3002", 0, "")
	})
	testing.SetRealm(testing.NewUserRealm(alice))
	coo.SetPaused(cross(cur), id, false)

	testing.SetRealm(testing.NewUserRealm(platform))
	coo.SetHalted(cross(cur), true)
	testing.SetRealm(testing.NewUserRealm(carol))
	expectAbort("claim/halted", "coo: halted", func() {
		coo.Claim(cross(cur), id, link2, carol, carol, "2e830169f6f0fef7481a7f649b2c20707bdfc3432c2aa71dd79f27fd4d11a2fcaac949ae933a001a89f5a3cf9ddbad67665ded410718bcdd6461b3e723ed3002", 0, "")
	})
	testing.SetRealm(testing.NewUserRealm(platform))
	coo.SetHalted(cross(cur), false)

	testing.SetRealm(testing.NewUserRealm(bob))
	expectAbort("close/early-non-creator", "coo: unauthorized: only the campaign creator can close", func() { coo.Close(cross(cur), id) })

	// 5s per height: 800 heights = 4000s > the 3600s claim window.
	testing.SkipHeights(800)
	testing.SetRealm(testing.NewUserRealm(carol))
	expectAbort("claim/expired", "coo: inactive: campaign is expired", func() {
		coo.Claim(cross(cur), id, link2, carol, carol, "2e830169f6f0fef7481a7f649b2c20707bdfc3432c2aa71dd79f27fd4d11a2fcaac949ae933a001a89f5a3cf9ddbad67665ded410718bcdd6461b3e723ed3002", 0, "")
	})
	testing.SetRealm(testing.NewUserRealm(alice))
	expectAbort("links/expired", "coo: inactive: campaign is expired", func() { coo.AddLinks(cross(cur), id, cards(link9)) })

	// After expiry only the creator closes still:
	// the campaign stays open, its reserve held for the creator.
	// Closing refunds the gifts; the link storage stays until Purge.
	testing.SetRealm(testing.NewUserRealm(bob))
	expectAbort("close/expired-non-creator", "coo: unauthorized: only the campaign creator can close", func() { coo.Close(cross(cur), id) })

	beforeAlice := bal(alice)
	testing.SetRealm(testing.NewUserRealm(alice))
	println("refund", coo.Close(cross(cur), id), "alice +", bal(alice)-beforeAlice)
	expectAbort("close/twice", "coo: inactive: campaign is already closed", func() { coo.Close(cross(cur), id) })
	println("links kept:", coo.LinkJSON(id, link2) != "")
	println("solvent:", coo.IsSolvent())
}

// Output:
// ok create/not-allowlisted
// ok admin/non-admin
// ok create/wrong-deposit
// ok create/zero-claims
// ok create/window
// ok create/title
// ok create/control-char
// created 1
// ok links/not-creator
// ok links/bad-hex
// ok links/no-card
// ok links/short-card
// ok links/duplicate
// ok links/over-max
// ok links/already-registered
// ok claim/unknown-campaign
// ok claim/unknown-link
// ok claim/redirected-recipient
// ok claim/redirected-fee
// ok claim/wrong-link-key
// ok claim/short-signature
// ok claim/replay
// ok revoke/not-creator
// ok revoke/claimed
// ok claim/revoked
// ok pause/not-creator
// ok claim/paused
// ok claim/halted
// ok close/early-non-creator
// ok claim/expired
// ok links/expired
// ok close/expired-non-creator
// refund 2000 alice + 2000
// ok close/twice
// links kept: true
// solvent: true
