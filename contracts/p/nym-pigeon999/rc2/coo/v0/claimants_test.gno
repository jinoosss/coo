package coo

import (
	"strings"
	"testing"

	"gno.land/p/nym-pigeon999/rc2/coo/campaign/v0"
	"gno.land/p/nym-pigeon999/rc2/coo/fault/v0"
)

// dave and erin end in bech32 chars that fold onto carol's shard 1:
// 'p' (alphabet position 1), 'e' (25) and carol's 'f' (9).
const (
	dave = address("g12p53r02zagd3eehxk9qy9l54xewerw5jh856dp")
	erin = address("g159lmcfjc9kq553agu3e7vwmu2q7kztteu7wfke")
)

func TestAddressSet(t *testing.T) {
	set := &addressSet{}

	expectTrue(t, set.insert(carol.String()), "carol is new")
	expectTrue(t, set.insert(alice.String()), "alice is new")
	expectTrue(t, set.insert(bob.String()), "bob is new")
	expectTrue(t, !set.insert(alice.String()), "alice again")
	expectInt(t, 3, int64(set.size()))
	expectString(t, alice.String()+carol.String()+bob.String(), set.addresses)
	expectString(t, carol.String(), set.at(1))

	index, found := set.find(bob.String())
	expectTrue(t, found && index == 2, "bob found")

	_, found = set.find(dave.String())
	expectTrue(t, !found, "dave not stored")
}

func TestClaimantStore_ShardOf(t *testing.T) {
	claimants := newClaimantStore()

	expectInt(t, 0, int64(claimants.shardOf("g1q")))
	expectInt(t, 31, int64(claimants.shardOf("g1l")))
	expectInt(t, 16, int64(claimants.shardOf("g1s")))
	expectInt(t, 9, int64(claimants.shardOf(carol.String())))
	// A char outside the bech32 alphabet falls in shard 0.
	expectInt(t, 0, int64(claimants.shardOf("g1B")))
	expectPanic(t, "empty address", func() { claimants.shardOf("") })

	for _, account := range []address{alice, bob, carol, dave, erin} {
		shard := claimants.shardOf(account.String())
		expectTrue(t, shard >= 0 && shard < len(bech32Alphabet), "shard in range")
	}
}

func TestClaimantStore_SetKey(t *testing.T) {
	claimants := newClaimantStore()
	shared := savedCampaign(t, campaign.ModeShared, 10, 10, 12)

	expectString(t, "00000000000000000012/", claimants.setKey(shared, 3))

	shared.ShardDepth = 1
	expectString(t, "00000000000000000012/q", claimants.setKey(shared, 0))
	expectString(t, "00000000000000000012/l", claimants.setKey(shared, len(bech32Alphabet)-1))
}

func TestClaimantStore_PrepareAndAdd(t *testing.T) {
	claimants := newClaimantStore()
	shared := savedCampaign(t, campaign.ModeShared, 10, 10, 1)
	fixed := savedCampaign(t, campaign.ModeFixed, 10, 10, 2)

	claimants.prepare(fixed)
	expectInt(t, 0, int64(claimants.sets.Size()))

	claimants.prepare(shared)
	claimants.prepare(shared)
	expectInt(t, 1, int64(claimants.sets.Size()))

	expectNoError(t, claimants.Add(shared, carol))
	expectTrue(t, claimants.Has(shared, carol), "carol claimed")
	expectTrue(t, !claimants.Has(shared, bob), "bob did not")

	err := claimants.Add(shared, carol)
	expectError(t, err, fault.CodeAlreadyClaimed, "already claimed from the shared link")

	err = claimants.Add(fixed, carol)
	expectError(t, err, fault.CodeInvalidArgument, "shared campaigns only")

	err = claimants.Add(shared, "g1bad")
	expectError(t, err, fault.CodeInvalidArgument, "invalid claimant address")

	err = claimants.Add(shared, address(strings.Repeat("g", addressLength)))
	expectError(t, err, fault.CodeInvalidArgument, "invalid claimant address")

	err = claimants.Add(shared, address(strings.ToUpper(carol.String())))
	expectError(t, err, fault.CodeInvalidArgument, "claimant address must be lowercase")

	expectTrue(t, !claimants.Has(fixed, carol), "fixed campaign")
	expectTrue(t, !claimants.Has(nil, carol), "nil campaign")
	expectTrue(t, !claimants.Has(shared, "g1bad"), "short address")

	// Without prepared sets, Has finds nothing and Add creates the set.
	unprepared := savedCampaign(t, campaign.ModeShared, 10, 10, 3)
	expectTrue(t, !claimants.Has(unprepared, carol), "no set")
	expectNoError(t, claimants.Add(unprepared, carol))
	expectTrue(t, claimants.Has(unprepared, carol), "set created")

	claimants.sets.Set(claimants.setKey(unprepared, 0), "corrupt")
	expectPanic(t, "corrupt claimant set", func() { claimants.Has(unprepared, carol) })
}

func TestClaimantStore_PrepareSharded(t *testing.T) {
	claimants := newClaimantStore()
	shared := savedCampaign(t, campaign.ModeShared, 600, 600, 1)
	shared.ShardDepth = 1

	claimants.prepare(shared)
	expectInt(t, int64(len(bech32Alphabet)), int64(claimants.sets.Size()))

	for _, account := range []address{alice, bob, carol, dave, erin} {
		expectNoError(t, claimants.Add(shared, account))
	}

	expectInt(t, int64(len(bech32Alphabet)), int64(claimants.sets.Size()))

	// Each address sits in the set of its last char: dave (p) 1, carol (f) 9, erin (e) 25.
	expectString(t, dave.String(), claimants.set(claimants.setKey(shared, 1)).addresses)
	expectString(t, carol.String(), claimants.set(claimants.setKey(shared, 9)).addresses)
	expectString(t, erin.String(), claimants.set(claimants.setKey(shared, 25)).addresses)
}

func TestClaimantStore_Reshard(t *testing.T) {
	claimants := newClaimantStore()
	shared := savedCampaign(t, campaign.ModeShared, 10, 10, 1)
	claimants.prepare(shared)

	accounts := []address{erin, alice, carol, bob, dave}
	for _, account := range accounts {
		expectNoError(t, claimants.Add(shared, account))
	}

	expectPanic(t, "reshard of an unsharded campaign", func() { claimants.reshard(shared) })

	shared.ShardDepth = 1
	claimants.reshard(shared)
	expectInt(t, int64(len(bech32Alphabet)), int64(claimants.sets.Size()))
	expectTrue(t, claimants.set(decimalKey(shared.ID)+keySeparator) == nil, "unsharded set removed")

	for _, account := range accounts {
		expectTrue(t, claimants.Has(shared, account), "claimant kept")
	}

	expectString(t, dave.String(), claimants.set(claimants.setKey(shared, 1)).addresses)
	expectString(t, erin.String(), claimants.set(claimants.setKey(shared, 25)).addresses)

	// Nothing to move: the shard sets are only prepared.
	fresh := savedCampaign(t, campaign.ModeShared, 10, 10, 2)
	fresh.ShardDepth = 1
	claimants.reshard(fresh)
	expectInt(t, 2*int64(len(bech32Alphabet)), int64(claimants.sets.Size()))

	corrupt := savedCampaign(t, campaign.ModeShared, 10, 10, 3)
	claimants.sets.Set(claimants.setKey(corrupt, 0), "corrupt")
	corrupt.ShardDepth = 1

	expectPanic(t, "corrupt claimant set", func() { claimants.reshard(corrupt) })
}

func TestClaimantStore_Purge(t *testing.T) {
	claimants := newClaimantStore()
	shared := savedCampaign(t, campaign.ModeShared, 10, 10, 1)
	neighbour := savedCampaign(t, campaign.ModeShared, 10, 10, 2)
	shared.ShardDepth = 1

	claimants.prepare(shared)
	claimants.prepare(neighbour)
	expectNoError(t, claimants.Add(neighbour, carol))

	expectInt(t, int64(len(bech32Alphabet)), int64(removeCampaignKeys(claimants.sets, shared, 1000)))
	expectTrue(t, claimants.Has(neighbour, carol), "neighbour kept")
}
