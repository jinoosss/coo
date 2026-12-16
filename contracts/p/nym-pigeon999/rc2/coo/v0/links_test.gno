package coo

import (
	"strings"
	"testing"

	"gno.land/p/nym-pigeon999/rc2/coo/campaign/v0"
	"gno.land/p/nym-pigeon999/rc2/coo/fault/v0"
	"gno.land/p/nym-pigeon999/rc2/coo/linkkey/v0"
)

// savedCampaign returns a campaign of mode with id set, outside any store.
func savedCampaign(t *testing.T, mode campaign.Mode, pot, maxClaims int64, id uint64) *campaign.Campaign {
	t.Helper()

	created := newCampaign(t, mode, pot, maxClaims)
	created.ID = id

	return created
}

func TestLinkStore_AddAndGet(t *testing.T) {
	links := newLinkStore()
	c := savedCampaign(t, campaign.ModeFixed, 10, 10, 1)
	other := savedCampaign(t, campaign.ModeFixed, 10, 10, 2)

	expectNoError(t, links.Add(c, testKey("b", "1"), "", 0))
	expectNoError(t, links.Add(c, testKey("a", "1"), "", 1))
	expectNoError(t, links.Add(other, testKey("a", "1"), "", 0))
	expectInt(t, 2, int64(links.buckets.Size()))

	err := links.Add(c, testKey("a", "1"), "", 2)
	expectError(t, err, fault.CodeInvalidArgument, "duplicate public key")

	link := links.Get(c, testKey("a", "1"))
	expectInt(t, 1, link.Sequence)
	expectInt(t, 1, link.Amount)
	expectTrue(t, links.Get(c, testKey("a", "2")) == nil, "unknown key")
	expectTrue(t, links.Get(c, "a1") == nil, "short key")
	expectTrue(t, links.Get(nil, testKey("a", "1")) == nil, "nil campaign")
	expectTrue(t, links.Get(savedCampaign(t, campaign.ModeFixed, 1, 1, 3), testKey("a", "1")) == nil,
		"campaign without links")

	expectPanic(t, "unnormalized public key", func() { expectNoError(t, links.Add(c, "a1", "", 3)) })
	expectPanic(t, "sequence out of range", func() { expectNoError(t, links.Add(c, testKey("c", "1"), "", -1)) })
	expectPanic(t, "sequence out of range", func() {
		expectNoError(t, links.Add(c, testKey("c", "1"), "", campaign.MaxSequence+1))
	})
	expectPanic(t, "seal does not match the mode", func() {
		expectNoError(t, links.Add(c, testKey("c", "1"), testSeal("1"), 3))
	})

	sealed := savedCampaign(t, campaign.ModeSealed, 10, 10, 4)
	expectPanic(t, "seal does not match the mode", func() {
		expectNoError(t, links.Add(sealed, testKey("c", "1"), "", 3))
	})
	expectNoError(t, links.Add(sealed, testKey("c", "1"), testSeal("1"), campaign.MaxSequence))
	expectInt(t, campaign.MaxSequence, links.Get(sealed, testKey("c", "1")).Sequence)
}

func TestLinkStore_BucketKey(t *testing.T) {
	links := newLinkStore()
	c := savedCampaign(t, campaign.ModeFixed, 1, 1, 12)

	expectString(t, "00000000000000000012/", links.bucketKey(c, testKey("a", "1")))

	c.ShardDepth = 1
	expectString(t, "00000000000000000012/a", links.bucketKey(c, testKey("a", "1")))
	expectString(t, "00000000000000000012/0", links.bucketKey(c, testKey("0", "1")))
	expectTrue(t, links.bucketKey(c, testKey("f", "f")) < "000000000000000000120",
		"shard keys fall inside the campaign range")

	c.ShardDepth = 2
	expectString(t, "00000000000000000012/a1", links.bucketKey(c, testKey("a", "1")))
	expectTrue(t, links.bucketKey(c, testKey("f", "f")) < "000000000000000000120",
		"deep shard keys fall inside the campaign range")
}

func TestLinkStore_AddCapacity(t *testing.T) {
	links := newLinkStore()
	c := savedCampaign(t, campaign.ModeFixed, 10, 10, 1)
	bucket := fullBucket(maxBucketKeys-1, true)
	links.buckets.Set(links.bucketKey(c, testKey("a", "1")), bucket)

	expectNoError(t, links.Add(c, testKey("a", "e"), "", 999))
	expectInt(t, maxBucketKeys, int64(bucket.size()))
	bucket.checkColumns()

	err := links.Add(c, testKey("a", "f"), "", 1000)
	expectError(t, err, fault.CodeInvalidArgument,
		"this campaign can register at most 256 link keys over its lifetime, revoked ones included")
	expectInt(t, maxBucketKeys, int64(bucket.size()))

	// Once sharded, the limit holds per key prefix.
	c.ShardDepth = 1
	links.buckets.Set(links.bucketKey(c, testKey("a", "1")), bucket)

	err = links.Add(c, testKey("a", "f"), "", 1000)
	expectError(t, err, fault.CodeInvalidArgument, "too many keys starting with a: a campaign registers at most "+
		"256 link keys per 1-hex-char prefix over its lifetime, revoked ones included")
}

func TestLinkStore_CorruptBucket(t *testing.T) {
	links := newLinkStore()
	c := savedCampaign(t, campaign.ModeFixed, 10, 10, 1)

	links.buckets.Set(links.bucketKey(c, testKey("a", "1")), "corrupt")
	expectPanic(t, "corrupt link bucket", func() { links.Get(c, testKey("a", "1")) })
	expectPanic(t, "corrupt link bucket", func() { links.Iterate(c, "", func(*campaign.Link) bool { return false }) })

	c.ShardDepth = 1

	expectPanic(t, "corrupt link bucket", func() { links.reshard(c, 0) })

	var empty *linkBucket

	links.buckets.Set(links.bucketKey(c, testKey("a", "1")), empty)
	expectPanic(t, "corrupt link bucket", func() { links.Get(c, testKey("a", "1")) })
}

func TestLinkStore_MarkClaimed(t *testing.T) {
	links := newLinkStore()
	c := savedCampaign(t, campaign.ModeFixed, 10, 10, 1)
	expectNoError(t, links.Add(c, testKey("a", "1"), "", 0))

	links.MarkClaimed(c, &campaign.Link{PublicKey: testKey("a", "1"), Recipient: carol, Keeper: bob, ClaimedAt: 7})

	claimed := links.Get(c, testKey("a", "1"))
	expectTrue(t, claimed.Claimed && claimed.Recipient == carol && claimed.Keeper == bob, "claimed")
	expectInt(t, 7, claimed.ClaimedAt)

	expectPanic(t, "link state mismatch", func() {
		links.MarkClaimed(c, &campaign.Link{PublicKey: testKey("a", "1"), Recipient: carol, Keeper: bob})
	})
	expectPanic(t, "only single-use links", func() { links.MarkClaimed(c, nil) })
	expectPanic(t, "link disappeared", func() {
		links.MarkClaimed(c, &campaign.Link{PublicKey: testKey("a", "2"), Recipient: carol, Keeper: bob})
	})
	expectPanic(t, "link disappeared", func() {
		links.MarkClaimed(c, &campaign.Link{PublicKey: testKey("b", "2"), Recipient: carol, Keeper: bob})
	})
	expectPanic(t, "unnormalized public key", func() { links.MarkClaimed(c, &campaign.Link{PublicKey: "a"}) })

	shared := savedCampaign(t, campaign.ModeShared, 10, 10, 2)
	expectNoError(t, links.Add(shared, testKey("a", "1"), "", 0))
	expectPanic(t, "only single-use links", func() {
		links.MarkClaimed(shared, &campaign.Link{PublicKey: testKey("a", "1")})
	})
}

func TestLinkStore_MarkRevoked(t *testing.T) {
	links := newLinkStore()
	c := savedCampaign(t, campaign.ModeFixed, 10, 10, 1)
	expectNoError(t, links.Add(c, testKey("a", "1"), "", 0))

	links.MarkRevoked(c, testKey("a", "1"))
	expectTrue(t, links.Get(c, testKey("a", "1")).Revoked, "revoked")
	expectPanic(t, "link state mismatch", func() { links.MarkRevoked(c, testKey("a", "1")) })
	expectPanic(t, "link disappeared", func() { links.MarkRevoked(c, testKey("a", "2")) })
}

func TestLinkStore_Iterate(t *testing.T) {
	links := newLinkStore()
	c := savedCampaign(t, campaign.ModeFixed, 10, 10, 1)
	other := savedCampaign(t, campaign.ModeFixed, 10, 10, 2)
	c.ShardDepth = 1

	for index, key := range []string{testKey("c", "1"), testKey("a", "2"), testKey("a", "1"), testKey("b", "1")} {
		expectNoError(t, links.Add(c, key, "", int64(index)))
	}

	expectNoError(t, links.Add(other, testKey("0", "0"), "", 0))
	expectInt(t, 4, int64(links.buckets.Size()))

	collect := func(after string, limit int) string {
		got := ""

		links.Iterate(c, after, func(link *campaign.Link) bool {
			got += link.PublicKey[:2]

			return len(got) >= 2*limit
		})

		return got
	}

	expectString(t, "a1a2b1c1", collect("", 10))
	expectString(t, "a1", collect("", 1))
	expectString(t, "a2b1", collect(testKey("a", "1"), 2))
	expectString(t, "b1c1", collect(testKey("a", "2"), 10))
	expectString(t, "c1", collect(testKey("b", "5"), 10))
	expectString(t, "", collect(testKey("c", "1"), 10))
	expectString(t, "", collect(testKey("f", "f"), 10))

	links.Iterate(c, "", nil)
	links.Iterate(nil, "", func(*campaign.Link) bool {
		t.Fatal("nil campaign has no links")

		return true
	})
}

func TestLinkStore_Reshard(t *testing.T) {
	links := newLinkStore()
	c := savedCampaign(t, campaign.ModeSealed, 100, 10, 1)
	keys := []string{testKey("f", "1"), testKey("0", "1"), testKey("a", "2"), testKey("a", "1"), testKey("f", "0")}

	for index, key := range keys {
		expectNoError(t, links.Add(c, key, testSeal(key[1:2]), int64(index)))
	}

	links.MarkRevoked(c, testKey("a", "2"))
	links.MarkClaimed(c, &campaign.Link{PublicKey: testKey("f", "0"), Recipient: carol, Keeper: bob, Amount: 9})

	expectPanic(t, "reshard to a shallower depth", func() { links.reshard(c, 0) })

	c.SetShardDepth(1)
	links.reshard(c, 0)
	expectInt(t, 3, int64(links.buckets.Size()))

	expected := map[string]string{
		"0": testKey("0", "1"),
		"a": testKey("a", "1") + testKey("a", "2"),
		"f": testKey("f", "0") + testKey("f", "1"),
	}
	for shard, shardKeys := range expected {
		value := links.buckets.Get(links.bucketKey(c, shard))
		bucket := value.(*linkBucket)
		bucket.checkColumns()
		expectString(t, shardKeys, bucket.keys)
	}

	expectTrue(t, links.Get(c, testKey("a", "2")).Revoked, "revoked survives")

	claimed := links.Get(c, testKey("f", "0"))
	expectTrue(t, claimed.Claimed && claimed.Recipient == carol, "claim survives")
	expectInt(t, 9, claimed.Amount)
	expectString(t, testSeal("1"), links.Get(c, testKey("f", "1")).Seal)
	expectInt(t, 0, links.Get(c, testKey("f", "1")).Sequence)

	// Deeper shards split the first-char buckets by the second char.
	c.SetShardDepth(2)
	expectPanic(t, "bucket of another depth", func() { links.reshard(c, 0) })
	links.reshard(c, 1)
	expectInt(t, 5, int64(links.buckets.Size()))
	expectString(t, testKey("a", "1"), links.buckets.Get(links.bucketKey(c, testKey("a", "1"))).(*linkBucket).keys)
	expectTrue(t, links.Get(c, testKey("a", "2")).Revoked, "revoked survives a deeper reshard")
	expectTrue(t, links.Get(c, testKey("f", "0")).Claimed, "claim survives a deeper reshard")

	collected := ""
	links.Iterate(c, "", func(link *campaign.Link) bool {
		collected += link.PublicKey[:2]

		return false
	})
	expectString(t, "01a1a2f0f1", collected)

	// A campaign without links has nothing to move.
	empty := savedCampaign(t, campaign.ModeFixed, 10, 10, 2)
	empty.ShardDepth = 1
	links.reshard(empty, 0)
	expectInt(t, 5, int64(links.buckets.Size()))

	corrupt := &linkBucket{keys: testKey("a", "1")}
	unsharded := savedCampaign(t, campaign.ModeFixed, 10, 10, 3)
	links.buckets.Set(links.bucketKey(unsharded, ""), corrupt)
	unsharded.ShardDepth = 1

	expectPanic(t, "corrupt link bucket", func() { links.reshard(unsharded, 0) })
}

func TestLinkStore_Purge(t *testing.T) {
	links := newLinkStore()
	c := savedCampaign(t, campaign.ModeFixed, 10, 10, 1)
	neighbour := savedCampaign(t, campaign.ModeFixed, 10, 10, 10)
	c.ShardDepth = 1

	expectNoError(t, links.Add(c, testKey("a", "1"), "", 0))
	expectNoError(t, links.Add(c, testKey("b", "1"), "", 1))
	expectNoError(t, links.Add(neighbour, testKey("a", "1"), "", 0))

	expectInt(t, 2, int64(removeCampaignKeys(links.buckets, c, 10)))
	expectInt(t, 0, int64(removeCampaignKeys(links.buckets, c, 10)))
	expectTrue(t, links.Get(neighbour, testKey("a", "1")) != nil, "neighbour kept")
}

// fullBucket is a bucket of size open links numberedKey("a", 0..size-1),
// with blank claim records when withRecords.
func fullBucket(size int, withRecords bool) *linkBucket {
	bucket := &linkBucket{}
	keys := make([]string, size)
	sequences := make([]string, size)

	for index := 0; index < size; index++ {
		keys[index] = numberedKey("a", index)
		sequences[index] = bucket.encodeNumber(int64(index), sequenceLength)
	}

	bucket.keys = strings.Join(keys, "")
	bucket.flags = strings.Repeat(string(rune(flagOpen)), size)
	bucket.sequences = strings.Join(sequences, "")

	if withRecords {
		bucket.records = strings.Repeat(" ", size*recordLength)
	}

	return bucket
}

func TestLinkBucket_LayoutWidths(t *testing.T) {
	// The keeper's economics depend on these per-link byte counts.
	expectInt(t, 16, amountLength)
	expectInt(t, 6, sequenceLength)
	expectInt(t, 10, claimTimeLength)
	expectInt(t, 90, recordLength)
	expectInt(t, 48, linkkey.SealLength)
	expectInt(t, 64, linkkey.PublicKeyLength)

	fixed := &linkBucket{}
	expectNoError(t, fixed.insert(testKey("a", "1"), "", 7, true))
	expectInt(t, 64+1+6+90, int64(len(fixed.keys+fixed.flags+fixed.sequences+fixed.records)))

	sealed := &linkBucket{}
	expectNoError(t, sealed.insert(testKey("a", "1"), testSeal("b"), 7, true))
	expectInt(t, 64+1+6+48+16+90, int64(len(sealed.keys+sealed.flags+sealed.sequences+sealed.seals+
		sealed.amounts+sealed.records)))

	shared := &linkBucket{}
	expectNoError(t, shared.insert(testKey("a", "1"), "", 7, false))
	expectInt(t, 64+1+6, int64(len(shared.keys+shared.flags+shared.sequences+shared.seals+shared.amounts+
		shared.records)))
	expectString(t, "000007", shared.sequences)
}

func TestLinkBucket_InsertKeepsColumnsSorted(t *testing.T) {
	bucket := &linkBucket{}
	keys := []string{testKey("b", "1"), testKey("a", "1"), testKey("c", "1"), testKey("a", "2")}
	seals := []string{testSeal("1"), testSeal("2"), testSeal("3"), testSeal("4")}

	for index, key := range keys {
		expectNoError(t, bucket.insert(key, seals[index], int64(index), true))
	}

	order := []int{1, 3, 0, 2}
	for position, index := range order {
		expectString(t, keys[index], bucket.key(position))
		expectString(t, seals[index], bucket.seals[position*linkkey.SealLength:(position+1)*linkkey.SealLength])
		expectString(t, bucket.encodeNumber(int64(index), sequenceLength),
			bucket.sequences[position*sequenceLength:(position+1)*sequenceLength])
	}

	expectString(t, strings.Repeat("0", 4*amountLength), bucket.amounts)
	expectString(t, "0000", bucket.flags)

	index, found := bucket.find(testKey("b", "1"))
	expectTrue(t, found && index == 2, "found b")

	index, found = bucket.find(testKey("b", "0"))
	expectTrue(t, !found && index == 2, "b0 goes before b1")

	index, found = bucket.find(testKey("f", "0"))
	expectTrue(t, !found && index == 4, "f0 goes last")

	err := bucket.insert(testKey("a", "1"), testSeal("1"), 9, true)
	expectError(t, err, fault.CodeInvalidArgument, "duplicate public key "+testKey("a", "1"))
}

func TestLinkBucket_InsertInvariants(t *testing.T) {
	expectPanic(t, "bad seal width", func() {
		expectNoError(t, (&linkBucket{}).insert(testKey("a", "1"), "abc", 0, true))
	})

	sealed := &linkBucket{}
	expectNoError(t, sealed.insert(testKey("a", "1"), testSeal("1"), 0, true))
	expectPanic(t, "seal column mismatch", func() {
		expectNoError(t, sealed.insert(testKey("a", "2"), "", 1, true))
	})
	expectPanic(t, "record column mismatch", func() {
		expectNoError(t, sealed.insert(testKey("a", "2"), testSeal("1"), 1, false))
	})

	unsealed := &linkBucket{}
	expectNoError(t, unsealed.insert(testKey("a", "1"), "", 0, false))
	expectPanic(t, "seal column mismatch", func() {
		expectNoError(t, unsealed.insert(testKey("a", "2"), testSeal("1"), 1, false))
	})
	expectPanic(t, "record column mismatch", func() {
		expectNoError(t, unsealed.insert(testKey("a", "2"), "", 1, true))
	})
	expectPanic(t, "stored number too wide", func() {
		expectNoError(t, unsealed.insert(testKey("a", "2"), "", campaign.MaxSequence+1, false))
	})
}

func TestLinkBucket_CheckColumns(t *testing.T) {
	corruptions := map[string]func(bucket *linkBucket){
		"corrupt link keys":    func(bucket *linkBucket) { bucket.keys += "a" },
		"corrupt link bucket":  func(bucket *linkBucket) { bucket.flags += "0" },
		"corrupt link seals":   func(bucket *linkBucket) { bucket.seals += "0" },
		"corrupt link amounts": func(bucket *linkBucket) { bucket.amounts += "0" },
		"corrupt link records": func(bucket *linkBucket) { bucket.records += " " },
	}

	for detail, corrupt := range corruptions {
		bucket := &linkBucket{}
		expectNoError(t, bucket.insert(testKey("a", "1"), testSeal("1"), 0, true))
		bucket.checkColumns()
		corrupt(bucket)
		expectPanic(t, detail, bucket.checkColumns)
	}

	sequences := &linkBucket{}
	expectNoError(t, sequences.insert(testKey("a", "1"), "", 0, true))
	sequences.sequences += "0"
	expectPanic(t, "corrupt link bucket", sequences.checkColumns)
}

func TestLinkBucket_Link(t *testing.T) {
	c := newCampaign(t, campaign.ModeFixed, 10, 5)
	bucket := &linkBucket{}
	expectNoError(t, bucket.insert(testKey("a", "1"), "", 3, true))
	expectNoError(t, bucket.insert(testKey("a", "2"), "", 4, true))

	open := bucket.link(c, 0)
	expectString(t, testKey("a", "1"), open.PublicKey)
	expectInt(t, 2, open.Amount)
	expectInt(t, 3, open.Sequence)
	expectTrue(t, !open.Claimed && !open.Revoked && open.Seal == "", "open link")

	bucket.setFlag(1, flagRevoked)
	expectTrue(t, bucket.link(c, 1).Revoked, "revoked link")
	expectString(t, "0r", bucket.flags)

	expectPanic(t, "link index out of range", func() { bucket.link(c, 2) })
	expectPanic(t, "link index out of range", func() { bucket.link(c, -1) })

	bucket.setFlag(1, 'x')
	expectPanic(t, "corrupt link flag", func() { bucket.link(c, 1) })

	bucket.setFlag(1, flagClaimed)
	expectPanic(t, "corrupt claim time", func() { bucket.link(c, 1) })

	bucket.records = bucket.records[:recordLength]

	expectPanic(t, "missing claim record", func() { bucket.link(c, 1) })

	bucket.sequences = "00000g000004"

	expectPanic(t, "corrupt stored number", func() { bucket.link(c, 0) })
}

func TestLinkBucket_WriteClaim(t *testing.T) {
	c := newCampaign(t, campaign.ModeSealed, 100, 5)
	bucket := &linkBucket{}
	expectNoError(t, bucket.insert(testKey("a", "1"), testSeal("1"), 0, true))
	expectNoError(t, bucket.insert(testKey("a", "2"), testSeal("2"), 1, true))

	// The claim time takes up to claimTimeLength (10) digits.
	claim := &campaign.Link{Recipient: carol, Keeper: bob, ClaimedAt: 9_999_999_999, Amount: 255}
	bucket.writeClaim(1, claim)
	bucket.checkColumns()

	claimed := bucket.link(c, 1)
	expectTrue(t, claimed.Claimed && claimed.Recipient == carol && claimed.Keeper == bob, "claim decoded")
	expectInt(t, 9_999_999_999, claimed.ClaimedAt)
	expectInt(t, 255, claimed.Amount)
	expectString(t, "00000000000000ff", bucket.amounts[amountLength:])
	expectString(t, strings.Repeat(" ", recordLength), bucket.records[:recordLength])
	expectInt(t, 0, bucket.link(c, 0).Amount)

	expectPanic(t, "link state mismatch", func() { bucket.writeClaim(1, claim) })
	expectPanic(t, "claim time too large", func() {
		bucket.writeClaim(0, &campaign.Link{Recipient: carol, Keeper: bob, ClaimedAt: 10_000_000_000, Amount: 1})
	})
	expectPanic(t, "recipient address too long", func() {
		bucket.writeClaim(0, &campaign.Link{Recipient: carol + "x", Keeper: bob})
	})
	expectPanic(t, "keeper address too long", func() {
		bucket.writeClaim(0, &campaign.Link{Recipient: carol, Keeper: bob + "x"})
	})
	expectPanic(t, "negative claim fields", func() {
		bucket.writeClaim(0, &campaign.Link{Recipient: carol, Keeper: bob, ClaimedAt: -1})
	})
	expectPanic(t, "negative claim fields", func() {
		bucket.writeClaim(0, &campaign.Link{Recipient: carol, Keeper: bob, Amount: -1})
	})

	unsealed := &linkBucket{}
	expectNoError(t, unsealed.insert(testKey("a", "1"), "", 0, false))
	expectPanic(t, "claim record does not fit its slot", func() {
		unsealed.writeClaim(0, &campaign.Link{Recipient: carol, Keeper: bob})
	})

	fixed := &linkBucket{}
	expectNoError(t, fixed.insert(testKey("a", "1"), "", 0, true))
	fixed.writeClaim(0, &campaign.Link{Recipient: carol, Keeper: bob, ClaimedAt: 0, Amount: 3})
	expectString(t, "", fixed.amounts)
	expectInt(t, 0, fixed.link(c, 0).ClaimedAt)
}

func TestLinkBucket_AppendFrom(t *testing.T) {
	source := &linkBucket{}
	expectNoError(t, source.insert(testKey("a", "1"), testSeal("1"), 0, true))
	expectNoError(t, source.insert(testKey("b", "1"), testSeal("2"), 1, true))

	target := &linkBucket{}
	target.appendFrom(source, 1)
	target.checkColumns()
	expectString(t, testKey("b", "1"), target.keys)
	expectString(t, testSeal("2"), target.seals)
	expectString(t, "000001", target.sequences)

	shared := &linkBucket{}
	expectNoError(t, shared.insert(testKey("a", "1"), "", 5, false))

	sharedTarget := &linkBucket{}
	sharedTarget.appendFrom(shared, 0)
	sharedTarget.checkColumns()
	expectString(t, "", sharedTarget.records+sharedTarget.seals+sharedTarget.amounts)
}

func TestLinkBucket_Find(t *testing.T) {
	empty := &linkBucket{}
	index, found := empty.find(testKey("a", "1"))
	expectTrue(t, !found && index == 0, "empty bucket")

	bucket := fullBucket(3, false)
	for position := 0; position < 3; position++ {
		index, found = bucket.find(numberedKey("a", position))
		expectTrue(t, found && index == position, "stored key found")
	}

	index, found = bucket.find(testKey("0", "0"))
	expectTrue(t, !found && index == 0, "before the first key")

	index, found = bucket.find(testKey("b", "0"))
	expectTrue(t, !found && index == 3, "after the last key")

	index, found = bucket.find("")
	expectTrue(t, !found && index == 0, "empty key")
}

func TestLinkBucket_Numbers(t *testing.T) {
	bucket := &linkBucket{}

	expectString(t, "000000", bucket.encodeNumber(0, sequenceLength))
	expectString(t, "00000f", bucket.encodeNumber(15, sequenceLength))
	expectString(t, "ffffff", bucket.encodeNumber(campaign.MaxSequence, sequenceLength))
	expectString(t, "7fffffffffffffff", bucket.encodeNumber(maxInt64, amountLength))
	expectString(t, "0000000000000000", bucket.encodeNumber(0, amountLength))
	expectInt(t, maxInt64, bucket.decodeNumber("7fffffffffffffff", amountLength))
	expectInt(t, campaign.MaxSequence, bucket.decodeNumber("ffffff", sequenceLength))
	expectInt(t, 0, bucket.decodeNumber("000000", sequenceLength))

	expectPanic(t, "negative stored number", func() { bucket.encodeNumber(-1, sequenceLength) })
	expectPanic(t, "stored number too wide", func() {
		bucket.encodeNumber(campaign.MaxSequence+1, sequenceLength)
	})
	expectPanic(t, "corrupt stored number", func() { bucket.decodeNumber("fffff", sequenceLength) })
	expectPanic(t, "corrupt stored number", func() { bucket.decodeNumber("fffffg", sequenceLength) })
	expectPanic(t, "corrupt stored number", func() { bucket.decodeNumber("-00001", sequenceLength) })
	expectPanic(t, "corrupt stored number", func() { bucket.decodeNumber("8000000000000000", amountLength) })
}

func TestLinkBucket_Padding(t *testing.T) {
	expectInt(t, addressLength, int64(len(blankAddress)))
	expectInt(t, recordLength, int64(len(blankRecord)))
	expectString(t, "", strings.TrimSpace(blankRecord))
}
