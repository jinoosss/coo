package linkkey

import (
	"strings"
	"testing"

	"gno.land/p/nt/uassert/v0"
)

const (
	// testSalt is the first 16 bytes, hex, of sha256("coo linkkey test seed").
	testSalt = "575d37f1a7deaf531be9f746969dc91c"
	// testCommit is SealCommit(7, testPublicKey, 250, testSalt),
	// computed off chain with Go's crypto/sha256.
	testCommit = "b904364cd38d709d871a96f3b87614d1"
	// testCipher stands for the 16 hex chars of the encrypted amount.
	testCipher = "0123456789abcdef"
	testSeal   = testCommit + testCipher
)

func TestSealLengths(t *testing.T) {
	uassert.Equal(t, 32, CommitLength)
	uassert.Equal(t, 48, SealLength)
	uassert.Equal(t, 32, SaltLength)
	uassert.Equal(t, SealLength, len(testSeal))
}

func TestSealCommit_Vectors(t *testing.T) {
	uassert.Equal(t, testCommit, SealCommit(7, testPublicKey, 250, testSalt))
	uassert.Equal(t, "2757cb1f26960be9a50b2f79eac71489", SealCommit(0, testPublicKey, 0, testSalt))
	uassert.Equal(t, "c92a631b1796d30b88b8d2934ce9039e",
		SealCommit(^uint64(0), testPublicKey, -1<<63, testSalt), "max campaign id and MinInt64 amount")
}

func TestSealCommit_Shape(t *testing.T) {
	commit := SealCommit(1, "", 1, "")
	uassert.Equal(t, CommitLength, len(commit))
	uassert.True(t, IsLowerHex(commit))
}

func TestSealCommit_BindsEveryField(t *testing.T) {
	uassert.NotEqual(t, testCommit, SealCommit(8, testPublicKey, 250, testSalt))
	uassert.NotEqual(t, testCommit, SealCommit(7, otherPublicKey, 250, testSalt))
	uassert.NotEqual(t, testCommit, SealCommit(7, testPublicKey, 251, testSalt))
	uassert.NotEqual(t, testCommit, SealCommit(7, testPublicKey, -250, testSalt))
	uassert.NotEqual(t, testCommit, SealCommit(7, testPublicKey, 250, strings.Repeat("0", SaltLength)))
}

func TestOpensSeal_Valid(t *testing.T) {
	uassert.True(t, OpensSeal(testSeal, 7, testPublicKey, 250, testSalt))
	uassert.True(t, OpensSeal(testCommit+"ffffffffffffffff", 7, testPublicKey, 250, testSalt),
		"the encrypted amount is not interpreted")
}

func TestOpensSeal_WrongOpening(t *testing.T) {
	uassert.False(t, OpensSeal(testSeal, 6, testPublicKey, 250, testSalt))
	uassert.False(t, OpensSeal(testSeal, 7, otherPublicKey, 250, testSalt))
	uassert.False(t, OpensSeal(testSeal, 7, testPublicKey, 249, testSalt))
	uassert.False(t, OpensSeal(testSeal, 7, testPublicKey, 0, testSalt))
	uassert.False(t, OpensSeal(testSeal, 7, testPublicKey, 250, strings.Repeat("0", SaltLength)))

	tampered := "c" + testSeal[1:]
	uassert.False(t, OpensSeal(tampered, 7, testPublicKey, 250, testSalt), "tampered commitment")
}

func TestOpensSeal_SealLength(t *testing.T) {
	uassert.False(t, OpensSeal("", 7, testPublicKey, 250, testSalt))
	uassert.False(t, OpensSeal(testCommit, 7, testPublicKey, 250, testSalt), "commitment alone")
	uassert.False(t, OpensSeal(testSeal[:SealLength-1], 7, testPublicKey, 250, testSalt))
	uassert.False(t, OpensSeal(testSeal+"0", 7, testPublicKey, 250, testSalt))
}

func TestOpensSeal_Salt(t *testing.T) {
	uassert.False(t, OpensSeal(testSeal, 7, testPublicKey, 250, ""))
	uassert.False(t, OpensSeal(testSeal, 7, testPublicKey, 250, testSalt[:SaltLength-1]))
	uassert.False(t, OpensSeal(testSeal, 7, testPublicKey, 250, testSalt+"0"))
	uassert.False(t, OpensSeal(testSeal, 7, testPublicKey, 250, strings.ToUpper(testSalt)), "salt must be lowercase")
	uassert.False(t, OpensSeal(testSeal, 7, testPublicKey, 250, "z"+testSalt[1:]), "salt must be hex")
}

func TestOpensSeal_UppercaseSealDoesNotMatch(t *testing.T) {
	uassert.False(t, OpensSeal(strings.ToUpper(testSeal), 7, testPublicKey, 250, testSalt))
}
