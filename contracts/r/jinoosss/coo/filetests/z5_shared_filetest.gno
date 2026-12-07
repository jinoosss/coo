// Shared mode: one public link, each recipient once, only the gatekeeper keeper may submit;
// rotating the QR with RevokeLink + AddLinks.

// PKGPATH: gno.land/r/jinoosss/coo/z5_shared/main
package main

import (
	"chain"
	"chain/banker"
	"strings"
	"testing"
	"time"

	"gno.land/p/nt/ufmt/v0"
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
		coo.Claim(cross(cur), id, link1, carol, carol, "e78eddb84db652636ba3a8d72ab8fc4f862bde3c976ef1deb3405634f56a5f5c9b63985804f520776719fde249a8484384f29c4f5bf6f9dbc2f8b8c83513e500", 0, "")
	})

	testing.SetRealm(testing.NewUserRealm(keeper))
	b0 := bal(bob)
	coo.Claim(cross(cur), id, link1, bob, keeper, "92c78b74124fd24773d500cc2b58c317d9ca4f20336068b8806363189668eb8a7b2ca154ee11dac7c131344d43d382ac0140cfe8219d74bc8da3200f1d01a201", 0, "")
	println("bob +", bal(bob)-b0, "claimed", coo.HasClaimed(id, bob))
	expectAbort("shared/same-address", "coo: already_claimed: this address already claimed", func() {
		coo.Claim(cross(cur), id, link1, bob, keeper, "92c78b74124fd24773d500cc2b58c317d9ca4f20336068b8806363189668eb8a7b2ca154ee11dac7c131344d43d382ac0140cfe8219d74bc8da3200f1d01a201", 0, "")
	})
	coo.Claim(cross(cur), id, link1, carol, keeper, "d1d2a010218a49952d997da55047b5b96d0e9bec9d00ec8f97e7ffae0e2630ec104ad64f5db961b4cb96fdba396c9ff4b24b3ea9c96935c72f26458ff4471d03", 0, "")

	// Rotate the public QR: the old key stops working.
	testing.SetRealm(testing.NewUserRealm(platform))
	coo.RevokeLink(cross(cur), id, link1)
	coo.AddLinks(cross(cur), id, cards(link2))
	testing.SetRealm(testing.NewUserRealm(keeper))
	expectAbort("shared/old-qr", "coo: inactive: link was revoked", func() {
		coo.Claim(cross(cur), id, link1, alice, keeper, "f1b554ee8923e2e3e887d1d9596a7d198eb53e55a65634b13c89e6b4a9e55111a04c829d0277659dc4e9364dfe4eb66ed2ee4e3990cf0df5fb84db23afcff900", 0, "")
	})
	coo.Claim(cross(cur), id, link2, alice, keeper, "9594c825f2fa9d23994cc8e8ee432ab4003c96f2c1ea7b30bf7a65ce868cd7ad3688d7d51ca9a17ac07eefddd76076a2f1b80b636e1814e638c02daec582d80a", 0, "")
	expectAbort("shared/all-taken", "coo: already_claimed: all gifts of this shared link are taken", func() {
		coo.Claim(cross(cur), id, link2, bob, keeper, "6591dc8f16af54e5071c8ff839a34997b611c600a18944a45dff7a074263d511236e476e3584d9acd17a4a863e0c70d7cfa0d21e57c15de4a03bde62930a170c", 0, "")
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
// {"id":"1","creator":"g1ne9pc6zqcsryzjksuq4qys6cx4aqdzzknatwm8","title":"Booth QR","asset":"ugnot","mode":"shared","options":"","gatekeeper":"g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx","pot":"300","amountPerClaim":"100","maxClaims":"3","linkCount":"2","revoked":"1","claimed":"3","claimedAmount":"300","giftReserve":"0","refundedGift":"0","claimFee":"0","feeReserve":"0","refundedFee":"0","windowStart":"1234567890","windowClaims":"3","cardLen":"40","createdAt":"1234567890","claimEnd":"1234571490","closedAt":"0","paused":false,"closed":false,"purged":false,"status":"active"}
// refund 0 purged: true claimed bob after purge: false
// solvent: true
