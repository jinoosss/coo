// Happy path, fixed ugnot gifts:
// create -> AddLinks (with default-size message cards) -> keeper claim (the card is deleted)
// -> self claim -> creator Close (refund), then Purge (link storage deleted).
// Signatures come from scripts/vectors (chain "dev").

// PKGPATH: gno.land/r/jinoosss/coo/z1_claim_flow/main
package main

import (
	"chain"
	"chain/banker"
	"strings"
	"testing"
	"time"

	"gno.land/r/jinoosss/coo"
	"gno.land/r/jinoosss/coo/access"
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

var card = strings.Repeat("Q", 852)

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

	// alice funds 3 gifts of 1000ugnot (no service fees by default).
	testing.SetRealm(testing.NewUserRealm(alice))
	testing.IssueCoins(coo.Address(), chain.Coins{{"ugnot", 3000}})
	testing.SetOriginSend(chain.Coins{{"ugnot", 3000}})
	id := coo.CreateCampaign(cross(cur), "Meetup gifts", "ugnot", "fixed", 3000, 3, time.Now().Unix()+3600, "", "", len(card))
	testing.SetOriginSend(chain.Coins{})
	println("created", id, "links", coo.AddLinks(cross(cur), id, cards(link1+","+link2+","+link3)))

	before := bal(bob)
	beforeKeeper := bal(keeper)
	testing.SetRealm(testing.NewUserRealm(keeper))
	coo.Claim(cross(cur), id, link1, bob, keeper, "92c78b74124fd24773d500cc2b58c317d9ca4f20336068b8806363189668eb8a7b2ca154ee11dac7c131344d43d382ac0140cfe8219d74bc8da3200f1d01a201", 0, "")
	println("bob +", bal(bob)-before, "keeper +", bal(keeper)-beforeKeeper)
	println("card gone:", coo.LinkCard(id, link1) == "", "card kept:", coo.LinkCard(id, link3) == card)

	beforeCarol := bal(carol)
	testing.SetRealm(testing.NewUserRealm(carol))
	coo.Claim(cross(cur), id, link2, carol, carol, "5b3b9fcf2db667502b5af7210575fc43d3751e8c782cbf7ac9541200bc7c399750f4ab9c3a5eaea07206c30faf094287b8dbd559ea57ce5415d7f847ee7d0e04", 0, "")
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
// bob + 1000 keeper + 0
// card gone: true card kept: true
// carol + 1000
// {"pubKey":"2e18c3a488268dc655ce7efcfcdd78ef29fd4bcadfe6f5bf741228dac2e19811","amount":"1000","sealed":"","claimed":true,"revoked":false,"shared":false,"recipient":"g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq","keeper":"g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx","claimedAt":"1234567890"}
// {"id":"1","creator":"g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh","title":"Meetup gifts","asset":"ugnot","mode":"fixed","options":"","gatekeeper":"","pot":"3000","amountPerClaim":"1000","maxClaims":"3","linkCount":"3","revoked":"0","claimed":"2","claimedAmount":"2000","giftReserve":"1000","refundedGift":"0","cardLen":"852","createdAt":"1234567890","claimEnd":"1234571490","closedAt":"0","paused":false,"closed":false,"purged":false,"status":"active"}
// refund 1000 alice + 1000
// link kept until purge: true
// purged: true
// link after purge: true
// solvent: true
