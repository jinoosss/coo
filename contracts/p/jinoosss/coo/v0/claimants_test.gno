package coo

import (
	"strings"
	"testing"

	"gno.land/p/jinoosss/coo/campaign/v0"
	"gno.land/p/jinoosss/coo/fault/v0"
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
	expectInt(t, 7, int64(claimants.shardOf("g1l")))
	expectInt(t, 0, int64(claimants.shardOf("g1s")))
	expectInt(t, 1, int64(claimants.shardOf(carol.String())))
	// A char outside the bech32 alphabet falls in shard 0.
	expectInt(t, 0, int64(claimants.shardOf("g1B")))
	expectPanic(t, "empty address", func() { claimants.shardOf("") })

	for _, account := range []address{alice, bob, carol, dave, erin} {
		shard := claimants.shardOf(account.String())
		expectTrue(t, shard >= 0 && shard < len(claimantShardIDs), "shard in range")
	}
}

func TestClaimantStore_SetKey(t *testing.T) {
	claimants := newClaimantStore()
	shared := savedCampaign(t, campaign.ModeShared, 10, 10, 12)

	expectString(t, "00000000000000000012/", claimants.setKey(shared, 3))

	shared.Sharded = true
	expectString(t, "00000000000000000012/0", claimants.setKey(shared, 0))
	expectString(t, "00000000000000000012/7", claimants.setKey(shared, len(claimantShardIDs)-1))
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
	shared.Sharded = true

	claimants.prepare(shared)
	expectInt(t, int64(len(claimantShardIDs)), int64(claimants.sets.Size()))

	for _, account := range []address{alice, bob, carol, dave, erin} {
		expectNoError(t, claimants.Add(shared, account))
	}

	expectInt(t, int64(len(claimantShardIDs)), int64(claimants.sets.Size()))

	set := claimants.set(claimants.setKey(shared, 1))
	expectInt(t, 3, int64(set.size()))
	expectString(t, dave.String()+erin.String()+carol.String(), set.addresses)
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

	shared.Sharded = true
	claimants.reshard(shared)
	expectInt(t, int64(len(claimantShardIDs)), int64(claimants.sets.Size()))
	expectTrue(t, claimants.set(decimalKey(shared.ID)+keySeparator) == nil, "unsharded set removed")

	for _, account := range accounts {
		expectTrue(t, claimants.Has(shared, account), "claimant kept")
	}

	sorted := claimants.set(claimants.setKey(shared, 1))
	expectString(t, dave.String()+erin.String()+carol.String(), sorted.addresses)

	// Nothing to move: the shard sets are only prepared.
	fresh := savedCampaign(t, campaign.ModeShared, 10, 10, 2)
	fresh.Sharded = true
	claimants.reshard(fresh)
	expectInt(t, 2*int64(len(claimantShardIDs)), int64(claimants.sets.Size()))

	corrupt := savedCampaign(t, campaign.ModeShared, 10, 10, 3)
	claimants.sets.Set(claimants.setKey(corrupt, 0), "corrupt")
	corrupt.Sharded = true

	expectPanic(t, "corrupt claimant set", func() { claimants.reshard(corrupt) })
}

func TestClaimantStore_Purge(t *testing.T) {
	claimants := newClaimantStore()
	shared := savedCampaign(t, campaign.ModeShared, 10, 10, 1)
	neighbour := savedCampaign(t, campaign.ModeShared, 10, 10, 2)
	shared.Sharded = true

	claimants.prepare(shared)
	claimants.prepare(neighbour)
	expectNoError(t, claimants.Add(neighbour, carol))

	expectInt(t, int64(len(claimantShardIDs)), int64(removeCampaignKeys(claimants.sets, shared, 1000)))
	expectTrue(t, claimants.Has(neighbour, carol), "neighbour kept")
}
