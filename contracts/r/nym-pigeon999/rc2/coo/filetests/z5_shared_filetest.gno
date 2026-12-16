// Shared mode: one public link, each recipient once, only the gatekeeper keeper may submit;
// rotating the QR with RevokeLink + AddLinks.

// PKGPATH: gno.land/r/nym-pigeon999/rc2/coo/z5_shared/main
package main

import (
	"chain"
	"chain/banker"
	"strings"
	"testing"
	"time"

	"gno.land/p/nt/ufmt/v0"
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
		coo.Claim(cross(cur), id, link1, carol, carol, "e77cf86b8a6cc4bdcadb4391a83a1c6597ad5d99d5f17b2d6b457326249fdd1beaad930a2a2eeb022344d03f50ee5615379d9d5986d4ce0e32956610e5968c05", 0, "")
	})

	testing.SetRealm(testing.NewUserRealm(keeper))
	b0 := bal(bob)
	coo.Claim(cross(cur), id, link1, bob, keeper, "dfe0ae2b9bc0e9177e7b4e8074d32009bda385e15459e3c5e7a3960ea4e724262d6240a12cb83fc8b45e68e3f7a623f192fc6bec1396dae82cfee89aff6a2503", 0, "")
	println("bob +", bal(bob)-b0, "claimed", coo.HasClaimed(id, bob))
	expectAbort("shared/same-address", "coo: already_claimed: this address already claimed", func() {
		coo.Claim(cross(cur), id, link1, bob, keeper, "dfe0ae2b9bc0e9177e7b4e8074d32009bda385e15459e3c5e7a3960ea4e724262d6240a12cb83fc8b45e68e3f7a623f192fc6bec1396dae82cfee89aff6a2503", 0, "")
	})
	coo.Claim(cross(cur), id, link1, carol, keeper, "241c26592bffc7f303ba65ef52c71f1def475951e7b63ab7790989628425becb9e0b503664a2679d6cadc353a120f362b71e1542cc5516b76153a28017dc990d", 0, "")

	// Rotate the public QR: the old key stops working.
	testing.SetRealm(testing.NewUserRealm(platform))
	coo.RevokeLink(cross(cur), id, link1)
	coo.AddLinks(cross(cur), id, cards(link2))
	testing.SetRealm(testing.NewUserRealm(keeper))
	expectAbort("shared/old-qr", "coo: inactive: link was revoked", func() {
		coo.Claim(cross(cur), id, link1, alice, keeper, "db4276c0cfd481d33c9c81716fa90b1dee4060423f963bcb44f4b38e3c1639414b95be18ec9c91a0f5bff4422c36ce59d5cc33d1dae94218473d10dba1469e0c", 0, "")
	})
	coo.Claim(cross(cur), id, link2, alice, keeper, "486099d3b06ffb884a1eb0817ba5ef7303cd35d4c73cd0860c6a39209824bc3cd0c8200112d73c6512c3382ecd56f337c352bf2068f24e9b076ff8d73c200a08", 0, "")
	expectAbort("shared/all-taken", "coo: already_claimed: all gifts of this shared link are taken", func() {
		coo.Claim(cross(cur), id, link2, bob, keeper, "58bb5493f86e2da2f7e6e488b3a0221ed181a0a3ce9383068b1e3f890ea54991c76b9e32e5e665983106dcd82cbbc3d8217591a6d9e59c14f8375d3dbe041c06", 0, "")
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
// {"id":"1","creator":"g1vkvdd29jtns8vcfca30fzefy2mnrvn007f7jzr","title":"Booth QR","asset":"ugnot","mode":"shared","options":"","gatekeeper":"g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx","pot":"300","amountPerClaim":"100","maxClaims":"3","linkCount":"2","revoked":"1","claimed":"3","claimedAmount":"300","giftReserve":"0","refundedGift":"0","claimFee":"0","feeReserve":"0","refundedFee":"0","windowStart":"1234567890","windowClaims":"3","cardLen":"40","createdAt":"1234567890","claimEnd":"1234571490","closedAt":"0","paused":false,"closed":false,"purged":false,"status":"active"}
// refund 0 purged: true claimed bob after purge: false
// solvent: true
