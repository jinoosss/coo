// Happy path, fixed ugnot gifts with the default claim fee:
// create -> AddLinks (with default-size message cards) -> keeper claim (paid the claim fee)
// -> self claim (no fee) -> creator Close (gift and unpaid fees refunded), then Purge (link storage deleted).
// Signatures come from scripts/vectors (chain "dev").

// PKGPATH: gno.land/r/jinoosss/rc4/coo/z1_claim_flow/main
package main

import (
	"chain"
	"chain/banker"
	"strings"
	"testing"
	"time"

	"gno.land/r/jinoosss/rc4/coo"
	"gno.land/r/jinoosss/rc4/coo/access"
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

func bal(a address) int64 { return banker.NewReadonlyBanker().GetCoin(a, "ugnot") }

var card = strings.Repeat("Q", 400)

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
	coo.AddCreator(cross(cur), alice)
	access.GrantRole(cross(cur), access.RoleKeeper, keeper)

	// alice funds 3 gifts of 1000ugnot and 3 claim fees (no service fees by default).
	fee := coo.DefaultClaimFee
	deposit := 3000 + 3*fee
	testing.SetRealm(testing.NewUserRealm(alice))
	testing.IssueCoins(coo.Address(), chain.Coins{{"ugnot", deposit}})
	testing.SetOriginSend(chain.Coins{{"ugnot", deposit}})
	id := coo.CreateCampaign(cross(cur), "Meetup gifts", "ugnot", "fixed", 3000, 3, time.Now().Unix()+3600, "", "", len(card), fee)
	testing.SetOriginSend(chain.Coins{})
	println("created", id, "links", coo.AddLinks(cross(cur), id, cards(link1+","+link2+","+link3)))

	before := bal(bob)
	beforeKeeper := bal(keeper)
	testing.SetRealm(testing.NewUserRealm(keeper))
	coo.Claim(cross(cur), id, link1, bob, keeper, "03362b926b85c74b21c474bbd2ef1f7bbc1326255d2aff7d917711e10bf6e0e4667286e45032c145689801f130b4c57d3591c068b422a9451246a5be5e3a0f09", 0, "")
	println("bob +", bal(bob)-before, "keeper +", bal(keeper)-beforeKeeper)
	println("card deleted by the claim:", coo.LinkCard(id, link1) == "")

	beforeCarol := bal(carol)
	testing.SetRealm(testing.NewUserRealm(carol))
	coo.Claim(cross(cur), id, link2, carol, carol, "8b873567e5bd3ed9e9a5a5fb491cb11cde42a2c15a0b8b7d311c7e6fdd502823bfa20b44af604cb8c9452b99b41ab6bae02d9ab1231036163756843e0e0c2a0d", 0, "")
	println("carol +", bal(carol)-beforeCarol)

	println(coo.LinkJSON(id, link1))
	println(coo.CampaignJSON(id))

	beforeAlice := bal(alice)
	testing.SetRealm(testing.NewUserRealm(alice))
	refund := coo.Close(cross(cur), id)
	println("refund", refund, "alice +", bal(alice)-beforeAlice)
	println("link kept until purge:", coo.LinkJSON(id, link1) != "")
	println("purged:", coo.Purge(cross(cur), id, 0))
	println("link after purge:", coo.LinkJSON(id, link1) == "")
	println("solvent:", coo.IsSolvent())
}

// Output:
// created 1 links 3
// bob + 1000 keeper + 50000
// card deleted by the claim: true
// carol + 1000
// {"pubKey":"2e18c3a488268dc655ce7efcfcdd78ef29fd4bcadfe6f5bf741228dac2e19811","amount":"1000","sealed":"","claimed":true,"revoked":false,"shared":false,"recipient":"g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq","keeper":"g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx","claimedAt":"1234567890"}
// {"id":"1","creator":"g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh","title":"Meetup gifts","asset":"ugnot","mode":"fixed","options":"","gatekeeper":"","pot":"3000","amountPerClaim":"1000","maxClaims":"3","linkCount":"3","revoked":"0","claimed":"2","claimedAmount":"2000","giftReserve":"1000","refundedGift":"0","claimFee":"50000","feeReserve":"100000","refundedFee":"0","windowStart":"0","windowClaims":"0","cardLen":"400","createdAt":"1234567890","claimEnd":"1234571490","closedAt":"0","paused":false,"closed":false,"purged":false,"status":"active"}
// refund 1000 alice + 101000
// link kept until purge: true
// purged: true
// link after purge: true
// solvent: true
