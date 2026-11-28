/*
===========================================================================

vsro_seals_test.go - the sealed gear pool keeps the table's rows and odds

LOCAL VSRO PATCH (vsro-local): tests for vsro_seals.go.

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
TestClassifySealGear
================
*/
func TestClassifySealGear(t *testing.T) {
	for _, want := range []struct {
		codename            string
		group, degree, seal uint8
	}{
		{"ITEM_CH_BOW_03_C_RARE", SealGroupChWeapon, 3, 3},
		{"ITEM_CH_SHIELD_01_A_RARE", SealGroupChWeapon, 1, 1},
		{"ITEM_CH_RING_05_B_RARE", SealGroupChAccessory, 5, 2},
		{"ITEM_CH_M_HEAVY_03_BA_A_RARE", SealGroupChMaleArmor, 3, 1},
		{"ITEM_CH_W_CLOTHES_10_CA_B_RARE", SealGroupChFemaleArmor, 10, 2},
		{"ITEM_EU_CROSSBOW_11_A_RARE", SealGroupEuWeapon, 11, 1},
		{"ITEM_EU_NECKLACE_02_C_RARE", SealGroupEuAccessory, 2, 3},
		{"ITEM_EU_M_LIGHT_04_FA_C_RARE", SealGroupEuMaleArmor, 4, 3},
		{"ITEM_EU_W_HEAVY_09_AA_A_RARE", SealGroupEuFemaleArmor, 9, 1},
		{"ITEM_CH_SWORD_08_A_RARE_HONOR", SealGroupChWeapon, 8, 4},
		{"ITEM_EU_DAGGER_09_C_RARE_HONOR", SealGroupEuWeapon, 9, 6},
		{"ITEM_CH_SWORD_11_SET_A_RARE", SealGroupChWeapon, 11, 7},
		{"ITEM_EU_W_HEAVY_11_BA_SET_B_RARE", SealGroupEuFemaleArmor, 11, 8},
	} {
		group, degree, seal, ok := classifySealGear(want.codename)
		if !ok || group != want.group || degree != want.degree || seal != want.seal {
			t.Errorf("%s = %d/%d/%d ok=%v", want.codename, group, degree, seal, ok)
		}
	}
	for _, other := range []string{"ITEM_CH_BOW_03_C", "ITEM_ETC_ARCHEMY_MAGICSTONE_LUCK_09", "ITEM_CH_BOW_00_A_RARE",
		"ITEM_CH_BOW_11_SET_C_RARE", "ITEM_CH_BOW_11_SET_A_RARE_HONOR", "ITEM_EVENT_CH_BOW_10_C_RARE"} {
		if _, _, _, ok := classifySealGear(other); ok {
			t.Errorf("%s placed as sealed gear", other)
		}
	}
}

/*
================
TestVSROSealPool

Sealed rows of the visible set keep their ids and chances, other visible
rows leave, the consumables join and the waste set stays.
================
*/
func TestVSROSealPool(t *testing.T) {
	dir := t.TempDir()
	writeGachaFixture(t, dir, "1 1 100 2100 1 7\n1 1 101 16 1 500\n1 1 4140 3000 1 8\n1 2 4141 10000 1 3847\n",
		"1 9251 1 2\n")
	items := vsroPoolItems()
	items["ITEM_CH_BOW_03_C_RARE"] = &enterworld.ItemRef{
		RefObjID: 100, Codename: "ITEM_CH_BOW_03_C_RARE", TypeIDs: [4]int64{3, 1, 6, 6},
	}
	items["ITEM_EU_RING_09_A_RARE"] = &enterworld.ItemRef{
		RefObjID: 101, Codename: "ITEM_EU_RING_09_A_RARE", TypeIDs: [4]int64{3, 1, 12, 3},
	}
	// The bow has a HONOR twin; the ring, a Seal of Star row, has SET family B.
	items["ITEM_CH_BOW_03_C_RARE_HONOR"] = &enterworld.ItemRef{
		RefObjID: 102, Codename: "ITEM_CH_BOW_03_C_RARE_HONOR", TypeIDs: [4]int64{3, 1, 6, 6},
	}
	items["ITEM_EU_RING_09_SET_B_RARE"] = &enterworld.ItemRef{
		RefObjID: 103, Codename: "ITEM_EU_RING_09_SET_B_RARE", TypeIDs: [4]int64{3, 1, 12, 3},
	}
	delete(items, vsroWindowPrizes[0].codename)
	delete(items, vsroWindowPrizes[1].codename)
	catalog, err := LoadCatalog(dir, items)
	if err != nil {
		t.Fatal(err)
	}
	if list := catalog.WindowList(); list != nil {
		t.Fatalf("list before the pool: %+v", list)
	}
	skipped, err := catalog.ApplyVSROSealPool(items)
	if err != nil || skipped != 0 {
		t.Fatalf("skipped=%d err=%v", skipped, err)
	}
	if prize, ok := catalog.PrizeForNpc(9251, 7); !ok || prize.RewardRefObjID != 100 || prize.ChancePer10000 != 2100 {
		t.Fatalf("sealed row 7 = %+v ok=%v", prize, ok)
	}
	if _, ok := catalog.PrizeForNpc(9251, 8); ok {
		t.Fatal("an unsealed visible row survived")
	}
	if _, ok := catalog.PrizeForNpc(9251, sealConsumableEntryBase+12); !ok {
		t.Fatal("a consumable is missing")
	}
	if waste, ok := catalog.WastePrizeForNpc(9251, 0); !ok || waste.EntryID != 3847 {
		t.Fatalf("waste set changed: %+v ok=%v", waste, ok)
	}
	honor, ok := catalog.PrizeForNpc(9251, sealVariantEntryBase+102)
	if !ok || honor.RewardRefObjID != 102 || honor.ChancePer10000 != 2100 {
		t.Fatalf("HONOR twin = %+v ok=%v", honor, ok)
	}
	set, ok := catalog.PrizeForNpc(9251, sealVariantEntryBase+103)
	if !ok || set.RewardRefObjID != 103 || set.ChancePer10000 != 1 {
		t.Fatalf("SET variant = %+v ok=%v", set, ok)
	}
	list := catalog.WindowList()
	if len(list) != 10 {
		t.Fatalf("list holds %d rows", len(list))
	}
	want := enterworld.GachaPrizeReference{Entry: 7, RefObjID: 100, Quantity: 1, Group: SealGroupChWeapon, Degree: 3, Seal: 3}
	if list[0] != want || list[1].Entry != 500 || list[1].Group != SealGroupEuAccessory {
		t.Fatalf("list head %+v %+v", list[0], list[1])
	}
}

/*
================
TestVSROSealPoolRefusesATableWithoutSeals
================
*/
func TestVSROSealPoolRefusesATableWithoutSeals(t *testing.T) {
	dir := t.TempDir()
	writeGachaFixture(t, dir, "1 1 4140 3000 1 1\n1 2 4141 10000 1 3847\n", "1 9251 1 2\n")
	items := vsroPoolItems()
	catalog, err := LoadCatalog(dir, items)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := catalog.ApplyVSROSealPool(items); err == nil {
		t.Fatal("pool admitted without sealed gear")
	}
	if prize, ok := catalog.PrizeForNpc(9251, 1); !ok || prize.RewardRefObjID != 4140 {
		t.Fatalf("catalog moved on refusal: %+v ok=%v", prize, ok)
	}
}

/*
================
TestPublishedVSROSealPool

Runs over a built VSRO textdata directory when one is named.
================
*/
func TestPublishedVSROSealPool(t *testing.T) {
	dir := os.Getenv("SRO_VSRO_GACHA_TEXTDATA")
	if dir == "" {
		t.Skip("set SRO_VSRO_GACHA_TEXTDATA to validate a VSRO base")
	}
	items := enterworld.NewTextdataItems(dir)
	catalog, err := LoadCatalog(dir, items)
	if err != nil {
		t.Fatal(err)
	}
	skipped, err := catalog.ApplyVSROSealPool(items)
	if err != nil {
		t.Fatal(err)
	}
	groups, seals := map[uint8]int{}, map[uint8]int{}
	for _, row := range catalog.WindowList() {
		groups[row.Group]++
		seals[row.Seal]++
		ref, found := items.ItemRefByID(row.RefObjID)
		if found && ref.Codename == "ITEM_CH_BOW_03_C_RARE" {
			prize, _ := catalog.PrizeForNpc(9251, row.Entry)
			t.Logf("level 16 Sun bow: entry %d, %d/10000, %+v", row.Entry, prize.ChancePer10000, row)
		}
	}
	t.Logf("%d prizes, %d skipped, per group %v, per seal %v", len(catalog.WindowList()), skipped, groups, seals)
}
