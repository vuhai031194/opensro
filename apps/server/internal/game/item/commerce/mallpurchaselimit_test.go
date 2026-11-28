/*
===========================================================================

mallpurchaselimit_test.go - how many of one mall package a purchase takes

LOCAL VSRO PATCH (vsro-local): a loose item that does not stack, such as the
Magic Pop card, is bought like any other package on a VSRO base.

===========================================================================
*/

package commerce

import (
	"testing"

	"opensro.online/server/internal/game/enterworld"
	"opensro.online/server/internal/game/item/inventory"
)

/*
================
looseMallPackage

A catalogue of one package holding one loose expendable of the given stack.
================
*/
func looseMallPackage(maxStack float64) (*MallCatalog, enterworld.ItemRefSource) {
	refs := staticRentRefs{ref: &enterworld.ItemRef{RefObjID: 4242, Codename: "ITEM", TypeIDs: [4]int64{3, 3, 14, 1},
		NativeFields: enterworld.NewNativeFields(map[string]float64{"maxStack": maxStack})}}
	row := make([]string, 21)
	for index := range row {
		row[index] = "0"
	}
	row[3] = "ITEM"
	row[20] = "xxx"
	return &MallCatalog{Offers: []MallPackage{{PackageID: 1, Scraps: [][]string{row}}}}, refs
}

/*
================
TestMallPurchaseLimitOfALooseItem

A stack is bought up to its size. A VSRO base sells a loose item that does
not stack up to the ordinary package limit; the native rule stays as it was.
================
*/
func TestMallPurchaseLimitOfALooseItem(t *testing.T) {
	for _, test := range []struct {
		name     string
		vsro     string
		maxStack float64
		want     uint16
	}{
		{"native stack", "", 50, 50},
		{"native single", "", 1, 1},
		{"vsro stack", "1", 50, 50},
		{"vsro single", "1", 1, mallPackageLimit},
	} {
		t.Setenv("SRO_VSRO_BASE", test.vsro)
		catalog, refs := looseMallPackage(test.maxStack)
		if err := catalog.Hydrate(refs); err != nil {
			t.Fatalf("%s: %v", test.name, err)
		}
		if len(catalog.Offers) != 1 || catalog.Offers[0].PurchaseLimit != test.want {
			t.Errorf("%s: offers %+v, want limit %d", test.name, catalog.Offers, test.want)
		}
	}
}

/*
================
TestGrantSeveralItemsThatDoNotStack

Five cards fill five slots, one each.
================
*/
func TestGrantSeveralItemsThatDoNotStack(t *testing.T) {
	catalog, refs := looseMallPackage(1)
	if err := catalog.Hydrate(refs); err != nil {
		t.Fatal(err)
	}
	inv := inventory.New(nil, inventory.EquipmentSlotEnd+45)
	slots, err := GrantPackage(inv, catalog.Offers[0].Contents, mallPackageLimit, 45, GrantMarks{})
	if err != nil {
		t.Fatal(err)
	}
	seen := map[uint8]bool{}
	for _, slot := range slots {
		seen[slot] = true
	}
	if len(slots) != int(mallPackageLimit) || len(seen) != int(mallPackageLimit) {
		t.Fatalf("destinations %v, want %d separate slots", slots, mallPackageLimit)
	}
}
