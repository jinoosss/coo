// Command vectors prints deterministic ed25519 test vectors for the Coo
// realm filetests (chain id "dev"). Link seeds are sha256("coo-test-<name>").
// The realm path is part of every signed claim: -realm names it (default:
// the repository's realm; scripts/paths.sh set re-signs the tests with it).
//
//	cd contracts/scripts/vectors && go run . [-realm gno.land/r/<ns>/coo]
package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"flag"
	"fmt"
)

const chainID = "dev"

var realm = flag.String("realm", "gno.land/r/nym-pigeon999/rc2/coo", "Coo realm path the claims are signed for")

var addrs = map[string]string{
	"bob":    "g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq",
	"carol":  "g1mny27n0npx8glqd5gphvp7fan0y0ypzs0kzy8f",
	"dave":   "g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh", // alice's dev address, reused as a 3rd recipient
	"keeper": "g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx",
}

func key(name string) ed25519.PrivateKey {
	seed := sha256.Sum256([]byte("coo-test-" + name))

	return ed25519.NewKeyFromSeed(seed[:])
}

func msg(id int, recipient, keeper string) string {
	return fmt.Sprintf("coo:claim:v1|%s|%s|%d|%s|%s", chainID, *realm, id, recipient, keeper)
}

func main() {
	flag.Parse()

	links := []string{"link1", "link2", "link3", "link9"}
	for _, n := range links {
		fmt.Printf("%s pub %s\n", n, hex.EncodeToString(key(n).Public().(ed25519.PublicKey)))
	}
	// sig<Link><Recipient><Keeper>C<campaign>
	for id := 1; id <= 3; id++ {
		for _, l := range links {
			for _, r := range []string{"bob", "carol", "dave"} {
				for _, rel := range []string{"keeper", "self"} {
					relAddr := addrs["keeper"]
					if rel == "self" {
						relAddr = addrs[r]
					}

					sig := ed25519.Sign(key(l), []byte(msg(id, addrs[r], relAddr)))
					fmt.Printf("c%d %s %s %s %s\n", id, l, r, rel, hex.EncodeToString(sig))
				}
			}
		}
	}
}
