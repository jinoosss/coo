// Shared mode: one public link, each recipient once, only the gatekeeper keeper may submit;
// rotating the QR with RevokeLink + AddLinks.

// PKGPATH: gno.land/r/jinoosss/rc4/coo/z5_shared/main
package main

import (
	"chain"
	"chain/banker"
	"strings"
	"testing"
	"time"

	"gno.land/p/nt/ufmt/v0"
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
		coo.Claim(cross(cur), id, link1, carol, carol, "2aa37e35e1ab19f9b98740aaea98325628d3aa4fdbc3a5394d65f286aca26cf3cc3b344b73500ab7c6d6b782d2455a846ca3339f406e633ec566add6641ced0d", 0, "")
	})

	testing.SetRealm(testing.NewUserRealm(keeper))
	b0 := bal(bob)
	coo.Claim(cross(cur), id, link1, bob, keeper, "03362b926b85c74b21c474bbd2ef1f7bbc1326255d2aff7d917711e10bf6e0e4667286e45032c145689801f130b4c57d3591c068b422a9451246a5be5e3a0f09", 0, "")
	println("bob +", bal(bob)-b0, "claimed", coo.HasClaimed(id, bob))
	expectAbort("shared/same-address", "coo: already_claimed: this address already claimed", func() {
		coo.Claim(cross(cur), id, link1, bob, keeper, "03362b926b85c74b21c474bbd2ef1f7bbc1326255d2aff7d917711e10bf6e0e4667286e45032c145689801f130b4c57d3591c068b422a9451246a5be5e3a0f09", 0, "")
	})
	coo.Claim(cross(cur), id, link1, carol, keeper, "3909883708f556af912f031f784e6f5b0ae247c3b8073a1cd0d31a52c02d7eb787250639b06d1ef69738e645839e5d42eb32164bae208e84c1b6034b03e0250a", 0, "")

	// Rotate the public QR: the old key stops working.
	testing.SetRealm(testing.NewUserRealm(platform))
	coo.RevokeLink(cross(cur), id, link1)
	coo.AddLinks(cross(cur), id, cards(link2))
	testing.SetRealm(testing.NewUserRealm(keeper))
	expectAbort("shared/old-qr", "coo: inactive: link was revoked", func() {
		coo.Claim(cross(cur), id, link1, alice, keeper, "9f10a6873b8125d39966fb85f13a475f02a4a692f8d606243ef9e15f87225a77bd13fa520f5b7608f3ee6534be41330b20883160fd2b35a50323abe13c877d03", 0, "")
	})
	coo.Claim(cross(cur), id, link2, alice, keeper, "ac54f39fd6062cde66aba4d1c3d06ee035b009d866dd49c67a9033dae14604c6fb77fbb259d481a5897135d4ed3b6d4d42465510ee4868f2fe206b29250fa900", 0, "")
	expectAbort("shared/all-taken", "coo: already_claimed: all gifts of this shared link are taken", func() {
		coo.Claim(cross(cur), id, link2, bob, keeper, "6a5fc572f3103e655fb3e8876d26b60a0afb35d3224c794977710228bce07205718a7572dc9a766dee3f94d4ba0b971073e7944b259acab8b72d817cce23f204", 0, "")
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
// {"id":"1","creator":"g1r9puegr3vk3f9tfxgh5px0q584nl6mzhl2m7gh","title":"Booth QR","asset":"ugnot","mode":"shared","options":"","gatekeeper":"g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx","pot":"300","amountPerClaim":"100","maxClaims":"3","linkCount":"2","revoked":"1","claimed":"3","claimedAmount":"300","giftReserve":"0","refundedGift":"0","claimFee":"0","feeReserve":"0","refundedFee":"0","windowStart":"1234567890","windowClaims":"3","cardLen":"40","createdAt":"1234567890","claimEnd":"1234571490","closedAt":"0","paused":false,"closed":false,"purged":false,"status":"active"}
// refund 0 purged: true claimed bob after purge: false
// solvent: true
