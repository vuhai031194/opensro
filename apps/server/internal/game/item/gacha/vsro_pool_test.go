/*
===========================================================================

vsro_pool_test.go - the VSRO window pool replaces the whole visible set

LOCAL VSRO PATCH (vsro-local): tests for vsro_pool.go.

===========================================================================
*/

package gacha

import (
	"os"
	"testing"

	"opensro.online/server/internal/game/enterworld"
)

/*
================
vsroPoolItems

The base fixture plus every item the window pool pays.
================
*/
func vsroPoolItems() testItems {
	items := fixtureItems()
	for index, row := range vsroWindowPrizes {
		items[row.codename] = &enterworld.ItemRef{
			RefObjID: uint32(100 + index),
			Codename: row.codename,
			TypeIDs:  [4]int64{3, 3, 1, 1},
		}
	}
	return items
}

/*
================
TestVSROWindowPoolReplacesTheVisibleSet
================
*/
func TestVSROWindowPoolReplacesTheVisibleSet(t *testing.T) {
	dir := t.TempDir()
	// Visible rows both inside and outside the window's entry range.
	writeGachaFixture(t, dir, "1 1 4140 3000 1 1\n1 1 4140 5 1 500\n1 2 4141 10000 1 3847\n", "1 9251 1 2\n")
	items := vsroPoolItems()
	catalog, err := LoadCatalog(dir, items)
	if err != nil {
		t.Fatal(err)
	}
	if err := catalog.ApplyVSROWindowPool(items); err != nil {
		t.Fatal(err)
	}
	for _, row := range vsroWindowPrizes {
		prize, ok := catalog.PrizeForNpc(9251, row.entryID)
		if !ok || prize.RewardRefObjID != items[row.codename].RefObjID || prize.Quantity != row.quantity {
			t.Fatalf("entry %d = %+v ok=%v, want %s x%d", row.entryID, prize, ok, row.codename, row.quantity)
		}
	}
	if _, ok := catalog.PrizeForNpc(9251, 500); ok {
		t.Fatal("a base visible row survived the swap")
	}
	if waste, ok := catalog.WastePrizeForNpc(9251, 0); !ok || waste.EntryID != 3847 {
		t.Fatalf("waste set changed: %+v ok=%v", waste, ok)
	}
	if got, want := len(catalog.RewardCodenames()), len(vsroWindowPrizes)+1; got != want {
		t.Fatalf("reward closure %d, want %d", got, want)
	}
}

/*
================
TestVSROWindowPoolRefusesAMissingReward
================
*/
func TestVSROWindowPoolRefusesAMissingReward(t *testing.T) {
	dir := t.TempDir()
	writeGachaFixture(t, dir, "1 1 4140 3000 1 1\n1 2 4141 10000 1 3847\n", "1 9251 1 2\n")
	items := vsroPoolItems()
	delete(items, vsroWindowPrizes[11].codename)
	catalog, err := LoadCatalog(dir, items)
	if err != nil {
		t.Fatal(err)
	}
	if err := catalog.ApplyVSROWindowPool(items); err == nil {
		t.Fatal("pool admitted without a reward")
	}
	if prize, ok := catalog.PrizeForNpc(9251, 1); !ok || prize.RewardRefObjID != 4140 {
		t.Fatalf("catalog moved on refusal: %+v ok=%v", prize, ok)
	}
}

/*
================
TestPublishedVSROWindowPool

Runs over a built VSRO textdata directory when one is named.
================
*/
func TestPublishedVSROWindowPool(t *testing.T) {
	dir := os.Getenv("SRO_VSRO_GACHA_TEXTDATA")
	if dir == "" {
		t.Skip("set SRO_VSRO_GACHA_TEXTDATA to validate a VSRO base")
	}
	items := enterworld.NewTextdataItems(dir)
	catalog, err := LoadCatalog(dir, items)
	if err != nil {
		t.Fatal(err)
	}
	if err := catalog.ApplyVSROWindowPool(items); err != nil {
		t.Fatal(err)
	}
	for _, row := range vsroWindowPrizes {
		prize, ok := catalog.PrizeForNpc(9251, row.entryID)
		if !ok {
			t.Fatalf("entry %d is not authorized", row.entryID)
		}
		t.Logf("entry %2d ref %5d x%-4d %4d/10000 %s", prize.EntryID, prize.RewardRefObjID, prize.Quantity,
			prize.ChancePer10000, row.codename)
	}
	t.Logf("reward closure %d codenames", len(catalog.RewardCodenames()))
}
