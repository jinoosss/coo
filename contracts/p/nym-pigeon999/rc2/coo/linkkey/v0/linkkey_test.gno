package linkkey

import (
	"strings"
	"testing"

	"gno.land/p/nym-pigeon999/rc2/coo/fault/v0"
	"gno.land/p/nt/uassert/v0"
)

const (
	// testPublicKey is the ed25519 public key of the test link key,
	// whose seed is sha256("coo linkkey test seed").
	testPublicKey = "91e101a0010247d71093a7ef07d1c0fb2f7ec41f7fbafaddb672bd0dff144e15"
	// otherPublicKey is the ed25519 public key of the all-zero seed.
	otherPublicKey = "3b6a27bcceb6a42d62a3a8d02a6f0d73653215771de243a63ac048a18b59da29"

	testChainID   = "test-chain"
	// testRealmPath is a fixture, not this repository's realm: the message
	// and signature below stay the same whatever namespace the code is under.
	testRealmPath = "gno.land/r/example/coo"
	testRecipient = address("g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh")
	testKeeper    = address("g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq")
	// testMessage is ClaimMessage(testChainID, testRealmPath, 7, testRecipient, testKeeper).
	testMessage = "coo:claim:v1|test-chain|gno.land/r/example/coo|7|" +
		"g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh|g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq"
	// testSignature is the test link key's signature over testMessage,
	// computed off chain with Go's crypto/ed25519.
	testSignature = "37b54f70b063c470a475aae2dc76cc8172df0bb3efa318639b7abdb1d3ecf780" +
		"5722058c74ca16a3efb053070da9e215719c3a98039375e6e4f2c5585dec1c02"
)

// assertCodedError fails unless err is a *fault.Error with code and a detail containing detail.
func assertCodedError(t *testing.T, err error, code, detail string) {
	t.Helper()

	if err == nil {
		t.Fatalf("expected a %s error, got nil", code)
	}

	coded, ok := err.(*fault.Error)
	if !ok {
		t.Fatalf("expected *fault.Error, got %q", err.Error())
	}

	if coded.Code != code || !strings.Contains(coded.Detail, detail) {
		t.Fatalf("got %q, want %s: ...%s...", err.Error(), code, detail)
	}
}

func TestLengths(t *testing.T) {
	uassert.Equal(t, 64, PublicKeyLength)
	uassert.Equal(t, 128, SignatureLength)
	uassert.Equal(t, PublicKeyLength, len(testPublicKey))
	uassert.Equal(t, SignatureLength, len(testSignature))
}

func TestIsLowerHex(t *testing.T) {
	for _, text := range []string{"", "0", "9", "a", "f", "0123456789abcdef", "deadbeef"} {
		uassert.True(t, IsLowerHex(text), "lowercase hex: "+text)
	}

	for _, text := range []string{"A", "F", "g", "G", "/", ":", "`", " ", "0x", "ab ", " ab", "é", "abcdeF"} {
		uassert.False(t, IsLowerHex(text), "not lowercase hex: "+text)
	}
}

func TestNormalizePublicKey_Valid(t *testing.T) {
	publicKey, err := NormalizePublicKey(testPublicKey)
	uassert.NoError(t, err)
	uassert.Equal(t, testPublicKey, publicKey)

	publicKey, err = NormalizePublicKey("  " + strings.ToUpper(testPublicKey) + "\n\t")
	uassert.NoError(t, err, "spaces and uppercase digits are normalized")
	uassert.Equal(t, testPublicKey, publicKey)

	publicKey, err = NormalizePublicKey(strings.Repeat("0", PublicKeyLength))
	uassert.NoError(t, err)
	uassert.Equal(t, strings.Repeat("0", PublicKeyLength), publicKey)
}

func TestNormalizePublicKey_Length(t *testing.T) {
	for _, text := range []string{
		"",
		"   ",
		"a",
		testPublicKey[:PublicKeyLength-1],
		testPublicKey + "0",
		testPublicKey + testPublicKey,
	} {
		publicKey, err := NormalizePublicKey(text)
		assertCodedError(t, err, fault.CodeInvalidArgument, "public key must be 64 hex chars")
		uassert.Equal(t, "", publicKey)
	}
}

func TestNormalizePublicKey_NotHex(t *testing.T) {
	for _, text := range []string{
		"g" + testPublicKey[1:],
		testPublicKey[:PublicKeyLength-1] + "z",
		testPublicKey[:31] + " " + testPublicKey[32:],
		"0x" + testPublicKey[2:],
	} {
		publicKey, err := NormalizePublicKey(text)
		assertCodedError(t, err, fault.CodeInvalidArgument, "public key is not hex")
		uassert.Equal(t, "", publicKey)
	}
}

func TestClaimMessage(t *testing.T) {
	uassert.Equal(t, testMessage, ClaimMessage(testChainID, testRealmPath, 7, testRecipient, testKeeper))
	uassert.Equal(t, "coo:claim:v1|||0||", ClaimMessage("", "", 0, "", ""))
	uassert.Equal(t, "coo:claim:v1|c|r|18446744073709551615|"+testRecipient.String()+"|"+testRecipient.String(),
		ClaimMessage("c", "r", ^uint64(0), testRecipient, testRecipient))
}

func TestVerifyClaim_Valid(t *testing.T) {
	uassert.NoError(t, VerifyClaim(testPublicKey, testMessage, testSignature))
	uassert.NoError(t, VerifyClaim(testPublicKey, testMessage, " \n"+strings.ToUpper(testSignature)+"\t "),
		"spaces and uppercase digits of the signature are accepted")
}

func TestVerifyClaim_WrongSignature(t *testing.T) {
	const detail = "signature does not match the link key"

	tamperedMessage := ClaimMessage(testChainID, testRealmPath, 7, testKeeper, testKeeper)
	assertCodedError(t, VerifyClaim(testPublicKey, tamperedMessage, testSignature), fault.CodeBadSignature, detail)
	assertCodedError(t, VerifyClaim(testPublicKey, testMessage+" ", testSignature), fault.CodeBadSignature, detail)
	assertCodedError(t, VerifyClaim(testPublicKey, "", testSignature), fault.CodeBadSignature, detail)

	otherCampaign := ClaimMessage(testChainID, testRealmPath, 8, testRecipient, testKeeper)
	assertCodedError(t, VerifyClaim(testPublicKey, otherCampaign, testSignature), fault.CodeBadSignature, detail)

	otherChain := ClaimMessage("other-chain", testRealmPath, 7, testRecipient, testKeeper)
	assertCodedError(t, VerifyClaim(testPublicKey, otherChain, testSignature), fault.CodeBadSignature, detail)

	assertCodedError(t, VerifyClaim(otherPublicKey, testMessage, testSignature), fault.CodeBadSignature, detail)

	flipped := "81" + testSignature[2:]
	assertCodedError(t, VerifyClaim(testPublicKey, testMessage, flipped), fault.CodeBadSignature, detail)

	zeros := strings.Repeat("0", SignatureLength)
	assertCodedError(t, VerifyClaim(testPublicKey, testMessage, zeros), fault.CodeBadSignature, detail)
}

func TestVerifyClaim_MalformedSignature(t *testing.T) {
	for _, signature := range []string{
		"",
		"  ",
		testSignature[:SignatureLength-1],
		testSignature + "0",
		testSignature[:SignatureLength-2],
		testSignature + "00",
		"g" + testSignature[1:],
		testSignature[:SignatureLength-1] + "z",
		testSignature[:64] + " " + testSignature[65:],
		"0x" + testSignature[2:],
	} {
		assertCodedError(t, VerifyClaim(testPublicKey, testMessage, signature), fault.CodeInvalidArgument,
			"signature must be 128 hex chars")
	}

	// The signature is checked before the public key.
	assertCodedError(t, VerifyClaim("", testMessage, ""), fault.CodeInvalidArgument, "signature must be")
}

func TestVerifyClaim_MalformedPublicKey(t *testing.T) {
	for _, publicKey := range []string{
		"",
		"ab",
		testPublicKey[:PublicKeyLength-1],
		testPublicKey + "0",
		" " + testPublicKey,
		" " + testPublicKey[1:],
		"g" + testPublicKey[1:],
		testPublicKey[:PublicKeyLength-1] + "z",
		"0x" + testPublicKey[2:],
		// The public key must already be normalized.
		strings.ToUpper(testPublicKey),
		"A" + testPublicKey[1:],
	} {
		assertCodedError(t, VerifyClaim(publicKey, testMessage, testSignature), fault.CodeInvalidArgument,
			"public key must be 64 hex chars")
	}
}
