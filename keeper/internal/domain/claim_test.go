package domain

import (
	"strings"
	"testing"
)

// Vectors shared with the realm filetests (contracts/scripts/vectors).
const (
	vChain  = "dev"
	vRealm  = "gno.land/r/jinoosss/coo"
	vBob    = "g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq"
	vCarol  = "g1mny27n0npx8glqd5gphvp7fan0y0ypzs0kzy8f"
	vKeeper = "g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx"
	vLink1  = "2e18c3a488268dc655ce7efcfcdd78ef29fd4bcadfe6f5bf741228dac2e19811"
	vSigBob = "92c78b74124fd24773d500cc2b58c317d9ca4f20336068b8806363189668eb8a" +
		"7b2ca154ee11dac7c131344d43d382ac0140cfe8219d74bc8da3200f1d01a201"
)

func TestClaimMessage_MatchesRealm(t *testing.T) {
	got := ClaimMessage(vChain, vRealm, 1, vBob, vKeeper)

	want := "coo:claim:v1|dev|gno.land/r/jinoosss/coo|1|" + vBob + "|" + vKeeper
	if got != want {
		t.Fatalf("got %q want %q", got, want)
	}
}

func TestVerify_RealmVector(t *testing.T) {
	r := ClaimRequest{CampaignID: 1, PubKey: strings.ToUpper(vLink1), Recipient: vBob, Signature: vSigBob}
	if err := r.Normalize(); err != nil {
		t.Fatal(err)
	}

	if !r.Verify(vChain, vRealm, vKeeper) {
		t.Fatal("realm vector must verify")
	}

	for name, mutate := range map[string]func(*ClaimRequest) (chain, keeper string){
		"other recipient": func(c *ClaimRequest) (string, string) {
			c.Recipient = vCarol

			return vChain, vKeeper
		},
		"other keeper": func(*ClaimRequest) (string, string) { return vChain, vCarol },
		"other chain":  func(*ClaimRequest) (string, string) { return "test5", vKeeper },
		"other campaign": func(c *ClaimRequest) (string, string) {
			c.CampaignID = 2

			return vChain, vKeeper
		},
	} {
		c := r

		chain, keeper := mutate(&c)
		if c.Verify(chain, vRealm, keeper) {
			t.Errorf("%s: must not verify", name)
		}
	}
}

func TestNormalize_Rejects(t *testing.T) {
	ok := ClaimRequest{CampaignID: 1, PubKey: vLink1, Recipient: vBob, Signature: vSigBob}

	cases := map[string]func(*ClaimRequest){
		"zero campaign":   func(r *ClaimRequest) { r.CampaignID = 0 },
		"short pubkey":    func(r *ClaimRequest) { r.PubKey = "abcd" },
		"non-hex pubkey":  func(r *ClaimRequest) { r.PubKey = strings.Repeat("z", 64) },
		"short signature": func(r *ClaimRequest) { r.Signature = vSigBob[:126] },
		"bad recipient":   func(r *ClaimRequest) { r.Recipient = "cosmos1xyz" },
		"bad bech32 char": func(r *ClaimRequest) { r.Recipient = "g1" + strings.Repeat("b", 38) },
		// valid charset and length, last character changed: bad checksum
		"bad checksum": func(r *ClaimRequest) {
			r.Recipient = r.Recipient[:39] + map[bool]string{true: "q", false: "p"}[r.Recipient[39] != 'q']
		},
	}
	for name, mutate := range cases {
		r := ok
		mutate(&r)

		if err := r.Normalize(); CodeOf(err) != CodeInvalid {
			t.Errorf("%s: got %v", name, err)
		}
	}

	r := ok
	if err := r.Normalize(); err != nil {
		t.Fatalf("valid request rejected: %v", err)
	}
}

func TestFromRealmPanic(t *testing.T) {
	cases := []struct {
		log  string
		code Code
		ok   bool
	}{
		{"--= Error =--\nData: coo: already_claimed: link was already claimed\nMsg Traces:", CodeAlreadyClaimed, true},
		{`VM call panic: "coo: inactive: campaign is paused"`, CodeInactive, true},
		{"coo: bad_signature: signature does not match", CodeBadSignature, true},
		{"coo: halted", CodeHalted, true},
		{"coo: rate_limited: this shared link took its 300 claims of the hour", CodeRateLimited, true},
		{"coo: payment: attach exactly", CodeChain, true},
		{"insufficient funds", "", false},
	}
	for _, c := range cases {
		e, ok := FromRealmPanic(c.log)
		if ok != c.ok || (ok && e.Code != c.code) {
			t.Errorf("%q: got %v %v", c.log, e, ok)
		}
	}

	if e, _ := FromRealmPanic(`x coo: inactive: campaign is paused" more`); e.Message != "campaign is paused" {
		t.Errorf("message not trimmed: %q", e.Message)
	}

	// The retry time of a full claim window reaches the client.
	e, _ := FromRealmPanic(`VM call panic: "coo: rate_limited: this shared link took its 2 claims of the hour; ` +
		`try again after 1800003600"`)
	if e.Message != "this shared link took its 2 claims of the hour; try again after 1800003600" {
		t.Errorf("rate_limited message: %q", e.Message)
	}
}
