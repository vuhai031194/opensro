/*
===========================================================================

vsro_pool.go - the Magic Pop prizes on a VSRO 1.188 base

LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1). The VSRO gachaitemset.txt
offers thousands of set-1 rows, while the v1.150 window draws twelve fixed
prizes with entry ids 1..12 (client foundation/gameplay/gacha-catalog.ts).
Left alone, a player picking one prize would be rolled for another. This file
replaces set 1 with the twelve prizes the window shows. The VSRO waste set
stays as shipped, and the table on disk is never edited.

===========================================================================
*/

package gacha

import (
	"fmt"

	"opensro.online/server/internal/game/enterworld"
)

// windowSetID is the set gachanpcmap.txt shows to the player (column 3).
const windowSetID = 1

/*
================
vsroWindowPrizes

The window's twelve rows in entry order. Entries and quantities mirror the
client list; changing one side without the other shows a prize the server
does not roll.

The six weapon chances are the project's pool v2 weight. INFERENCE: the
v1.150 chances of entries 7..12 are in no table this base ships, so they are
chosen here and are the operator's to tune.
================
*/
var vsroWindowPrizes = []struct {
	entryID        uint32
	codename       string
	quantity       uint32
	chancePer10000 uint32
}{
	{1, "ITEM_CH_TBLADE_09_A_RARE", 1, poolV2WinChancePer10000},
	{2, "ITEM_CH_SWORD_09_A_RARE", 1, poolV2WinChancePer10000},
	{3, "ITEM_CH_SPEAR_09_A_RARE", 1, poolV2WinChancePer10000},
	{4, "ITEM_CH_BLADE_09_A_RARE", 1, poolV2WinChancePer10000},
	{5, "ITEM_CH_BOW_09_A_RARE", 1, poolV2WinChancePer10000},
	{6, "ITEM_CH_SHIELD_09_A_RARE", 1, poolV2WinChancePer10000},
	{7, "ITEM_ETC_ARCHEMY_MAGICSTONE_ASTRAL_09", 1, 100},
	{8, "ITEM_ETC_ARCHEMY_MAGICSTONE_ATHANASIA_09", 1, 100},
	{9, "ITEM_MALL_GOLD_TIME_SERVICE_TICKET_4W", 1, 50},
	{10, "ITEM_MALL_HP_SUPERSET_5_BAG", 1000, 300},
	{11, "ITEM_MALL_MP_SUPERSET_5_BAG", 1000, 300},
	{12, "ITEM_MALL_RESURRECTION_100P_SCROLL", 11, 200},
}

/*
================
ApplyVSROWindowPool

Swaps the whole visible set for the window's twelve prizes. Every reward is
resolved before anything moves, so a base missing one leaves the catalog as
loaded and returns the error.
================
*/
func (c *Catalog) ApplyVSROWindowPool(items enterworld.ItemRefSource) error {
	window := make([]Prize, 0, len(vsroWindowPrizes))
	for _, row := range vsroWindowPrizes {
		ref, found := items.ItemRefByCodename(row.codename)
		if !found || ref == nil || ref.RefObjID == 0 {
			return fmt.Errorf("gacha: VSRO window reward %s is missing", row.codename)
		}
		if kept, taken := c.prizesByEntry[row.entryID]; taken && kept.SetID != windowSetID {
			return fmt.Errorf("gacha: VSRO window entry %d belongs to set %d", row.entryID, kept.SetID)
		}
		window = append(window, Prize{
			SetID:          windowSetID,
			EntryID:        row.entryID,
			RewardRefObjID: ref.RefObjID,
			ChancePer10000: row.chancePer10000,
			Quantity:       row.quantity,
		})
	}
	for entry, prize := range c.prizesByEntry {
		if prize.SetID == windowSetID {
			delete(c.prizesByEntry, entry)
		}
	}
	for _, prize := range window {
		c.prizesByEntry[prize.EntryID] = prize
	}
	return c.rebuildDerived(items)
}
