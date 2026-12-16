// Shared mode: one public link, each recipient once, only the gatekeeper keeper may submit;
// rotating the QR with RevokeLink + AddLinks.

// PKGPATH: gno.land/r/nym-coogift777/coo/z5_shared/main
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

func bal(a address) int64 { return banker.NewReadonlyBanker().GetCoin(a, "ugnot") }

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
	coo.SetCardLength(cross(cur), len(card))
	// Only a registered keeper can gatekeep a shared campaign.
	expectAbort("shared/unregistered-gatekeeper", "is not a registered keeper", func() {
		testing.SetOriginSend(chain.Coins{{"ugnot", 300}})
		coo.CreateCampaign(cross(cur), "Booth QR", "ugnot", "shared", 300, 3, time.Now().Unix()+3600, keeper, "", len(card), 0)
	})
	testing.SetOriginSend(chain.Coins{})
	// The keeper role comes from the access realm; the URL listing from coo.
	access.GrantRole(cross(cur), access.RoleKeeper, keeper)
	coo.RegisterKeeper(cross(cur), keeper, "https://keeper.example")
	testing.IssueCoins(coo.Address(), chain.Coins{{"ugnot", 300}})
	testing.SetOriginSend(chain.Coins{{"ugnot", 300}})
	id := coo.CreateCampaign(cross(cur), "Booth QR", "ugnot", "shared", 300, 3, time.Now().Unix()+3600, keeper, "", len(card), 0)
	testing.SetOriginSend(chain.Coins{})
	coo.AddLinks(cross(cur), id, cards(link1))

	testing.SetRealm(testing.NewUserRealm(carol))
	expectAbort("shared/not-gatekeeper", "coo: unauthorized: shared links are claimed through the campaign gatekeeper", func() {
		coo.Claim(cross(cur), id, link1, carol, carol, "bcac92be1dc5cdf3158414f5e3017ee8b3b526d7aa6bfca786bad4a66ac157a3d6e74aad8b7bb155260ab3de5585259d9fb53e66ae3721a83a964a5660a60f07", 0, "")
	})

	testing.SetRealm(testing.NewUserRealm(keeper))
	b0 := bal(bob)
	coo.Claim(cross(cur), id, link1, bob, keeper, "3176dbe140745234952f79703f80170a11536eed987397cafee73d370bdece9e92639b11f84815206dbfa46f2a1b6416b661d81400f7b547d0dd296564dc0400", 0, "")
	println("bob +", bal(bob)-b0, "claimed", coo.HasClaimed(id, bob))
	expectAbort("shared/same-address", "coo: already_claimed: this address already claimed", func() {
		coo.Claim(cross(cur), id, link1, bob, keeper, "3176dbe140745234952f79703f80170a11536eed987397cafee73d370bdece9e92639b11f84815206dbfa46f2a1b6416b661d81400f7b547d0dd296564dc0400", 0, "")
	})
	coo.Claim(cross(cur), id, link1, carol, keeper, "ac3e1df2b984cfeaa54a3574e7cd63574e0906722d3cd414b171fbcb1711061a3452dec49ccac1ceae63b0f889a5be95d6ee1f9c96e8b613c24c3b7abf5aa500", 0, "")

	// Rotate the public QR: the old key stops working.
	testing.SetRealm(testing.NewUserRealm(platform))
	coo.RevokeLink(cross(cur), id, link1)
	coo.AddLinks(cross(cur), id, cards(link2))
	testing.SetRealm(testing.NewUserRealm(keeper))
	expectAbort("shared/old-qr", "coo: inactive: link was revoked", func() {
		coo.Claim(cross(cur), id, link1, alice, keeper, "b54e186f04e2ba316eb36c5136131b01634d0c49ba23cf4a830aa52efbf6013ddb0f0595cbfdfc3699214fe71d15049e36e405c3462a4ff775230147b7d25606", 0, "")
	})
	coo.Claim(cross(cur), id, link2, alice, keeper, "527d6afeefb330a4d4ee9b4c84cc72a7b46308403478bbee4871ff02ba20137b87446960420f42f815249ba2888a913adef275ab564e5cfb2a54c745f4c90b05", 0, "")
	expectAbort("shared/all-taken", "coo: already_claimed: all gifts of this shared link are taken", func() {
		coo.Claim(cross(cur), id, link2, bob, keeper, "5aa8f699b378bdeaddf0ee85f868f9b9dd8fdcdcf3a113cc05eef840bc7a2e86857c190ee425c97f4fbf90c4f1f7fd8ad94ca07cf8bf07caedb056cdd171bc01", 0, "")
	})
	println(coo.LinkJSON(id, link2))
	println("shared card kept:", coo.LinkCard(id, link2) == card, "old card gone:", coo.LinkCard(id, link1) == "")
	println(coo.CampaignJSON(id))

	testing.SetRealm(testing.NewUserRealm(platform))
	println("refund", coo.Close(cross(cur), id), "purged:", coo.Purge(cross(cur), id, 0), "claimed bob after purge:", coo.HasClaimed(id, bob))
	println("solvent:", coo.IsSolvent())
}

// Output:
// ok shared/unregistered-gatekeeper
// ok shared/not-gatekeeper
// bob + 100 claimed true
// ok shared/same-address
// ok shared/old-qr
// ok shared/all-taken
// {"pubKey":"d1c07c74b576746cebd75432777724d532cfb6be8e67330dd411bd69e2d0f244","amount":"100","sealed":"","claimed":false,"revoked":false,"shared":true,"recipient":"","keeper":"","claimedAt":"0"}
// shared card kept: true old card gone: true
// {"id":"1","creator":"g1zufsgnv9s7mkqupq8ydyd5re4y3s6damqekg7z","title":"Booth QR","asset":"ugnot","mode":"shared","options":"","gatekeeper":"g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx","pot":"300","amountPerClaim":"100","maxClaims":"3","linkCount":"2","revoked":"1","claimed":"3","claimedAmount":"300","giftReserve":"0","refundedGift":"0","claimFee":"0","feeReserve":"0","refundedFee":"0","windowStart":"1234567890","windowClaims":"3","cardLen":"40","createdAt":"1234567890","claimEnd":"1234571490","closedAt":"0","paused":false,"closed":false,"purged":false,"status":"active"}
// refund 0 purged: true claimed bob after purge: false
// solvent: true
