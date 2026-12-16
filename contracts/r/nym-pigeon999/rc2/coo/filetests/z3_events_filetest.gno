// Events of create -> AddLinks -> Claim -> TopUp -> Extend -> RevokeLink ->
// pause -> Close (indexers and the keeper rely on names and attributes).

// PKGPATH: gno.land/r/nym-pigeon999/rc2/coo/z3_events/main
package main

import (
	"chain"
	"strings"
	"testing"
	"time"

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
	coo.SetFees(cross(cur), 5, 1)
	// 2 gifts + service fee 5 + 2*1 (sent on to the treasury).
	testing.IssueCoins(coo.Address(), chain.Coins{{"ugnot", 2007}})
	testing.SetOriginSend(chain.Coins{{"ugnot", 2007}})
	id := coo.CreateCampaign(cross(cur), "Events", "ugnot", "fixed", 2000, 2, time.Now().Unix()+3600, "", "pin", len(card), 0)
	testing.SetOriginSend(chain.Coins{})
	coo.AddLinks(cross(cur), id, cards(link1+","+link2))

	testing.SetRealm(testing.NewUserRealm(keeper))
	coo.Claim(cross(cur), id, link1, bob, keeper, "dfe0ae2b9bc0e9177e7b4e8074d32009bda385e15459e3c5e7a3960ea4e724262d6240a12cb83fc8b45e68e3f7a623f192fc6bec1396dae82cfee89aff6a2503", 0, "")

	testing.SetRealm(testing.NewUserRealm(platform))
	testing.IssueCoins(coo.Address(), chain.Coins{{"ugnot", 1001}})
	testing.SetOriginSend(chain.Coins{{"ugnot", 1001}})
	coo.TopUp(cross(cur), id, 1, 1000)
	testing.SetOriginSend(chain.Coins{})
	coo.Extend(cross(cur), id, time.Now().Unix()+7200)
	coo.RevokeLink(cross(cur), id, link2)
	coo.SetPaused(cross(cur), id, true)
	coo.Close(cross(cur), id)
	coo.Purge(cross(cur), id, 0)
}

// Events:
// [
//   {
//     "type": "ConfigChanged",
//     "attrs": [
//       {
//         "key": "halted",
//         "value": "false"
//       },
//       {
//         "key": "openCreation",
//         "value": "true"
//       },
//       {
//         "key": "campaignFee",
//         "value": "0"
//       },
//       {
//         "key": "linkFee",
//         "value": "0"
//       },
//       {
//         "key": "cardLen",
//         "value": "400"
//       },
//       {
//         "key": "claimFee",
//         "value": "0"
//       },
//       {
//         "key": "sharedClaimsPerHour",
//         "value": "300"
//       },
//       {
//         "key": "feeCollector",
//         "value": "g19yf2nptml5ngl883mppnwsxnvhhw6508trxqet"
//       }
//     ],
//     "pkg_path": "gno.land/r/nym-pigeon999/rc2/coo"
//   },
//   {
//     "type": "ConfigChanged",
//     "attrs": [
//       {
//         "key": "halted",
//         "value": "false"
//       },
//       {
//         "key": "openCreation",
//         "value": "true"
//       },
//       {
//         "key": "campaignFee",
//         "value": "0"
//       },
//       {
//         "key": "linkFee",
//         "value": "0"
//       },
//       {
//         "key": "cardLen",
//         "value": "40"
//       },
//       {
//         "key": "claimFee",
//         "value": "0"
//       },
//       {
//         "key": "sharedClaimsPerHour",
//         "value": "300"
//       },
//       {
//         "key": "feeCollector",
//         "value": "g19yf2nptml5ngl883mppnwsxnvhhw6508trxqet"
//       }
//     ],
//     "pkg_path": "gno.land/r/nym-pigeon999/rc2/coo"
//   },
//   {
//     "type": "ConfigChanged",
//     "attrs": [
//       {
//         "key": "halted",
//         "value": "false"
//       },
//       {
//         "key": "openCreation",
//         "value": "true"
//       },
//       {
//         "key": "campaignFee",
//         "value": "5"
//       },
//       {
//         "key": "linkFee",
//         "value": "1"
//       },
//       {
//         "key": "cardLen",
//         "value": "40"
//       },
//       {
//         "key": "claimFee",
//         "value": "0"
//       },
//       {
//         "key": "sharedClaimsPerHour",
//         "value": "300"
//       },
//       {
//         "key": "feeCollector",
//         "value": "g19yf2nptml5ngl883mppnwsxnvhhw6508trxqet"
//       }
//     ],
//     "pkg_path": "gno.land/r/nym-pigeon999/rc2/coo"
//   },
//   {
//     "type": "CampaignCreated",
//     "attrs": [
//       {
//         "key": "campaignId",
//         "value": "1"
//       },
//       {
//         "key": "creator",
//         "value": "g1vkvdd29jtns8vcfca30fzefy2mnrvn007f7jzr"
//       },
//       {
//         "key": "asset",
//         "value": "ugnot"
//       },
//       {
//         "key": "mode",
//         "value": "fixed"
//       },
//       {
//         "key": "pot",
//         "value": "2000"
//       },
//       {
//         "key": "amountPerClaim",
//         "value": "1000"
//       },
//       {
//         "key": "maxClaims",
//         "value": "2"
//       },
//       {
//         "key": "claimEnd",
//         "value": "1234571490"
//       },
//       {
//         "key": "gatekeeper",
//         "value": ""
//       },
//       {
//         "key": "cardLen",
//         "value": "40"
//       },
//       {
//         "key": "claimFee",
//         "value": "0"
//       },
//       {
//         "key": "serviceFee",
//         "value": "7"
//       }
//     ],
//     "pkg_path": "gno.land/r/nym-pigeon999/rc2/coo"
//   },
//   {
//     "type": "LinksAdded",
//     "attrs": [
//       {
//         "key": "campaignId",
//         "value": "1"
//       },
//       {
//         "key": "added",
//         "value": "2"
//       },
//       {
//         "key": "linkCount",
//         "value": "2"
//       }
//     ],
//     "pkg_path": "gno.land/r/nym-pigeon999/rc2/coo"
//   },
//   {
//     "type": "Claimed",
//     "attrs": [
//       {
//         "key": "campaignId",
//         "value": "1"
//       },
//       {
//         "key": "pubKey",
//         "value": "2e18c3a488268dc655ce7efcfcdd78ef29fd4bcadfe6f5bf741228dac2e19811"
//       },
//       {
//         "key": "asset",
//         "value": "ugnot"
//       },
//       {
//         "key": "recipient",
//         "value": "g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq"
//       },
//       {
//         "key": "keeper",
//         "value": "g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx"
//       },
//       {
//         "key": "amount",
//         "value": "1000"
//       },
//       {
//         "key": "claimed",
//         "value": "1"
//       },
//       {
//         "key": "maxClaims",
//         "value": "2"
//       },
//       {
//         "key": "shortfall",
//         "value": "0"
//       },
//       {
//         "key": "claimFee",
//         "value": "0"
//       },
//       {
//         "key": "card",
//         "value": "QUJDREVG................................"
//       }
//     ],
//     "pkg_path": "gno.land/r/nym-pigeon999/rc2/coo"
//   },
//   {
//     "type": "CampaignToppedUp",
//     "attrs": [
//       {
//         "key": "campaignId",
//         "value": "1"
//       },
//       {
//         "key": "addClaims",
//         "value": "1"
//       },
//       {
//         "key": "addPot",
//         "value": "1000"
//       },
//       {
//         "key": "maxClaims",
//         "value": "3"
//       },
//       {
//         "key": "pot",
//         "value": "3000"
//       },
//       {
//         "key": "serviceFee",
//         "value": "1"
//       }
//     ],
//     "pkg_path": "gno.land/r/nym-pigeon999/rc2/coo"
//   },
//   {
//     "type": "CampaignExtended",
//     "attrs": [
//       {
//         "key": "campaignId",
//         "value": "1"
//       },
//       {
//         "key": "claimEnd",
//         "value": "1234575090"
//       }
//     ],
//     "pkg_path": "gno.land/r/nym-pigeon999/rc2/coo"
//   },
//   {
//     "type": "LinkRevoked",
//     "attrs": [
//       {
//         "key": "campaignId",
//         "value": "1"
//       },
//       {
//         "key": "pubKey",
//         "value": "d1c07c74b576746cebd75432777724d532cfb6be8e67330dd411bd69e2d0f244"
//       },
//       {
//         "key": "revoked",
//         "value": "1"
//       }
//     ],
//     "pkg_path": "gno.land/r/nym-pigeon999/rc2/coo"
//   },
//   {
//     "type": "CampaignPaused",
//     "attrs": [
//       {
//         "key": "campaignId",
//         "value": "1"
//       },
//       {
//         "key": "paused",
//         "value": "true"
//       }
//     ],
//     "pkg_path": "gno.land/r/nym-pigeon999/rc2/coo"
//   },
//   {
//     "type": "CampaignClosed",
//     "attrs": [
//       {
//         "key": "campaignId",
//         "value": "1"
//       },
//       {
//         "key": "closedBy",
//         "value": "g1vkvdd29jtns8vcfca30fzefy2mnrvn007f7jzr"
//       },
//       {
//         "key": "refundedGift",
//         "value": "2000"
//       },
//       {
//         "key": "refundedFee",
//         "value": "0"
//       },
//       {
//         "key": "claimed",
//         "value": "1"
//       }
//     ],
//     "pkg_path": "gno.land/r/nym-pigeon999/rc2/coo"
//   },
//   {
//     "type": "CampaignPurged",
//     "attrs": [
//       {
//         "key": "campaignId",
//         "value": "1"
//       },
//       {
//         "key": "purgedBy",
//         "value": "g1vkvdd29jtns8vcfca30fzefy2mnrvn007f7jzr"
//       },
//       {
//         "key": "deleted",
//         "value": "1"
//       },
//       {
//         "key": "done",
//         "value": "true"
//       }
//     ],
//     "pkg_path": "gno.land/r/nym-pigeon999/rc2/coo"
//   }
// ]
