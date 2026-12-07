package coo

import (
	"strings"
	"testing"

	"gno.land/p/jinoosss/coo/campaign/v0"
)

// numberedCard is a 4-char card naming sequence.
func numberedCard(sequence int64) string {
	return "c" + (&linkBucket{}).encodeNumber(sequence, sequenceLength)[3:]
}

func TestCardStore_PackedPerGroup(t *testing.T) {
	cards := newCardStore()
	c := savedCampaign(t, campaign.ModeFixed, 40, 40, 1)

	for sequence := int64(0); sequence < 17; sequence++ {
		cards.Put(c, sequence, numberedCard(sequence))
	}

	// Sequences 0..15 share a group; 16 opens the next one.
	expectInt(t, 2, int64(cards.cards.Size()))
	expectString(t, numberedCard(15), cards.Get(c, 15))
	expectString(t, numberedCard(16), cards.Get(c, 16))
	expectInt(t, 16*int64(len(testCard)), int64(len(cards.group(c, 15).cards)))
	expectString(t, strings.Repeat("1", cardGroupSize), cards.group(c, 0).present)

	expectString(t, numberedCard(5), cards.Drop(c, 5))
	expectString(t, "", cards.Get(c, 5))
	expectString(t, "", cards.Drop(c, 5))
	expectString(t, numberedCard(4), cards.Get(c, 4))
	expectString(t, numberedCard(6), cards.Get(c, 6))
	expectString(t, "1111101111111111", cards.group(c, 0).present)

	// Put fills a hole in order.
	cards.Put(c, 5, "n005")
	expectString(t, "n005", cards.Get(c, 5))
	expectString(t, numberedCard(6), cards.Get(c, 6))

	// Dropping the last card of a group removes its node.
	expectString(t, numberedCard(16), cards.Drop(c, 16))
	expectInt(t, 1, int64(cards.cards.Size()))
	expectTrue(t, cards.group(c, 16) == nil, "group removed")

	for sequence := int64(0); sequence < 16; sequence++ {
		cards.Drop(c, sequence)
	}

	expectInt(t, 0, int64(cards.cards.Size()))
}

func TestCardStore_Bounds(t *testing.T) {
	cards := newCardStore()
	c := savedCampaign(t, campaign.ModeFixed, 40, 40, 1)

	cards.Put(c, campaign.MaxSequence, "last")
	expectString(t, "last", cards.Get(c, campaign.MaxSequence))
	expectString(t, "", cards.Get(c, campaign.MaxSequence+1))
	expectString(t, "", cards.Get(c, -1))
	expectString(t, "", cards.Get(nil, 0))
	expectString(t, "", cards.Get(c, 0))

	expectPanic(t, "card slot taken", func() { cards.Put(c, campaign.MaxSequence, "xxxx") })
	expectPanic(t, "card length mismatch", func() { cards.Put(c, 0, "xx") })
	expectPanic(t, "sequence out of range", func() { cards.Put(c, -1, "xxxx") })
	expectPanic(t, "sequence out of range", func() { cards.Put(c, campaign.MaxSequence+1, "xxxx") })

	withoutCards := savedCampaign(t, campaign.ModeFixed, 40, 40, 2)
	withoutCards.CardLength = 0
	cards.Put(withoutCards, 3, "")
	expectString(t, "", cards.Get(withoutCards, 3))
	expectString(t, "", cards.Drop(withoutCards, 3))
	expectPanic(t, "card on a campaign without cards", func() { cards.Put(withoutCards, 4, "x") })
}

func TestCardStore_Corrupt(t *testing.T) {
	cards := newCardStore()
	c := savedCampaign(t, campaign.ModeFixed, 40, 40, 1)

	cards.cards.Set(cards.groupKey(c, 0), &cardGroup{present: "1"})
	expectPanic(t, "corrupt card group", func() { cards.Get(c, 0) })

	cards.cards.Set(cards.groupKey(c, 0), "corrupt")
	expectPanic(t, "corrupt card group", func() { cards.Get(c, 0) })

	cards.cards.Set(cards.groupKey(c, 0), &cardGroup{present: "1" + strings.Repeat("0", cardGroupSize-1)})
	expectPanic(t, "corrupt card group", func() { cards.Get(c, 0) })
}

func TestCardStore_AddSlots(t *testing.T) {
	cards := newCardStore()
	shared := savedCampaign(t, campaign.ModeShared, 40, 40, 1)

	// Gifts 3..36 span groups 0 (13 slots), 1 (16) and 2 (5).
	cards.AddSlots(shared, 3, 37)
	expectInt(t, 3, int64(cards.slots.Size()))
	expectInt(t, 13*4, int64(len(cards.slotGroupAt(cards.groupKey(shared, 0)).padding)))
	expectInt(t, 16*4, int64(len(cards.slotGroupAt(cards.groupKey(shared, 16)).padding)))
	expectInt(t, 5*4, int64(len(cards.slotGroupAt(cards.groupKey(shared, 32)).padding)))

	// More gifts in a partly filled group append to it.
	cards.AddSlots(shared, 37, 40)
	expectInt(t, 3, int64(cards.slots.Size()))
	expectInt(t, 8*4, int64(len(cards.slotGroupAt(cards.groupKey(shared, 32)).padding)))
	expectString(t, strings.Repeat("0", 8*4), cards.slotGroupAt(cards.groupKey(shared, 32)).padding)

	// An exact group.
	cards.AddSlots(shared, 48, 64)
	expectInt(t, 16*4, int64(len(cards.slotGroupAt(cards.groupKey(shared, 48)).padding)))

	cards.AddSlots(shared, 70, 70)
	cards.AddSlots(shared, 71, 70)
	expectInt(t, 4, int64(cards.slots.Size()))

	expectPanic(t, "slot range out of bounds", func() { cards.AddSlots(shared, -1, 3) })
	expectPanic(t, "slot range out of bounds", func() {
		cards.AddSlots(shared, 0, campaign.MaxLinksPerCampaign+1)
	})

	fixed := savedCampaign(t, campaign.ModeFixed, 40, 40, 2)
	cards.AddSlots(fixed, 0, 40)

	withoutCards := savedCampaign(t, campaign.ModeShared, 40, 40, 3)
	withoutCards.CardLength = 0
	cards.AddSlots(withoutCards, 0, 40)
	expectInt(t, 4, int64(cards.slots.Size()))

	cards.slots.Set(cards.groupKey(shared, 80), "corrupt")
	expectPanic(t, "corrupt slot group", func() { cards.AddSlots(shared, 80, 81) })
}

func TestCardStore_TakeSlot(t *testing.T) {
	cards := newCardStore()
	shared := savedCampaign(t, campaign.ModeShared, 40, 40, 1)
	cards.AddSlots(shared, 0, 18)

	for index := int64(0); index < 15; index++ {
		cards.TakeSlot(shared, index)
	}

	expectInt(t, 4, int64(len(cards.slotGroupAt(cards.groupKey(shared, 0)).padding)))

	// The last slot of a group takes its node with it.
	cards.TakeSlot(shared, 15)
	expectTrue(t, cards.slotGroupAt(cards.groupKey(shared, 15)) == nil, "group 0 removed")
	expectInt(t, 1, int64(cards.slots.Size()))

	cards.TakeSlot(shared, 16)
	cards.TakeSlot(shared, 17)
	expectInt(t, 0, int64(cards.slots.Size()))
	expectPanic(t, "missing claim slot", func() { cards.TakeSlot(shared, 18) })

	withoutCards := savedCampaign(t, campaign.ModeShared, 40, 40, 2)
	withoutCards.CardLength = 0
	cards.TakeSlot(withoutCards, 0)

	cards.slots.Set(cards.groupKey(shared, 32), &slotGroup{padding: "00"})
	expectPanic(t, "corrupt slot group", func() { cards.TakeSlot(shared, 32) })
}

func TestCardStore_Purge(t *testing.T) {
	cards := newCardStore()
	shared := savedCampaign(t, campaign.ModeShared, 40, 40, 1)
	neighbour := savedCampaign(t, campaign.ModeShared, 40, 40, 2)

	cards.AddSlots(shared, 0, 20)
	cards.Put(shared, 0, testCard)
	cards.Put(shared, 20, testCard)
	cards.Put(neighbour, 0, testCard)

	expectInt(t, 4, int64(removeCampaignKeys(cards.cards, shared, 10)+removeCampaignKeys(cards.slots, shared, 10)))
	expectString(t, "", cards.Get(shared, 0))
	expectString(t, testCard, cards.Get(neighbour, 0))
}

func TestCardStore_GroupKey(t *testing.T) {
	cards := newCardStore()
	c := savedCampaign(t, campaign.ModeFixed, 1, 1, 7)

	expectString(t, "00000000000000000007/000000", cards.groupKey(c, 15))
	expectString(t, "00000000000000000007/000001", cards.groupKey(c, 16))
	expectString(t, "00000000000000000007/0fffff", cards.groupKey(c, campaign.MaxSequence))
	expectString(t, "00000000000000000007/000000", cards.groupKey(c, 0))
	expectPanic(t, "card index out of range", func() { cards.groupKey(c, -1) })
	expectPanic(t, "card index out of range", func() { cards.groupKey(c, campaign.MaxSequence+1) })
	expectString(t, strings.Repeat(string(rune(cardAbsent)), cardGroupSize), emptyPresence)
}
