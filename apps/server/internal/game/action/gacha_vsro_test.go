/*
===========================================================================

gacha_vsro_test.go - every prize of the VSRO Magic Pop can be exchanged

LOCAL VSRO PATCH test. A degree 10 bow was won after 606 cards and its coupon
refused, "missing loot properties", with the coupons behind it (live,
2026-12-04): the loot catalog ends at degree 9. Runs over the published VSRO
textdata, the table the live shard offers.

===========================================================================
*/
package action

import (
	"testing"

	"opensro.online/server/internal/game/enterworld"
	"opensro.online/server/internal/game/item/loot"
	"opensro.online/server/internal/testsupport/gamedatatest"
)

/*
================
TestEveryVSROPrizeBecomesAnItem
================
*/
func TestEveryVSROPrizeBecomesAnItem(t *testing.T) {
	dir := gamedatatest.Paths(t).TextdataDir
	items := enterworld.NewTextdataItems(dir)
	if _, found := items.ItemRefByCodename("ITEM_CH_BOW_10_C_RARE"); !found {
		t.Skip("the published base is not a VSRO one")
	}
	t.Setenv("SRO_VSRO_BASE", "1")
	t.Setenv(EnvGachaAllSeals, "on")
	rt, _ := newTestRuntime(testCharacter(), items)
	if err := rt.ConfigureGacha(dir); err != nil {
		t.Fatal(err)
	}
	rolls := uint32(0)
	rt.DropRoll = func() (uint32, error) {
		rolls = rolls*1103515245 + 12345
		return rolls >> 16 & 0x7fff, nil
	}
	ids := rt.GachaCatalog.RewardRefObjIDs()
	if len(ids) < 3000 {
		t.Fatalf("premise: %d prizes", len(ids))
	}
	degrees := map[int]int{}
	for _, id := range ids {
		ref, found := items.ItemRefByID(id)
		if !found {
			t.Fatalf("prize %d is no item", id)
		}
		item, err := rt.prepareGachaRewardItem(ref, 1)
		if err != nil {
			t.Fatalf("%s: %v", ref.Codename, err)
		}
		if enterworld.IsEquipment(ref) {
			degrees[enterworld.EquipmentDegree(ref)]++
			if item.Plus < 1 || item.Plus > 5 || item.Durability == 0 && ref.MaxDurability > 0 {
				t.Fatalf("%s became %+v", ref.Codename, item)
			}
		}
	}
	t.Logf("prizes a degree: %v", degrees)
	if degrees[10] == 0 || degrees[11] == 0 {
		t.Fatal("premise: the pool holds degree 10 and 11")
	}
}

/*
================
TestDerivedPropertiesAreTheCatalogsOwn

A row the catalog has, taken from the item table, would be the same row.
================
*/
func TestDerivedPropertiesAreTheCatalogsOwn(t *testing.T) {
	items := enterworld.NewTextdataItems(gamedatatest.Paths(t).TextdataDir)
	ref, found := items.ItemRefByCodename("ITEM_CH_BOW_09_C_RARE")
	if !found {
		t.Skip("no such item on this base")
	}
	if added, err := loot.ExtendProperties([]*enterworld.ItemRef{ref, nil}); err != nil || added != 0 {
		t.Fatalf("a row of the catalog's own was added again: %d %v", added, err)
	}
}
