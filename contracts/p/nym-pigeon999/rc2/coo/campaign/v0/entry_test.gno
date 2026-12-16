package campaign

import (
	"strconv"
	"strings"
	"testing"

	"gno.land/p/nym-pigeon999/rc2/coo/fault/v0"
	"gno.land/p/nym-pigeon999/rc2/coo/linkkey/v0"
)

// newEntryCampaign returns a campaign of mode with cards of cardLength.
func newEntryCampaign(t *testing.T, mode Mode, cardLength int) *Campaign {
	t.Helper()

	params := newParams(mode, 10, 2)
	params.CardLength = cardLength

	return mustNew(t, params)
}

// padCard right-pads text with "." to a card of MinCardLength chars.
func padCard(text string) string {
	return text + strings.Repeat(".", MinCardLength-len(text))
}

// indexedKey is a distinct public key per index.
func indexedKey(index int) string {
	suffix := strconv.FormatInt(int64(index), 16)

	return strings.Repeat("0", linkkey.PublicKeyLength-len(suffix)) + suffix
}

// expectMalformed fails unless parsing entries for target is refused as malformed.
func expectMalformed(t *testing.T, target *Campaign, entries string) {
	t.Helper()

	_, err := target.ParseEntries(entries)
	expectError(t, err, fault.CodeInvalidArgument, "links of this campaign are "+target.EntryFormat()+" (seal: 48")
}

func TestEntryFormat(t *testing.T) {
	expectString(t, "<pubkey>", newEntryCampaign(t, ModeFixed, 0).EntryFormat())
	expectString(t, "<pubkey>:<card>", newEntryCampaign(t, ModeShared, MinCardLength).EntryFormat())
	expectString(t, "<pubkey>:<seal>", newEntryCampaign(t, ModeSealed, 0).EntryFormat())
	expectString(t, "<pubkey>:<seal>:<card>", newEntryCampaign(t, ModeSealed, MinCardLength).EntryFormat())
}

func TestEntryWidth(t *testing.T) {
	expectInt(t, 64, int64(newEntryCampaign(t, ModeFixed, 0).entryWidth()))
	expectInt(t, 64+1+MinCardLength, int64(newEntryCampaign(t, ModeFixed, MinCardLength).entryWidth()))
	expectInt(t, 113, int64(newEntryCampaign(t, ModeSealed, 0).entryWidth()))
	expectInt(t, 113+1+MinCardLength, int64(newEntryCampaign(t, ModeSealed, MinCardLength).entryWidth()))
	expectInt(t, 64+1+4096, int64(newEntryCampaign(t, ModeFixed, MaxCardLength).entryWidth()))
}

func TestParseEntriesMalformedMessage(t *testing.T) {
	carded := newEntryCampaign(t, ModeFixed, MinCardLength)

	_, err := carded.ParseEntries("")
	expectError(t, err, fault.CodeInvalidArgument,
		"links of this campaign are <pubkey>:<card> (seal: 48 hex chars, card: 40 chars), comma-separated, 1..200 per call")
}

func TestParseEntriesWidth(t *testing.T) {
	key := publicKey("a", "1")
	plain := newEntryCampaign(t, ModeFixed, 0)
	expectMalformed(t, plain, "")
	expectMalformed(t, plain, key[1:])
	expectMalformed(t, plain, key+"1")
	expectMalformed(t, plain, key+",")
	expectMalformed(t, plain, ","+key)

	carded := newEntryCampaign(t, ModeFixed, MinCardLength)
	expectMalformed(t, carded, key)
	expectMalformed(t, carded, key+":"+strings.Repeat("A", MinCardLength-1))
	expectMalformed(t, carded, key+":"+strings.Repeat("A", MinCardLength+1))
	expectMalformed(t, carded, key+":"+strings.Repeat("A", MinCardLength)+",")

	sealed := newEntryCampaign(t, ModeSealed, 0)
	seal := strings.Repeat("a", linkkey.SealLength)
	expectMalformed(t, sealed, key+":"+seal[1:])
	expectMalformed(t, sealed, key+":"+seal+"a")
	expectMalformed(t, sealed, key)
}

func TestParseEntriesSeparators(t *testing.T) {
	first := publicKey("a", "1")
	second := publicKey("b", "2")
	seal := strings.Repeat("a", linkkey.SealLength)
	aCard, bCard := strings.Repeat("A", MinCardLength), strings.Repeat("B", MinCardLength)

	plain := newEntryCampaign(t, ModeFixed, 0)
	expectMalformed(t, plain, first+";"+second)
	expectMalformed(t, plain, first+":"+second)

	carded := newEntryCampaign(t, ModeFixed, MinCardLength)
	expectMalformed(t, carded, first+";"+aCard)
	expectMalformed(t, carded, first+":"+aCard+";"+second+":"+bCard)

	sealed := newEntryCampaign(t, ModeSealed, MinCardLength)
	expectMalformed(t, sealed, first+";"+seal+":"+aCard)
	expectMalformed(t, sealed, first+":"+seal+";"+aCard)
	expectMalformed(t, sealed, first+":"+seal+":"+aCard+":"+second+":"+seal+":"+bCard)
}

func TestParseEntriesPlain(t *testing.T) {
	plain := newEntryCampaign(t, ModeFixed, 0)
	first := publicKey("a", "1")
	second := publicKey("b", "2")

	parsed, err := plain.ParseEntries(first + "," + strings.ToUpper(second))
	expectNoError(t, err)
	expectInt(t, 2, int64(len(parsed)))
	expectString(t, first, parsed[0].PublicKey)
	expectString(t, second, parsed[1].PublicKey)
	expectString(t, "", parsed[0].Seal+parsed[0].Card+parsed[1].Seal+parsed[1].Card)
}

func TestParseEntriesBadKeys(t *testing.T) {
	plain := newEntryCampaign(t, ModeFixed, 0)

	_, err := plain.ParseEntries(publicKey("z", "1"))
	expectError(t, err, fault.CodeInvalidArgument, "public key is not hex")

	_, err = plain.ParseEntries(publicKey("a", "1") + "," + publicKey("1", "g"))
	expectError(t, err, fault.CodeInvalidArgument, "public key is not hex")

	// Spaces inside the fixed-width key are trimmed, leaving it short.
	_, err = plain.ParseEntries(" " + publicKey("a", "1")[1:])
	expectError(t, err, fault.CodeInvalidArgument, "public key must be 64 hex chars")
}

func TestParseEntriesDuplicates(t *testing.T) {
	plain := newEntryCampaign(t, ModeFixed, 0)
	key := publicKey("a", "b")

	_, err := plain.ParseEntries(key + "," + key)
	expectError(t, err, fault.CodeInvalidArgument, "duplicate public key "+key)

	// Keys are compared once normalized.
	_, err = plain.ParseEntries(key + "," + publicKey("b", "2") + "," + strings.ToUpper(key))
	expectError(t, err, fault.CodeInvalidArgument, "duplicate public key "+key)
}

func TestParseEntriesSeals(t *testing.T) {
	sealed := newEntryCampaign(t, ModeSealed, MinCardLength)
	key := publicKey("a", "1")

	upperSeal := strings.Repeat("A", linkkey.SealLength)

	parsed, err := sealed.ParseEntries(strings.ToUpper(key) + ":" + upperSeal + ":" + padCard("Ab_"))
	expectNoError(t, err)
	expectString(t, key, parsed[0].PublicKey)
	expectString(t, strings.Repeat("a", linkkey.SealLength), parsed[0].Seal)
	// Cards are kept as given.
	expectString(t, padCard("Ab_"), parsed[0].Card)

	for _, seal := range []string{
		strings.Repeat("g", linkkey.SealLength),
		strings.Repeat("0", linkkey.SealLength-1) + " ",
		strings.Repeat("0", linkkey.SealLength-1) + ":",
	} {
		_, err = sealed.ParseEntries(key + ":" + seal + ":" + padCard("AAAA"))
		expectError(t, err, fault.CodeInvalidArgument, "the seal must be 48 hex chars")
	}

	sealOnly := newEntryCampaign(t, ModeSealed, 0)
	parsed, err = sealOnly.ParseEntries(key + ":" + strings.Repeat("0", linkkey.SealLength))
	expectNoError(t, err)
	expectString(t, strings.Repeat("0", linkkey.SealLength), parsed[0].Seal)
	expectString(t, "", parsed[0].Card)
}

func TestParseEntriesCards(t *testing.T) {
	carded := newEntryCampaign(t, ModeFixed, MinCardLength)
	first := publicKey("a", "1")
	second := publicKey("b", "2")

	// Entries are cut at fixed offsets, so a card is exactly CardLength chars.
	parsed, err := carded.ParseEntries(first + ":" + padCard("Q-_9") + "," + second + ":" + padCard("a"))
	expectNoError(t, err)
	expectInt(t, 2, int64(len(parsed)))
	expectString(t, padCard("Q-_9"), parsed[0].Card)
	expectString(t, second, parsed[1].PublicKey)
	expectString(t, padCard("a"), parsed[1].Card)

	parsed, err = carded.ParseEntries(first + ":" + padCard(""))
	expectNoError(t, err)
	expectString(t, padCard(""), parsed[0].Card)

	for _, card := range []string{",:,:", "ab+/", "ab=_", "a.b.", ".abc", "ab c", "ab\n.", "\xff..."} {
		_, err = carded.ParseEntries(first + ":" + padCard(card))
		expectError(t, err, fault.CodeInvalidArgument, "a card must be base64url chars")
	}
}

func TestIsCard(t *testing.T) {
	for _, card := range []string{"", ".", "....", "AZaz09-_", "Q...", strings.Repeat("Q", 852)} {
		expectTrue(t, IsCard(card), "card "+card)
	}

	for _, card := range []string{"=", "+", "/", " ", "a.b", ".a", "a\x00", "é", "<script>"} {
		expectTrue(t, !IsCard(card), "not a card "+card)
	}
}

func TestParseEntriesCount(t *testing.T) {
	plain := newEntryCampaign(t, ModeFixed, 0)

	keys := make([]string, MaxLinksPerCall+1)
	for index := range keys {
		keys[index] = indexedKey(index)
	}

	parsed, err := plain.ParseEntries(strings.Join(keys[:MaxLinksPerCall], ","))
	expectNoError(t, err)
	expectInt(t, MaxLinksPerCall, int64(len(parsed)))
	expectString(t, indexedKey(MaxLinksPerCall-1), parsed[MaxLinksPerCall-1].PublicKey)

	expectMalformed(t, plain, strings.Join(keys, ","))
	expectMalformed(t, plain, strings.Join(keys[:MaxLinksPerCall], ",")+",")
}

func TestParseEntriesLongestCards(t *testing.T) {
	carded := newEntryCampaign(t, ModeSealed, MaxCardLength)
	key := publicKey("a", "1")
	entry := key + ":" + strings.Repeat("b", linkkey.SealLength) + ":" + strings.Repeat("c", MaxCardLength)

	parsed, err := carded.ParseEntries(entry)
	expectNoError(t, err)
	expectInt(t, MaxCardLength, int64(len(parsed[0].Card)))

	expectMalformed(t, carded, entry+"c")
}
