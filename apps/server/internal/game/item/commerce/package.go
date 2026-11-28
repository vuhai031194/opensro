/*
===========================================================================

package.go - shared authored item templates for NPC and Item Mall packages

Decode template fields before any transaction can grant an item. Package
admission remains owned by the catalogue, and inventory owns slot placement.

===========================================================================
*/
package commerce

import (
	"fmt"
	"math"
	"opensro.online/server/internal/game/enterworld"
	"opensro.online/server/internal/game/item/wire"
	"os"
	"strconv"
)

const maxPackageContents = 96

/*
================
packageContents
================
*/
func packageContents(rows [][]string, refs enterworld.ItemRefSource, rents rentTerms) ([]Content, error) {
	if refs == nil || len(rows) == 0 || len(rows) > maxPackageContents {
		return nil, fmt.Errorf("commerce: invalid package contents")
	}
	contents := make([]Content, 0, len(rows))
	for _, row := range rows {
		content, err := packageContent(row, refs, rents)
		if err != nil {
			return nil, err
		}
		contents = append(contents, content)
	}
	return contents, nil
}

// scrapRentTerm is the rental term a scrap row names (refrentitem's
// code), or "" for an ordinary scrap (native rows carry "xxx"; the
// rental term is what later_mall_goods.py lists a good by, #4240).
/*
================
scrapRentTerm
================
*/
func scrapRentTerm(row []string) string {
	if len(row) > 21 && row[21] != "xxx" {
		return row[21]
	}
	return ""
}

/*
================
packageContent

Equipment, ordinary expendables and unopened COS summoners carry different
Data meanings. Reject a template that the shared item body cannot preserve.
================
*/
func packageContent(row []string, refs enterworld.ItemRefSource, rents rentTerms) (Content, error) {
	if len(row) < 20 {
		return Content{}, fmt.Errorf("commerce: truncated item template")
	}
	ref, found := refs.ItemRefByCodename(row[3])
	if !found || ref == nil || ref.TypeIDs[0] != 3 {
		return Content{}, fmt.Errorf("commerce: unknown item %s", row[3])
	}
	plus, e1 := strconv.ParseUint(row[4], 10, 8)
	variance, e2 := strconv.ParseUint(row[5], 10, 64)
	data, e3 := strconv.ParseUint(row[6], 10, 32)
	count, e4 := strconv.ParseUint(row[7], 10, 8)
	if e1 != nil || e2 != nil || e3 != nil || e4 != nil || count > wire.MaxMagicOptionsPerItem {
		return Content{}, fmt.Errorf("commerce: invalid template fields for %s", row[3])
	}
	magic := []uint64{}
	for index := 0; index < wire.MaxMagicOptionsPerItem; index++ {
		value, err := strconv.ParseUint(row[8+index], 10, 64)
		if err != nil || index >= int(count) && value != 0 {
			return Content{}, fmt.Errorf("commerce: invalid template magic for %s", row[3])
		}
		if index < int(count) {
			magic = append(magic, value)
		}
	}
	stack := uint16(1)
	flags := ref.TypeFlags()
	switch {
	case wire.IsEquipmentBand(flags):
		if data == 0 {
			if ref.VarianceIntMin1c0 == nil || *ref.VarianceIntMin1c0 < 0 || *ref.VarianceIntMin1c0 > math.MaxUint32 {
				return Content{}, fmt.Errorf("commerce: missing durability for %s", row[3])
			}
			data = uint64(*ref.VarianceIntMin1c0)
		}
	case wire.IsEtcBand(flags):
		capacity := ref.NativeFields.Get("maxStack")
		if math.IsNaN(capacity) || math.IsInf(capacity, 0) || capacity < 1 || capacity > math.MaxUint16 || capacity != math.Trunc(capacity) || data > math.MaxUint16 || variance != 0 || plus != 0 && !wire.EtcCarriesPlusByte(flags) || count != 0 && !wire.UsesIndexedMagicParams(flags) {
			return Content{}, fmt.Errorf("commerce: invalid expendable template %s", row[3])
		}
		stack = uint16(capacity)
	case wire.IsCosSummoner(flags):
		if data != 0 || plus != 0 || variance != 0 || count != 0 {
			return Content{}, fmt.Errorf("commerce: summoner template has an unexpected record: %s", row[3])
		}
	default:
		return Content{}, fmt.Errorf("commerce: unsupported item template %s", row[3])
	}
	content := Content{Ref: ref, Stack: stack, Plus: uint8(plus), Variance: variance, Data: uint32(data), Magic: magic}
	if term := scrapRentTerm(row); term != "" {
		minutes, found := rents.periods[term]
		if !found {
			if rents.windows[term] {
				return Content{}, fmt.Errorf("commerce: rent term %s is a fixed window; only periods are sold", term)
			}
			return Content{}, fmt.Errorf("commerce: rent term %s has no refrentitem row", term)
		}
		content.RentMinutes = minutes
	}
	return content, nil
}

// mallPackageLimit is how many of an ordinary package one purchase takes, as
// the client's confirm box caps it; a single loose stack is bought up to its
// size instead.
const mallPackageLimit uint16 = 5

/*
================
Hydrate

Finish the catalogue before publishing it. A missing item definition must not
turn one authored package into a different, partially delivered package.
================
*/
func (catalog *MallCatalog) Hydrate(refs enterworld.ItemRefSource) error {
	// LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1): VSRO mall packages holding item
	// kinds the v1.150 port does not sell are withheld, as withhold.go withholds others.
	if os.Getenv("SRO_VSRO_BASE") == "1" {
		kept := catalog.Offers[:0]
		for _, offer := range catalog.Offers {
			if _, err := packageContents(offer.Scraps, refs, catalog.rents); err == nil {
				kept = append(kept, offer)
			}
		}
		catalog.Offers = kept
	}
	for index := range catalog.Offers {
		offer := &catalog.Offers[index]
		contents, err := packageContents(offer.Scraps, refs, catalog.rents)
		if err != nil {
			return fmt.Errorf("mall: %s: %w", offer.Code, err)
		}
		offer.Contents = contents
		offer.PurchaseLimit = mallPackageLimit
		// LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1): an item that does
		// not stack, such as the Magic Pop card, is no loose stack: it is
		// bought like any other package. INFERENCE: no client binary is at
		// hand to read the confirm box's test, so the native rule stays as it
		// was.
		vsro := os.Getenv("SRO_VSRO_BASE") == "1"
		if len(contents) == 1 && wire.IsEtcBand(contents[0].Ref.TypeFlags()) && contents[0].Data == 0 &&
			(contents[0].Stack > 1 || !vsro) {
			offer.PurchaseLimit = contents[0].Stack
		}
		offer.ItemIDs = make([]uint32, len(contents))
		for index, content := range contents {
			offer.ItemIDs[index] = content.Ref.RefObjID
		}
	}
	return nil
}
