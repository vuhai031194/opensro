/*
===========================================================================

vsro_seals.go - every sealed gear prize of a VSRO base in Magic Pop

LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1 with SRO_GACHA_ALL_SEALS).
Owner, 2026-11-28: all sealed (SOX) equipment can be won. The VSRO set 1
already authors each Seal of Star, Moon and Sun row with its own chance, so
those rows are kept with their entry ids, the window's six consumables join
them, and the list is published to the browser, which pages and filters it
(client foundation/gameplay/gacha-catalog.ts). Port-only, not native: the
v1.150 window offers twelve prizes. The table on disk is never edited.

Owner, 2026-11-28: the SET and HONOR sealed gear join too. The table has no
row for them, so each is derived from the table row it is a variant of.

===========================================================================
*/

package gacha

import (
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"opensro.online/server/internal/game/enterworld"
)

// The groups of the window's first list, in its order (client
// foundation/gameplay/gacha-catalog.ts GACHA_GROUP_LABELS).
const (
	SealGroupOther uint8 = iota
	SealGroupChWeapon
	SealGroupChAccessory
	SealGroupChMaleArmor
	SealGroupChFemaleArmor
	SealGroupEuWeapon
	SealGroupEuAccessory
	SealGroupEuMaleArmor
	SealGroupEuFemaleArmor
)

// The window's seal numbers (client GACHA_SEAL_LABELS): Star, Moon and Sun
// are 1..3, their HONOR variants follow in the same order, then the two SET
// families.
const (
	sealHonorOffset uint8 = 3
	sealSetFirst    uint8 = 7
)

// The consumables take entry ids above every authored one: their window ids
// 7..12 are sealed rows' ids in the VSRO table. A derived variant's entry is
// its reward's reference id above its own base, so it is stable across
// restarts.
const (
	sealConsumableEntryBase = 100000
	sealVariantEntryBase    = 200000
)

// The degree-11 SET families, each a variant of a Seal of Star row.
// INFERENCE: no table of this base offers them. Their stats are above the
// degree-11 Star row's 5/10000, family B above family A, so the chances
// below are chosen here and are the operator's to tune. A HONOR row has the
// stats of the sealed row it is a variant of and keeps that row's chance.
var sealSetVariants = []struct {
	family         string
	chancePer10000 uint32
}{
	{"A", 2},
	{"B", 1},
}

// sealGearCodename reads race, armor gender, kind, degree, SET, seal letter
// and HONOR from a sealed gear codename: ITEM_CH_BOW_03_C_RARE,
// ITEM_EU_W_HEAVY_11_BA_SET_A_RARE, ITEM_CH_SWORD_08_A_RARE_HONOR.
var sealGearCodename = regexp.MustCompile(
	`^ITEM_(CH|EU)_(?:([MW])_)?([A-Z]+)_(\d\d)_(?:[A-Z]{2}_)?(SET_)?([ABC])_RARE(_HONOR)?$`)

/*
================
classifySealGear

The window group, degree and seal of a sealed gear codename (1 Star, 2
Moon, 3 Sun, 4..6 their HONOR variants, 7 SET A, 8 SET B); false for
anything else.
================
*/
func classifySealGear(codename string) (group, degree, seal uint8, ok bool) {
	match := sealGearCodename.FindStringSubmatch(codename)
	if match == nil {
		return 0, 0, 0, false
	}
	number, err := strconv.Atoi(match[4])
	if err != nil || number == 0 {
		return 0, 0, 0, false
	}
	switch kind := match[3]; {
	case match[2] == "M":
		group = SealGroupChMaleArmor
	case match[2] == "W":
		group = SealGroupChFemaleArmor
	case kind == "RING" || kind == "EARRING" || kind == "NECKLACE":
		group = SealGroupChAccessory
	default:
		group = SealGroupChWeapon
	}
	if match[1] == "EU" {
		group += SealGroupEuWeapon - SealGroupChWeapon
	}
	set, letter, honor := match[5] != "", match[6][0]-'A', match[7] != ""
	switch {
	case set && (honor || int(letter) >= len(sealSetVariants)):
		return 0, 0, 0, false
	case set:
		seal = sealSetFirst + letter
	case honor:
		seal = sealHonorOffset + letter + 1
	default:
		seal = letter + 1
	}
	return group, uint8(number), seal, true
}

// sealVariant is one codename a sealed table row may also offer.
type sealVariant struct {
	codename       string
	chancePer10000 uint32
}

/*
================
sealVariants

The codenames of a sealed table row's variants and their chances: its HONOR
twin, and for a Seal of Star row the SET families of the same part. Most do
not exist in itemdata; the caller offers only those that do.
================
*/
func sealVariants(codename string, chancePer10000 uint32) []sealVariant {
	variants := []sealVariant{{codename + "_HONOR", chancePer10000}}
	if stem, star := strings.CutSuffix(codename, "_A_RARE"); star {
		for _, set := range sealSetVariants {
			variants = append(variants, sealVariant{stem + "_SET_" + set.family + "_RARE", set.chancePer10000})
		}
	}
	return variants
}

/*
================
ApplyVSROSealPool

Replaces set 1 with its own sealed gear rows, their SET and HONOR variants
and the window's consumables, and records the list the browser draws. skipped counts sealed rows whose
codename this file cannot place; they leave the window rather than showing
under a wrong filter. The catalog is untouched when an error is returned.
================
*/
func (c *Catalog) ApplyVSROSealPool(items enterworld.ItemRefSource) (skipped int, err error) {
	source, ok := items.(interface {
		ItemRefByID(uint32) (*enterworld.ItemRef, bool)
	})
	if !ok {
		return 0, fmt.Errorf("gacha: seal pool itemdata source requires ID lookup")
	}
	var prizes, variants []Prize
	var window []enterworld.GachaPrizeReference
	// A reward the table already offers is not offered twice.
	offered := map[uint32]bool{}
	for _, prize := range c.prizesByEntry {
		if prize.SetID == windowSetID {
			offered[prize.RewardRefObjID] = true
		}
	}
	for _, prize := range c.prizesByEntry {
		if prize.SetID != windowSetID {
			continue
		}
		ref, found := source.ItemRefByID(prize.RewardRefObjID)
		if !found || ref == nil || !strings.HasSuffix(strings.TrimSuffix(ref.Codename, "_HONOR"), "_RARE") {
			continue
		}
		group, degree, seal, placed := classifySealGear(ref.Codename)
		if !placed {
			skipped++
			continue
		}
		prizes = append(prizes, prize)
		window = append(window, enterworld.GachaPrizeReference{
			Entry: prize.EntryID, RefObjID: prize.RewardRefObjID, Quantity: prize.Quantity,
			Group: group, Degree: degree, Seal: seal,
		})
		for _, variant := range sealVariants(ref.Codename, prize.ChancePer10000) {
			other, found := items.ItemRefByCodename(variant.codename)
			if !found || other == nil || other.RefObjID == 0 || offered[other.RefObjID] {
				continue
			}
			offered[other.RefObjID] = true
			variants = append(variants, Prize{
				SetID: windowSetID, EntryID: sealVariantEntryBase + other.RefObjID,
				RewardRefObjID: other.RefObjID, ChancePer10000: variant.chancePer10000, Quantity: prize.Quantity,
			})
		}
	}
	if len(prizes) == 0 {
		return skipped, fmt.Errorf("gacha: VSRO set %d holds no sealed gear", windowSetID)
	}
	for _, variant := range variants {
		ref, found := source.ItemRefByID(variant.RewardRefObjID)
		if !found || ref == nil {
			return skipped, fmt.Errorf("gacha: sealed variant %d is missing by ID", variant.RewardRefObjID)
		}
		group, degree, seal, placed := classifySealGear(ref.Codename)
		if !placed {
			skipped++
			continue
		}
		if _, taken := c.prizesByEntry[variant.EntryID]; taken {
			return skipped, fmt.Errorf("gacha: sealed variant entry %d is authored", variant.EntryID)
		}
		prizes = append(prizes, variant)
		window = append(window, enterworld.GachaPrizeReference{
			Entry: variant.EntryID, RefObjID: variant.RewardRefObjID, Quantity: variant.Quantity,
			Group: group, Degree: degree, Seal: seal,
		})
	}
	for _, row := range vsroWindowPrizes {
		if strings.HasSuffix(row.codename, "_RARE") {
			continue
		}
		ref, found := items.ItemRefByCodename(row.codename)
		if !found || ref == nil || ref.RefObjID == 0 {
			return skipped, fmt.Errorf("gacha: VSRO window reward %s is missing", row.codename)
		}
		entry := sealConsumableEntryBase + row.entryID
		if _, taken := c.prizesByEntry[entry]; taken {
			return skipped, fmt.Errorf("gacha: VSRO consumable entry %d is authored", entry)
		}
		prizes = append(prizes, Prize{
			SetID: windowSetID, EntryID: entry, RewardRefObjID: ref.RefObjID,
			ChancePer10000: row.chancePer10000, Quantity: row.quantity,
		})
		window = append(window, enterworld.GachaPrizeReference{
			Entry: entry, RefObjID: ref.RefObjID, Quantity: row.quantity, Group: SealGroupOther,
		})
	}
	// Map order is random; the published file is content-addressed.
	slices.SortFunc(window, func(a, b enterworld.GachaPrizeReference) int {
		return int(a.Entry) - int(b.Entry)
	})
	for entry, prize := range c.prizesByEntry {
		if prize.SetID == windowSetID {
			delete(c.prizesByEntry, entry)
		}
	}
	for _, prize := range prizes {
		c.prizesByEntry[prize.EntryID] = prize
	}
	c.windowList = window
	return skipped, c.rebuildDerived(items)
}

/*
================
WindowList

The published prize list; nil while the window keeps its twelve prizes.
================
*/
func (c *Catalog) WindowList() []enterworld.GachaPrizeReference {
	if c == nil {
		return nil
	}
	return slices.Clone(c.windowList)
}
