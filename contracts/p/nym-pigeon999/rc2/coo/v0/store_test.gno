package coo

import (
	"strconv"
	"strings"
	"testing"

	"gno.land/p/nym-pigeon999/rc2/coo/campaign/v0"
	"gno.land/p/nym-pigeon999/rc2/coo/fault/v0"
	"gno.land/p/nym-pigeon999/rc2/coo/linkkey/v0"
	"gno.land/p/nt/bptree/v0"
)

const (
	alice = address("g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh")
	bob   = address("g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq")
	carol = address("g1mny27n0npx8glqd5gphvp7fan0y0ypzs0kzy8f")

	startTime int64 = 1_000_000
	endTime         = startTime + 3600
	tokenKey        = "gno.land/r/demo/defi/foo20.FOO"
	testCard        = "cccccccccccccccccccccccccccccccccccccccc" // campaign.MinCardLength chars
)

// expectError fails unless err is a fault error with code whose detail contains detail.
func expectError(t *testing.T, err error, code, detail string) {
	t.Helper()

	if err == nil {
		t.Fatalf("expected %s: %s, got no error", code, detail)
	}

	coded, ok := err.(*fault.Error)
	if !ok || coded.Code != code || !strings.Contains(coded.Detail, detail) {
		t.Fatalf("got %q, want %s: ...%s...", err.Error(), code, detail)
	}
}

// expectNoError fails when err is not nil.
func expectNoError(t *testing.T, err error) {
	t.Helper()

	if err != nil {
		t.Fatalf("unexpected error: %s", err.Error())
	}
}

// expectPanic fails unless run panics with a message containing detail.
func expectPanic(t *testing.T, detail string, run func()) {
	t.Helper()

	defer func() {
		recovered := recover()
		message, _ := recovered.(string)

		if recovered == nil || !strings.Contains(message, detail) {
			t.Fatalf("panic %v, want ...%s...", recovered, detail)
		}
	}()

	run()
}

// expectInt fails unless got equals want.
func expectInt(t *testing.T, want, got int64) {
	t.Helper()

	if got != want {
		t.Fatalf("got %d, want %d", got, want)
	}
}

// expectString fails unless got equals want.
func expectString(t *testing.T, want, got string) {
	t.Helper()

	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

// expectTrue fails unless condition holds.
func expectTrue(t *testing.T, condition bool, what string) {
	t.Helper()

	if !condition {
		t.Fatalf("expected %s", what)
	}
}

// newCampaign returns an unsaved campaign of mode by alice
// with message cards of len(testCard) chars, ending at endTime.
func newCampaign(t *testing.T, mode campaign.Mode, pot, maxClaims int64) *campaign.Campaign {
	t.Helper()

	params := campaign.Params{
		Creator:    alice,
		Title:      "Gifts",
		Asset:      campaign.NativeDenom,
		Mode:       mode.String(),
		Pot:        pot,
		MaxClaims:  maxClaims,
		ClaimEnd:   endTime,
		CardLength: len(testCard),
	}
	if mode == campaign.ModeShared {
		params.Gatekeeper = bob
	}

	created, err := campaign.New(params, startTime)
	expectNoError(t, err)

	return created
}

// openCampaign saves a new campaign in s.
func openCampaign(t *testing.T, s *Store, mode campaign.Mode, pot, maxClaims int64) *campaign.Campaign {
	t.Helper()

	created := newCampaign(t, mode, pot, maxClaims)
	s.Open(created)

	return created
}

// testKey is a public key: first followed by 63 copies of rest.
func testKey(first, rest string) string {
	return first + strings.Repeat(rest, linkkey.PublicKeyLength-1)
}

// numberedKey is the public key first followed by number, zero-padded.
func numberedKey(first string, number int) string {
	digits := strconv.Itoa(number)

	return first + strings.Repeat("0", linkkey.PublicKeyLength-1-len(digits)) + digits
}

// testSeal is a well-formed seal made of filler.
func testSeal(filler string) string {
	return strings.Repeat(filler, linkkey.SealLength)
}

// newEntries returns entries for publicKeys in c's format.
func newEntries(c *campaign.Campaign, publicKeys ...string) []campaign.Entry {
	entries := make([]campaign.Entry, len(publicKeys))

	for index, publicKey := range publicKeys {
		entries[index] = campaign.Entry{PublicKey: publicKey, Card: strings.Repeat("c", c.CardLength)}
		if c.IsSealed() {
			entries[index].Seal = testSeal("a")
		}
	}

	return entries
}

// linkKeys lists a campaign's public keys in iteration order.
func linkKeys(s *Store, c *campaign.Campaign) string {
	var keys []string

	s.IterateLinks(c, "", func(link *campaign.Link) bool {
		keys = append(keys, link.PublicKey)

		return false
	})

	return strings.Join(keys, ",")
}

func TestStore_New(t *testing.T) {
	s := New()

	expectTrue(t, s.Campaigns() == s.campaigns && s.Reserves() == s.reserves, "accessors")
	expectInt(t, 0, int64(s.Campaigns().Count()))
	expectInt(t, 0, s.Reserves().Of(campaign.NativeDenom))
}

func TestStore_Open(t *testing.T) {
	s := New()
	first := openCampaign(t, s, campaign.ModeFixed, 10, 2)

	tokenCampaign := newCampaign(t, campaign.ModeFixed, 6, 3)
	tokenCampaign.Asset = tokenKey

	expectInt(t, 2, int64(s.Open(tokenCampaign)))
	expectInt(t, 1, int64(first.ID))
	expectInt(t, 10, s.Reserves().Of(campaign.NativeDenom))
	expectInt(t, 6, s.Reserves().Of(tokenKey))
	expectTrue(t, s.Campaigns().Get(1) == first, "campaign 1 stored")
	expectInt(t, 0, int64(first.ShardDepth))

	expectPanic(t, "nil campaign", func() { s.Open(nil) })
	expectPanic(t, "campaign already saved", func() { s.Open(first) })

	mismatched := newCampaign(t, campaign.ModeFixed, 10, 2)
	mismatched.GiftReserve = 9

	expectPanic(t, "campaign reserve mismatch", func() { s.Open(mismatched) })
}

func TestStore_OpenShardDepths(t *testing.T) {
	s := New()

	expectInt(t, 0, int64(openCampaign(t, s, campaign.ModeFixed, shallowShardsAbove, shallowShardsAbove).ShardDepth))
	expectInt(t, 1, int64(openCampaign(t, s, campaign.ModeFixed, shallowShardsAbove+1, shallowShardsAbove+1).ShardDepth))
	expectInt(t, 1, int64(openCampaign(t, s, campaign.ModeFixed, deepShardsAbove, deepShardsAbove).ShardDepth))
	expectInt(t, 2, int64(openCampaign(t, s, campaign.ModeFixed, deepShardsAbove+1, deepShardsAbove+1).ShardDepth))

	shared := openCampaign(t, s, campaign.ModeShared, shallowShardsAbove+1, shallowShardsAbove+1)
	expectInt(t, 1, int64(shared.ShardDepth))
	expectInt(t, int64(len(bech32Alphabet)), int64(s.claimants.sets.Size()))
}

func TestShardDepthFor(t *testing.T) {
	expectInt(t, 0, int64(shardDepthFor(1)))
	expectInt(t, 0, int64(shardDepthFor(128)))
	expectInt(t, 1, int64(shardDepthFor(129)))
	expectInt(t, 1, int64(shardDepthFor(2048)))
	expectInt(t, 2, int64(shardDepthFor(2049)))
	expectInt(t, 2, int64(shardDepthFor(campaign.MaxLinksPerCampaign)))
}

func TestStore_TopUp(t *testing.T) {
	s := New()
	c := openCampaign(t, s, campaign.ModeShared, 18, 18)

	s.TopUp(c, shallowShardsAbove-18, shallowShardsAbove-18, startTime)
	expectInt(t, 0, int64(c.ShardDepth))
	expectInt(t, shallowShardsAbove, s.Reserves().Of(campaign.NativeDenom))

	s.TopUp(c, 1, 1, startTime)
	expectInt(t, 1, int64(c.ShardDepth))
	expectInt(t, shallowShardsAbove+1, s.Reserves().Of(campaign.NativeDenom))
	expectInt(t, int64(len(bech32Alphabet)), int64(s.claimants.sets.Size()))

	// Going deep spreads only the links: the claimant sets stay.
	s.TopUp(c, deepShardsAbove, deepShardsAbove, startTime)
	expectInt(t, 2, int64(c.ShardDepth))
	expectInt(t, int64(len(bech32Alphabet)), int64(s.claimants.sets.Size()))

	expectPanic(t, "nil campaign", func() { s.TopUp(nil, 1, 1, startTime) })
	expectPanic(t, "unchecked top-up", func() { s.TopUp(c, 0, 0, startTime) })
}

func TestStore_TopUpReshardsLinksAndClaimants(t *testing.T) {
	s := New()
	c := openCampaign(t, s, campaign.ModeSealed, 1000, 6)
	keys := []string{testKey("f", "2"), testKey("a", "1"), testKey("0", "3"), testKey("a", "0"), testKey("f", "0")}

	_, err := s.AddLinks(c, newEntries(c, keys...), startTime)
	expectNoError(t, err)

	claimed := s.Link(c, testKey("a", "1"))
	_, err = s.Claim(c, claimed, carol, bob, startTime+5, 10)
	expectNoError(t, err)
	expectNoError(t, s.Revoke(c, s.Link(c, testKey("f", "2"))))

	before := linkKeys(s, c)

	s.TopUp(c, shallowShardsAbove-5, 0, startTime)
	expectInt(t, 1, int64(c.ShardDepth))
	expectInt(t, 3, int64(s.links.buckets.Size()))
	expectString(t, before, linkKeys(s, c))

	s.TopUp(c, deepShardsAbove, deepShardsAbove, startTime)
	expectInt(t, 2, int64(c.ShardDepth))
	expectInt(t, 5, int64(s.links.buckets.Size()))
	expectString(t, before, linkKeys(s, c))

	s.links.buckets.Iterate("", "", func(_ string, value any) bool {
		bucket := value.(*linkBucket)
		bucket.checkColumns()

		for index := 1; index < bucket.size(); index++ {
			expectTrue(t, bucket.key(index-1) < bucket.key(index), "sorted shard")
		}

		return false
	})

	got := s.Link(c, testKey("a", "1"))
	expectTrue(t, got.Claimed && got.Recipient == carol && got.Keeper == bob, "claim survives")
	expectInt(t, 10, got.Amount)
	expectInt(t, startTime+5, got.ClaimedAt)
	expectTrue(t, s.Link(c, testKey("f", "2")).Revoked, "revocation survives")
	expectString(t, testSeal("a"), s.Link(c, testKey("0", "3")).Seal)
	expectString(t, testCard, s.Card(c, s.Link(c, testKey("0", "3"))))
	expectInt(t, 1, s.Link(c, testKey("a", "1")).Sequence)

	_, err = s.AddLinks(c, newEntries(c, testKey("a", "1")), startTime)
	expectError(t, err, fault.CodeInvalidArgument, "duplicate public key")
}

func TestStore_TopUpReshardsClaimants(t *testing.T) {
	s := New()
	c := openCampaign(t, s, campaign.ModeShared, 20, 20)

	_, err := s.AddLinks(c, newEntries(c, testKey("a", "1")), startTime)
	expectNoError(t, err)

	link := s.Link(c, testKey("a", "1"))
	recipients := []address{carol, alice, bob}

	for _, recipient := range recipients {
		expectTrue(t, !s.HasClaimed(c, recipient), "not claimed yet")

		card, claimErr := s.Claim(c, link, recipient, bob, startTime, 1)
		expectNoError(t, claimErr)
		expectString(t, testCard, card)
		expectTrue(t, s.HasClaimed(c, recipient), "claimed")
	}

	s.TopUp(c, shallowShardsAbove, shallowShardsAbove, startTime)
	expectInt(t, 1, int64(c.ShardDepth))
	expectInt(t, int64(len(bech32Alphabet)), int64(s.claimants.sets.Size()))

	for _, recipient := range recipients {
		expectTrue(t, s.HasClaimed(c, recipient), "claimant survives the reshard")
	}

	_, err = s.Claim(c, link, carol, bob, startTime, 1)
	expectError(t, err, fault.CodeAlreadyClaimed, "already claimed from the shared link")
	expectString(t, testCard, s.Card(c, s.Link(c, testKey("a", "1"))))
}

func TestStore_Extend(t *testing.T) {
	s := New()
	c := openCampaign(t, s, campaign.ModeFixed, 1, 1)

	expectError(t, s.Extend(c, endTime, startTime), fault.CodeInvalidArgument, "later than")
	expectNoError(t, s.Extend(c, endTime+60, startTime))
	expectInt(t, endTime+60, c.ClaimEnd)

	expectPanic(t, "nil campaign", func() { expectNoError(t, s.Extend(nil, endTime, startTime)) })
}

func TestStore_AddLinks(t *testing.T) {
	for _, mode := range []campaign.Mode{campaign.ModeFixed, campaign.ModeSealed} {
		s := New()
		c := openCampaign(t, s, mode, 10, 10)
		keys := []string{testKey("a", "5"), testKey("f", "0"), testKey("a", "1")}

		active, err := s.AddLinks(c, newEntries(c, keys...), startTime)
		expectNoError(t, err)
		expectInt(t, 3, active)
		expectInt(t, 3, c.LinkCount)

		active, err = s.AddLinks(c, newEntries(c, testKey("0", "e")), startTime)
		expectNoError(t, err)
		expectInt(t, 4, active)

		expectString(t, testKey("0", "e")+","+testKey("a", "1")+","+testKey("a", "5")+","+testKey("f", "0"),
			linkKeys(s, c))
		expectInt(t, 3, s.Link(c, testKey("0", "e")).Sequence)
		expectInt(t, 2, s.Link(c, testKey("a", "1")).Sequence)
		expectString(t, testCard, s.Card(c, s.Link(c, testKey("a", "1"))))
		expectInt(t, 1, int64(s.links.buckets.Size()))

		_, err = s.AddLinks(c, newEntries(c, testKey("a", "5")), startTime)
		expectError(t, err, fault.CodeInvalidArgument, "duplicate public key")

		_, err = s.AddLinks(c, newEntries(c, testKey("b", "1"), testKey("b", "1")), startTime)
		expectError(t, err, fault.CodeInvalidArgument, "duplicate public key")
		expectTrue(t, s.Link(c, testKey("b", "1")) == nil, "nothing of a rejected batch is stored")
		expectInt(t, 4, c.LinkCount)
	}
}

func TestStore_AddLinksRejects(t *testing.T) {
	s := New()
	c := openCampaign(t, s, campaign.ModeFixed, 2, 2)

	expectPanic(t, "nil campaign", func() { expectNoError(t, addError(s.AddLinks(nil, nil, startTime))) })

	_, err := s.AddLinks(c, newEntries(c, testKey("a", "1"), testKey("a", "2"), testKey("a", "3")), startTime)
	expectError(t, err, fault.CodeInvalidArgument, "active links would exceed 2")

	_, err = s.AddLinks(c, nil, startTime)
	expectError(t, err, fault.CodeInvalidArgument, "1..200 links")

	_, err = s.AddLinks(c, newEntries(c, testKey("a", "1")), endTime)
	expectError(t, err, fault.CodeInactive, "expired")

	// Every field of an entry is checked against the campaign format.
	format := "does not match the campaign format <pubkey>:<card>"
	malformed := []func(entry *campaign.Entry){
		func(entry *campaign.Entry) { entry.Card = "toolong" },
		func(entry *campaign.Entry) { entry.Seal = testSeal("a") },
		func(entry *campaign.Entry) { entry.PublicKey = "ab" },
	}

	for _, corrupt := range malformed {
		entries := newEntries(c, testKey("b", "1"), testKey("a", "1"))
		corrupt(&entries[1])

		_, err = s.AddLinks(c, entries, startTime)
		expectError(t, err, fault.CodeInvalidArgument, format)
		expectTrue(t, s.Link(c, testKey("b", "1")) == nil, "nothing of a rejected batch is stored")
	}

	sealed := openCampaign(t, s, campaign.ModeSealed, 2, 2)
	entries := newEntries(sealed, testKey("a", "1"))
	entries[0].Seal = "abc"

	_, err = s.AddLinks(sealed, entries, startTime)
	expectError(t, err, fault.CodeInvalidArgument, "<pubkey>:<seal>:<card>")

	// The lifetime sequence space is bounded even with revocations.
	c.LinkCount, c.RevokedCount = campaign.MaxSequence, campaign.MaxSequence
	_, err = s.AddLinks(c, newEntries(c, testKey("b", "1"), testKey("b", "2")), startTime)
	expectError(t, err, fault.CodeInvalidArgument, "registered too many links")
}

func TestStore_AddLinksShared(t *testing.T) {
	s := New()
	c := openCampaign(t, s, campaign.ModeShared, 18, 18)

	_, err := s.AddLinks(c, newEntries(c, testKey("a", "1")), startTime)
	expectNoError(t, err)

	_, err = s.AddLinks(c, newEntries(c, testKey("b", "1")), startTime)
	expectError(t, err, fault.CodeInvalidArgument, "active links would exceed 1")

	bucket := s.links.bucketAt(s.links.bucketKey(c, testKey("a", "1")))
	expectString(t, "", bucket.records)
	expectString(t, "", bucket.seals)

	// Rotating the shared link: revoke it, then register another.
	expectNoError(t, s.Revoke(c, s.Link(c, testKey("a", "1"))))

	_, err = s.AddLinks(c, newEntries(c, testKey("b", "1")), startTime)
	expectNoError(t, err)
	expectInt(t, 1, s.Link(c, testKey("b", "1")).Sequence)
}

func TestStore_AddLinksBucketCapacity(t *testing.T) {
	s := New()
	c := openCampaign(t, s, campaign.ModeFixed, campaign.MaxLinksPerCampaign, campaign.MaxLinksPerCampaign)
	expectInt(t, 2, int64(c.ShardDepth))

	// Grind maxBucketKeys-1 keys into shard "a0" (numbered keys a000…).
	s.links.buckets.Set(s.links.bucketKey(c, numberedKey("a", 0)), fullBucket(maxBucketKeys-1, true))
	c.LinkCount = maxBucketKeys - 1
	next, last := numberedKey("a", maxBucketKeys-1), numberedKey("a", maxBucketKeys)

	_, err := s.AddLinks(c, newEntries(c, next, last), startTime)
	expectError(t, err, fault.CodeInvalidArgument, "too many keys starting with a0")
	expectTrue(t, s.Link(c, next) == nil, "nothing of a rejected batch is stored")

	_, err = s.AddLinks(c, newEntries(c, next), startTime)
	expectNoError(t, err)
	expectInt(t, maxBucketKeys, int64(s.links.bucketAt(s.links.bucketKey(c, next)).size()))

	_, err = s.AddLinks(c, newEntries(c, last), startTime)
	expectError(t, err, fault.CodeInvalidArgument, "too many keys starting with a0")

	_, err = s.AddLinks(c, newEntries(c, testKey("b", "f")), startTime)
	expectNoError(t, err)
}

// Revoked keys stay in their bucket, so an unsharded campaign registers at most maxBucketKeys keys
// over its lifetime, however few are active.
func TestStore_AddLinksLifetimeLimit(t *testing.T) {
	s := New()
	c := openCampaign(t, s, campaign.ModeFixed, 64, 64)
	expectInt(t, 0, int64(c.ShardDepth))

	for round := 0; round < maxBucketKeys/64; round++ {
		keys := make([]string, 64)
		for index := range keys {
			keys[index] = numberedKey("a", round*64+index)
		}

		_, err := s.AddLinks(c, newEntries(c, keys...), startTime)
		expectNoError(t, err)

		for _, publicKey := range keys {
			expectNoError(t, s.Revoke(c, s.Link(c, publicKey)))
		}
	}

	expectInt(t, 0, c.ActiveLinks())

	_, err := s.AddLinks(c, newEntries(c, testKey("b", "1")), startTime)
	expectError(t, err, fault.CodeInvalidArgument,
		"this campaign can register at most 256 link keys over its lifetime, revoked ones included")
}

func TestStore_LinkAndCard(t *testing.T) {
	s := New()
	c := openCampaign(t, s, campaign.ModeFixed, 4, 4)

	_, err := s.AddLinks(c, newEntries(c, testKey("a", "1")), startTime)
	expectNoError(t, err)

	link := s.Link(c, testKey("a", "1"))
	expectInt(t, 1, link.Amount)
	expectString(t, testCard, s.Card(c, link))
	expectString(t, "", s.Card(c, nil))
	expectTrue(t, s.Link(c, testKey("a", "2")) == nil, "unknown link")
	expectTrue(t, s.Link(nil, testKey("a", "1")) == nil, "nil campaign")
	expectTrue(t, !s.HasClaimed(c, carol), "fixed campaigns have no claimants")
}

func TestStore_IterateLinksPages(t *testing.T) {
	keys := []string{
		testKey("a", "5"), testKey("f", "0"), testKey("a", "1"), testKey("a", "9"),
		testKey("0", "e"), testKey("a", "3"), testKey("a", "7"),
	}
	want := testKey("0", "e") + "," + testKey("a", "1") + "," + testKey("a", "3") + "," + testKey("a", "5") +
		"," + testKey("a", "7") + "," + testKey("a", "9") + "," + testKey("f", "0")

	for _, maxClaims := range []int64{shallowShardsAbove, shallowShardsAbove + 1, deepShardsAbove + 1} {
		s := New()
		c := openCampaign(t, s, campaign.ModeFixed, maxClaims, maxClaims)

		_, err := s.AddLinks(c, newEntries(c, keys...), startTime)
		expectNoError(t, err)

		var got []string

		after := ""

		for {
			var page []string

			s.IterateLinks(c, after, func(link *campaign.Link) bool {
				page = append(page, link.PublicKey)

				return len(page) >= 3
			})

			if len(page) == 0 {
				break
			}

			got = append(got, page...)
			after = page[len(page)-1]
		}

		expectString(t, want, strings.Join(got, ","))

		// A key that is not stored starts right after its place.
		var first string

		s.IterateLinks(c, testKey("a", "4"), func(link *campaign.Link) bool {
			first = link.PublicKey

			return true
		})
		expectString(t, testKey("a", "5"), first)
	}
}

func TestStore_Revoke(t *testing.T) {
	s := New()
	c := openCampaign(t, s, campaign.ModeFixed, 4, 4)

	_, err := s.AddLinks(c, newEntries(c, testKey("a", "1"), testKey("a", "2")), startTime)
	expectNoError(t, err)

	link := s.Link(c, testKey("a", "1"))
	expectNoError(t, s.Revoke(c, link))
	expectTrue(t, link.Revoked, "view updated")
	expectTrue(t, s.Link(c, testKey("a", "1")).Revoked, "stored")
	expectString(t, "", s.Card(c, s.Link(c, testKey("a", "1"))))
	expectInt(t, 1, c.RevokedCount)
	expectInt(t, 4, s.Reserves().Of(campaign.NativeDenom))

	expectError(t, s.Revoke(c, s.Link(c, testKey("a", "1"))), fault.CodeInactive, "already revoked")

	claimed := s.Link(c, testKey("a", "2"))
	_, err = s.Claim(c, claimed, carol, bob, startTime, 1)
	expectNoError(t, err)
	expectError(t, s.Revoke(c, s.Link(c, testKey("a", "2"))), fault.CodeAlreadyClaimed, "already claimed")

	expectPanic(t, "nil campaign or link", func() { expectNoError(t, s.Revoke(c, nil)) })
	expectPanic(t, "nil campaign or link", func() { expectNoError(t, s.Revoke(nil, claimed)) })

	s.Close(c, alice, startTime, c.GiftReserve)
	expectError(t, s.Revoke(c, &campaign.Link{PublicKey: testKey("a", "3")}), fault.CodeInactive, "closed")
}

func TestStore_ClaimSingleUse(t *testing.T) {
	s := New()
	c := openCampaign(t, s, campaign.ModeFixed, 4, 4)

	_, err := s.AddLinks(c, newEntries(c, testKey("a", "1"), testKey("a", "2")), startTime)
	expectNoError(t, err)

	link := s.Link(c, testKey("a", "1"))
	card, err := s.Claim(c, link, carol, bob, startTime+5, link.Amount)
	expectNoError(t, err)
	expectString(t, testCard, card)
	expectTrue(t, link.Claimed, "view updated")

	stored := s.Link(c, testKey("a", "1"))
	expectTrue(t, stored.Claimed && stored.Recipient == carol && stored.Keeper == bob, "claim stored")
	expectInt(t, startTime+5, stored.ClaimedAt)
	expectString(t, "", s.Card(c, stored)) // the claim deleted the card
	expectInt(t, 1, c.ClaimedCount)
	expectInt(t, 3, c.GiftReserve)
	expectInt(t, 3, s.Reserves().Of(campaign.NativeDenom))

	_, err = s.Claim(c, stored, carol, bob, startTime, 1)
	expectError(t, err, fault.CodeAlreadyClaimed, "link was already claimed")

	open := s.Link(c, testKey("a", "2"))
	_, err = s.Claim(c, open, "g1bad", bob, startTime, 1)
	expectError(t, err, fault.CodeInvalidArgument, "invalid recipient address")

	_, err = s.Claim(c, open, carol, "g1bad", startTime, 1)
	expectError(t, err, fault.CodeInvalidArgument, "invalid keeper address")

	_, err = s.Claim(c, open, carol, bob, endTime, 1)
	expectError(t, err, fault.CodeInactive, "expired")

	expectPanic(t, "claim exceeds the reserve", func() {
		expectNoError(t, claimError(s.Claim(c, open, carol, bob, startTime, 4)))
	})
	expectPanic(t, "claim exceeds the reserve", func() {
		expectNoError(t, claimError(s.Claim(c, open, carol, bob, startTime, 0)))
	})
	expectPanic(t, "nil campaign or link", func() {
		expectNoError(t, claimError(s.Claim(c, nil, carol, bob, startTime, 1)))
	})
	expectTrue(t, !s.Link(c, testKey("a", "2")).Claimed, "rejected claims store nothing")
}

func TestStore_ClaimSealed(t *testing.T) {
	s := New()
	c := openCampaign(t, s, campaign.ModeSealed, 100, 2)

	_, err := s.AddLinks(c, newEntries(c, testKey("a", "1")), startTime)
	expectNoError(t, err)

	link := s.Link(c, testKey("a", "1"))
	expectInt(t, 0, link.Amount)

	_, err = s.Claim(c, link, carol, bob, startTime, 42)
	expectNoError(t, err)

	stored := s.Link(c, testKey("a", "1"))
	expectInt(t, 42, stored.Amount)
	expectString(t, testSeal("a"), stored.Seal)
	expectInt(t, 58, s.Reserves().Of(campaign.NativeDenom))
}

func TestStore_ClaimShared(t *testing.T) {
	s := New()
	c := openCampaign(t, s, campaign.ModeShared, 2, 2)

	_, err := s.AddLinks(c, newEntries(c, testKey("a", "1")), startTime)
	expectNoError(t, err)

	link := s.Link(c, testKey("a", "1"))
	card, err := s.Claim(c, link, carol, bob, startTime, 1)
	expectNoError(t, err)
	expectString(t, testCard, card)
	expectTrue(t, !link.Claimed, "a shared link stays open")

	_, err = s.Claim(c, link, carol, bob, startTime, 1)
	expectError(t, err, fault.CodeAlreadyClaimed, "already claimed from the shared link")

	_, err = s.Claim(c, link, alice, bob, startTime, 1)
	expectNoError(t, err)
	expectInt(t, 2, c.WindowClaims)
	expectInt(t, startTime, c.WindowStart)

	_, err = s.Claim(c, link, bob, bob, startTime, 1)
	expectError(t, err, fault.CodeAlreadyClaimed, "all gifts of this shared link are taken")
	expectInt(t, 0, s.Reserves().Of(campaign.NativeDenom))
}

func TestStore_Close(t *testing.T) {
	s := New()
	c := openCampaign(t, s, campaign.ModeShared, 18, 18)
	other := openCampaign(t, s, campaign.ModeShared, 2, 2)

	_, err := s.AddLinks(c, newEntries(c, testKey("a", "1")), startTime)
	expectNoError(t, err)
	_, err = s.AddLinks(other, newEntries(other, testKey("a", "1")), startTime)
	expectNoError(t, err)

	_, err = s.Claim(c, s.Link(c, testKey("a", "1")), carol, bob, startTime, 1)
	expectNoError(t, err)

	// Close releases the reserve; the link storage stays until Purge.
	s.Close(c, alice, startTime, 10)
	expectTrue(t, c.Closed && !c.Purged, "closed, not purged")
	expectInt(t, 10, c.RefundedGift)
	expectInt(t, 0, c.GiftReserve)
	expectInt(t, 2, s.Reserves().Of(campaign.NativeDenom))
	expectTrue(t, s.Link(c, testKey("a", "1")) != nil, "links kept until purged")
	expectInt(t, 6, int64(s.links.buckets.Size()+s.claimants.sets.Size()+s.cards.cards.Size()))

	// 1 link bucket, 1 claimant set and 1 card group, in pages of 2.
	deleted, done := s.Purge(c, 2)
	expectInt(t, 2, int64(deleted))
	expectTrue(t, !done && !c.Purged, "first page")
	deleted, done = s.Purge(c, 2)
	expectInt(t, 1, int64(deleted))
	expectTrue(t, done && c.Purged, "purged")
	expectTrue(t, s.Link(c, testKey("a", "1")) == nil, "links purged")
	expectTrue(t, !s.HasClaimed(c, carol), "claimants purged")
	expectPanic(t, "unchecked purge", func() { s.Purge(c, 1) })
	expectPanic(t, "unchecked purge", func() { s.Purge(other, 1) })
	expectPanic(t, "nil campaign", func() { s.Purge(nil, 1) })

	// The other campaign is untouched.
	expectString(t, testCard, s.Card(other, s.Link(other, testKey("a", "1"))))
	expectInt(t, 3, int64(s.links.buckets.Size()+s.claimants.sets.Size()+s.cards.cards.Size()))

	_, err = s.AddLinks(c, newEntries(c, testKey("c", "1")), startTime)
	expectError(t, err, fault.CodeInactive, "closed")

	expectPanic(t, "unchecked close", func() { s.Close(c, alice, startTime, 0) })
	expectPanic(t, "unchecked close", func() { s.Close(other, carol, startTime, 0) })
	expectPanic(t, "unchecked close", func() { s.Close(other, carol, endTime, 0) })
	expectPanic(t, "refund out of range", func() { s.Close(other, alice, startTime, 3) })
	expectPanic(t, "nil campaign", func() { s.Close(nil, alice, startTime, 0) })

	// The creator closes after the claim window too.
	s.Close(other, alice, endTime, 0)
	expectInt(t, 0, s.Reserves().Of(campaign.NativeDenom))
	expectPanic(t, "purge limit must be positive", func() { s.Purge(other, 0) })

	// A purge that deletes exactly what is left completes.
	deleted, done = s.Purge(other, 3)
	expectInt(t, 3, int64(deleted))
	expectTrue(t, done && other.Purged, "other purged")
	expectInt(t, 0, int64(s.links.buckets.Size()+s.claimants.sets.Size()+s.cards.cards.Size()))
}

func TestStore_ClaimFees(t *testing.T) {
	s := New()
	params := campaign.Params{
		Creator: alice, Title: "Gifts", Asset: campaign.NativeDenom, Mode: campaign.ModeFixed.String(),
		Pot: 4, MaxClaims: 4, ClaimEnd: endTime, CardLength: len(testCard), ClaimFee: 10,
	}
	c, err := campaign.New(params, startTime)
	expectNoError(t, err)

	// Open books the pot and the claim fees of every gift as ugnot reserves.
	s.Open(c)
	expectInt(t, 40, c.FeeReserve)
	expectInt(t, 44, s.Reserves().Of(campaign.NativeDenom))

	s.TopUp(c, 1, 1, startTime)
	expectInt(t, 50, c.FeeReserve)
	expectInt(t, 55, s.Reserves().Of(campaign.NativeDenom))

	expectInt(t, 10, s.PayClaimFee(c))
	expectInt(t, 40, c.FeeReserve)
	expectInt(t, 45, s.Reserves().Of(campaign.NativeDenom))

	// Close refunds the unpaid fees in full with the gifts.
	s.Close(c, alice, startTime, c.GiftReserve)
	expectInt(t, 40, c.RefundedFee)
	expectInt(t, 0, c.FeeReserve)
	expectInt(t, 0, s.Reserves().Of(campaign.NativeDenom))
	expectPanic(t, "claim fee exceeds the fee reserve", func() { s.PayClaimFee(c) })
	expectPanic(t, "nil campaign", func() { s.PayClaimFee(nil) })
}

// addError is the error of an AddLinks result.
func addError(_ int64, err error) error {
	return err
}

// claimError is the error of a Claim result.
func claimError(_ string, err error) error {
	return err
}

// insertCampaign saves a new fixed campaign of creator.
func insertCampaign(t *testing.T, campaigns *CampaignStore, creator address) *campaign.Campaign {
	t.Helper()

	created := newCampaign(t, campaign.ModeFixed, 1, 1)
	created.Creator = creator
	campaigns.insert(created)

	return created
}

// joinIDs formats ids as "1,2,3".
func joinIDs(ids []uint64) string {
	parts := make([]string, len(ids))
	for index, id := range ids {
		parts[index] = strconv.FormatUint(id, 10)
	}

	return strings.Join(parts, ",")
}

// creatorIDs lists the ids IterateByCreator visits.
func creatorIDs(campaigns *CampaignStore, creator address, limit int) string {
	return creatorPage(campaigns, creator, 0, limit)
}

// creatorPage lists the ids IterateByCreator visits below beforeID.
func creatorPage(campaigns *CampaignStore, creator address, beforeID uint64, limit int) string {
	var ids []uint64

	campaigns.IterateByCreator(creator, beforeID, limit, func(c *campaign.Campaign) bool {
		ids = append(ids, c.ID)

		return false
	})

	return joinIDs(ids)
}

func TestCampaignStore_InsertAndGet(t *testing.T) {
	campaigns := newCampaignStore()
	expectInt(t, 0, int64(campaigns.Count()))
	expectTrue(t, campaigns.Get(0) == nil, "id 0")
	expectTrue(t, campaigns.Get(1) == nil, "nothing saved")

	first := insertCampaign(t, campaigns, alice)
	second := insertCampaign(t, campaigns, bob)

	expectInt(t, 1, int64(first.ID))
	expectInt(t, 2, int64(second.ID))
	expectInt(t, 2, int64(campaigns.Count()))
	expectTrue(t, campaigns.Get(2) == second, "second stored")
	expectTrue(t, campaigns.Get(3) == nil, "beyond the last id")

	expectPanic(t, "campaign already saved", func() { campaigns.insert(first) })

	campaigns.lastID = ^uint64(0)

	expectPanic(t, "campaign ids exhausted", func() { campaigns.insert(newCampaign(t, campaign.ModeFixed, 1, 1)) })
}

func TestCampaignStore_GetCorrupt(t *testing.T) {
	campaigns := newCampaignStore()
	first := insertCampaign(t, campaigns, alice)
	insertCampaign(t, campaigns, alice)

	campaigns.byID.Remove(decimalKey(2))
	expectTrue(t, campaigns.Get(2) == nil, "missing record")

	campaigns.byID.Set(decimalKey(2), "corrupt")
	expectPanic(t, "corrupt campaign", func() { campaigns.Get(2) })

	campaigns.byID.Set(decimalKey(2), first)
	expectPanic(t, "corrupt campaign", func() { campaigns.Get(2) })

	var empty *campaign.Campaign

	campaigns.byID.Set(decimalKey(2), empty)
	expectPanic(t, "corrupt campaign", func() { campaigns.Get(2) })
}

func TestCampaignStore_CreatorLimits(t *testing.T) {
	campaigns := newCampaignStore()
	for index := 0; index < MaxPageSize+1; index++ {
		insertCampaign(t, campaigns, alice)
	}

	expectString(t, "101", creatorIDs(campaigns, alice, 1))
	expectInt(t, int64(MaxPageSize), int64(strings.Count(creatorIDs(campaigns, alice, MaxPageSize+1), ",")+1))
	expectInt(t, int64(MaxPageSize), int64(strings.Count(creatorIDs(campaigns, alice, 0), ",")+1))
	expectString(t, "101,100,99", creatorIDs(campaigns, alice, 3))
}

func TestCampaignStore_IterateByCreator(t *testing.T) {
	campaigns := newCampaignStore()
	insertCampaign(t, campaigns, alice)
	insertCampaign(t, campaigns, bob)
	insertCampaign(t, campaigns, alice)
	insertCampaign(t, campaigns, carol)

	expectString(t, "3,1", creatorIDs(campaigns, alice, 0))
	expectString(t, "3", creatorIDs(campaigns, alice, 1))
	expectString(t, "2", creatorIDs(campaigns, bob, 0))
	expectString(t, "", creatorIDs(campaigns, dave, 0))
	expectString(t, "", creatorIDs(campaigns, "", 0))

	// Pages below beforeID: the id itself is excluded,
	// and ids above it of other creators never leak in.
	insertCampaign(t, campaigns, alice)
	expectString(t, "5,3,1", creatorIDs(campaigns, alice, 0))
	expectString(t, "5,3", creatorPage(campaigns, alice, 0, 2))
	expectString(t, "1", creatorPage(campaigns, alice, 3, 2))
	expectString(t, "3,1", creatorPage(campaigns, alice, 4, 0))
	expectString(t, "", creatorPage(campaigns, alice, 1, 0))
	expectString(t, "5,3,1", creatorPage(campaigns, alice, 99, 0))
	expectString(t, "", creatorPage(campaigns, bob, 2, 0))
	expectString(t, "2", creatorPage(campaigns, bob, 3, 0))

	visited := 0

	campaigns.IterateByCreator(alice, 0, 0, func(*campaign.Campaign) bool {
		visited++

		return true
	})
	expectInt(t, 1, int64(visited))

	campaigns.IterateByCreator(alice, 0, 0, nil)

	campaigns.byCreator.Set(campaigns.creatorKey(alice, 9), uint64(9))
	expectPanic(t, "indexed campaign missing", func() { creatorIDs(campaigns, alice, 0) })

	campaigns.byCreator.Set(campaigns.creatorKey(alice, 9), "corrupt")
	expectPanic(t, "corrupt creator index", func() { creatorIDs(campaigns, alice, 0) })
}

func TestCampaignStore_Keys(t *testing.T) {
	campaigns := newCampaignStore()

	expectString(t, "g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh/00000000000000000007", campaigns.creatorKey(alice, 7))
}

func TestCampaignStore_PageSize(t *testing.T) {
	campaigns := newCampaignStore()

	expectInt(t, MaxPageSize, int64(campaigns.pageSize(0)))
	expectInt(t, MaxPageSize, int64(campaigns.pageSize(-5)))
	expectInt(t, 1, int64(campaigns.pageSize(1)))
	expectInt(t, MaxPageSize, int64(campaigns.pageSize(MaxPageSize)))
	expectInt(t, MaxPageSize, int64(campaigns.pageSize(MaxPageSize+1)))
}

func TestReserveBook_Change(t *testing.T) {
	book := newReserveBook()
	expectInt(t, 0, book.Of(campaign.NativeDenom))

	book.Change(campaign.NativeDenom, 0)
	expectTrue(t, !book.amounts.Has(campaign.NativeDenom), "zero change stores nothing")

	book.Change(campaign.NativeDenom, 5)
	book.Change(tokenKey, 3)
	book.Change(campaign.NativeDenom, 2)
	expectInt(t, 7, book.Of(campaign.NativeDenom))

	book.Change(campaign.NativeDenom, -7)
	expectInt(t, 0, book.Of(campaign.NativeDenom))
	expectTrue(t, !book.amounts.Has(campaign.NativeDenom), "a zero reserve is removed")

	expectPanic(t, "reserve of "+tokenKey+" would go negative", func() { book.Change(tokenKey, -4) })
	expectPanic(t, "would go negative", func() { book.Change(campaign.NativeDenom, -1) })
	expectInt(t, 3, book.Of(tokenKey))

	book.Change(tokenKey, maxInt64-3)
	expectInt(t, maxInt64, book.Of(tokenKey))
	expectPanic(t, "reserve of "+tokenKey+" overflows", func() { book.Change(tokenKey, 1) })
	expectPanic(t, "reserve of "+tokenKey+" overflows", func() { book.Change(tokenKey, maxInt64) })
	book.Change(tokenKey, -maxInt64)
	expectInt(t, 0, book.Of(tokenKey))
	book.Change(tokenKey, maxInt64)
	expectInt(t, maxInt64, book.Of(tokenKey))
	expectPanic(t, "would go negative", func() { book.Change(campaign.NativeDenom, -maxInt64-1) })

	book.amounts.Set("corrupt", "1")
	expectPanic(t, "corrupt reserve", func() { book.Of("corrupt") })
}

func TestReserveBook_Iterate(t *testing.T) {
	book := newReserveBook()
	book.Change(tokenKey, 3)
	book.Change(campaign.NativeDenom, 5)

	visited := ""

	book.Iterate(func(asset string, amount int64) bool {
		visited += asset + "=" + strconv.FormatInt(amount, 10) + ";"

		return false
	})
	expectString(t, tokenKey+"=3;ugnot=5;", visited)

	count := 0

	book.Iterate(func(string, int64) bool {
		count++

		return true
	})
	expectInt(t, 1, int64(count))

	visited = ""

	book.IterateAfter(tokenKey, func(asset string, _ int64) bool {
		visited += asset + ";"

		return false
	})
	expectString(t, "ugnot;", visited)

	visited = ""

	book.IterateAfter("a", func(asset string, _ int64) bool {
		visited += asset + ";"

		return false
	})
	expectString(t, tokenKey+";ugnot;", visited)

	book.Iterate(nil)

	book.amounts.Set("corrupt", "1")
	expectPanic(t, "corrupt reserve", func() { book.Iterate(func(string, int64) bool { return false }) })
}

func TestDecimalKey(t *testing.T) {
	expectString(t, "00000000000000000000", decimalKey(0))
	expectString(t, "00000000000000000042", decimalKey(42))
	expectString(t, "00000000000000000009", decimalKey(9))
	expectString(t, "10000000000000000000", decimalKey(10_000_000_000_000_000_000))
	expectString(t, "18446744073709551615", decimalKey(^uint64(0)))
	expectTrue(t, decimalKey(9) < decimalKey(10), "keys sort numerically")
	expectInt(t, 20, int64(len(zeros)))
}

func TestRemoveCampaignKeys(t *testing.T) {
	tree := bptree.NewBPTree32()
	c := savedCampaign(t, campaign.ModeFixed, 1, 1, 1)

	tree.Set("00000000000000000001/0", 1)
	tree.Set("00000000000000000001/f", 2)
	tree.Set("00000000000000000010/", 3)
	tree.Set("00000000000000000001", 4)

	expectTrue(t, hasCampaignKeys(tree, c), "has keys")
	expectInt(t, 1, int64(removeCampaignKeys(tree, c, 1)))
	expectInt(t, 3, int64(tree.Size()))
	expectInt(t, 1, int64(removeCampaignKeys(tree, c, 5)))
	expectInt(t, 2, int64(tree.Size()))
	expectInt(t, 0, int64(removeCampaignKeys(tree, c, 5)))
	expectTrue(t, !hasCampaignKeys(tree, c), "no keys left")
}
