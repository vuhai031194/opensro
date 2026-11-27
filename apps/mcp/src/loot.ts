/*
===========================================================================

loot.ts - which drops are worth a bag slot

Owner, 2026-11-27: "có khá nhiều rác giá trị thấp, tôi nghĩ cần phân loại
để bỏ qua rác giúp inventory của người và pet lâu đầy hơn, ít phải về
thành hơn". A drop is read from its codename alone, so the same verdict
serves a drop on the ground (the hunt's pickup), the pick-up pet's bag
(what it hands over) and the bags on a town errand (what is sold):

- ammunition for another weapon (bolts beside a bow);
- alchemy materials (Turtleback and the like), which the AI never uses;
- gear for the other race or gender, clothes beside armour (or armour
  beside clothes), a weapon the build does not fight with, a shield beside a
  two-handed weapon, or a degree below the character's.

Gold, rare (_RARE) and event items, quest items, potions and cures,
elixirs, stones, tablets, scrolls and anything unknown are kept. A full
bag's town trip puts the alchemy in the account storage (storeInWarehouse).

What is picked up at all is the owner's list (pickupFilter, by the drop's
type word): the pick-up pet's filter and the character's own pickup.

===========================================================================
*/

import {
	etcTypeKey,
	PICKUP_KIND_EQUIPMENT,
	PICKUP_KIND_GOLD,
	pickupItemKind,
	pickupTypeKey
} from "@/engine/foundation/gameplay/ground-item";

// A character's degree is the level band its gear comes from.
const LEVELS_PER_DEGREE = 8;
// The ammunition each shooting weapon kind loads (bow 6, crossbow 12).
export const AMMO_CODENAMES: Readonly<Record<number, RegExp>> = {
	6: /^(ITEM_ETC_AMMO_ARROW_|ITEM_(MALL|EVENT)_QUIVER$)/,
	12: /^(ITEM_ETC_AMMO_BOLT_|ITEM_MALL_BOLT$)/
};

// Weapon kinds (gear.ts WEAPON_KINDS) by the codename part that names them.
const WEAPON_PARTS: Readonly<Record<string, number>> = {
	CH_SWORD: 2,
	CH_BLADE: 3,
	CH_SPEAR: 4,
	CH_TBLADE: 5,
	CH_BOW: 6,
	EU_SWORD: 7,
	EU_TSWORD: 8,
	EU_AXE: 9,
	EU_DARKSTAFF: 10,
	EU_TSTAFF: 11,
	EU_CROSSBOW: 12,
	EU_DAGGER: 13,
	EU_HARP: 14,
	EU_STAFF: 15
};
const ARMOUR_CLASSES: Readonly<Record<string, string>> = { HEAVY: "heavy", LIGHT: "light", CLOTHES: "clothes" };

export interface LootContext {
	// The worn shooting weapon's ammunition (undefined: none worn).
	readonly ammo?: RegExp;
	// "CH" or "EU", "M" or "W", the worn armour class ("heavy", "light",
	// "clothes"), the build's weapon kinds, and whether a shield fits.
	readonly race?: string;
	readonly sex?: string;
	readonly armour?: string;
	readonly weapons?: readonly number[];
	readonly shield: boolean;
	readonly level: number;
}

/*
================
degreeForLevel
================
*/
export function degreeForLevel( level: number ): number {
	return Math.floor( (Math.max( 1, level ) - 1) / LEVELS_PER_DEGREE ) + 1;
}

/*
================
lootJunk

Why a drop is junk for this character, or undefined to keep it.
================
*/
export function lootJunk( codename: string, ctx: LootContext ): string | undefined {
	if ( !codename || /^ITEM_ETC_GOLD_|_RARE|_EVENT|^ITEM_Q|^ITEM_MALL_(?!QUIVER$|BOLT$)/.test( codename ) ) {
		return undefined;
	}
	if ( /^(ITEM_ETC_AMMO_(ARROW|BOLT)_|ITEM_MALL_(QUIVER|BOLT)$)/.test( codename ) ) {
		return ctx.ammo?.test( codename ) ? undefined : "ammunition for another weapon";
	}
	if ( /^ITEM_ETC_ARCHEMY_MATERIAL_/.test( codename ) ) return "an alchemy material the AI does not use";
	return gearJunk( codename, ctx );
}

/*
================
storeInWarehouse

Alchemy worth keeping but of no use on the hunt: stones, tablets, lucky
powder, elements and elixirs go to the account storage on a full bag's
trip (owner, 2026-11-27: keep them, in the storage, not in the bags).
Materials are junk (lootJunk) and are sold.
================
*/
export function storeInWarehouse( codename: string ): boolean {
	return /^ITEM_ETC_ARCHEMY_(?!MATERIAL_)/.test( codename );
}

// ============================================================================
// the pickup list

// The owner's list (2026-11-27): "pet và người chỉ nhặt đồ + thảo dược,
// nhặt gold, nếu chơi bow thì nhặt thêm tên, nhặt luyện kim dược. Hết."
// Gold and gear by kind; herbs, the worn shooting weapon's ammunition and
// elixirs by type: the ETC TID3 and TID4 of itemdata's rows (HP, MP and
// all-round potions 1/1-3, arrows 4/1, bolts 4/2, elixirs 10/1, advanced
// elixirs 10/4). Cures (2), lucky powder (10/2), stones and tablets (11)
// and the rest stay on the ground.
const HERB_TYPES = [ etcTypeKey( 1, 1 ), etcTypeKey( 1, 2 ), etcTypeKey( 1, 3 ) ];
const ELIXIR_TYPES = [ etcTypeKey( 10, 1 ), etcTypeKey( 10, 4 ) ];
const AMMO_TYPES: Readonly<Record<number, number>> = { 6: etcTypeKey( 4, 1 ), 12: etcTypeKey( 4, 2 ) };
const AMMO_WORDS: Readonly<Record<number, string>> = { 6: "arrows", 12: "bolts" };
const ELIXIR = /^ITEM_ETC_ARCHEMY_(UPPER_)?REINFORCE_RECIPE_/;
// A quest's own drop (the native pet loop never takes it): the character
// picks it, or the quest breaks.
const QUEST_DROP_MASK = 0x780, QUEST_DROP_GROUP = 0x400, ETC_MASK = 0x60;

export interface PickupFilter {
	// ground-item's PICKUP_KIND bits, and single type words (pickupTypeKey).
	readonly kinds: number;
	readonly types: readonly number[];
	// The list in words ("gold, gear, herbs, elixirs, arrows").
	readonly text: string;
}

/*
================
pickupFilter

The list for a character whose worn weapon is of weaponKind (its
ammunition only for a bow or a crossbow).
================
*/
export function pickupFilter( weaponKind: number | undefined ): PickupFilter {
	const ammo = weaponKind === undefined ? undefined : AMMO_TYPES[weaponKind];
	return {
		kinds: PICKUP_KIND_GOLD | PICKUP_KIND_EQUIPMENT,
		types: [ ...HERB_TYPES, ...ELIXIR_TYPES, ...(ammo === undefined ? [] : [ ammo ]) ],
		text: `gold, gear, herbs, elixirs${ammo === undefined ? "" : `, ${AMMO_WORDS[weaponKind!]}`}`
	};
}

/*
================
pickupWanted

Whether the character picks a drop of this type word up by hand: on the
list, or a quest's own drop.
================
*/
export function pickupWanted( typeFlags: number, filter: PickupFilter ): boolean {
	if ( (typeFlags & ETC_MASK) === ETC_MASK && (typeFlags & QUEST_DROP_MASK) === QUEST_DROP_GROUP ) return true;
	return (filter.kinds & pickupItemKind( typeFlags )) !== 0 || filter.types.includes( pickupTypeKey( typeFlags ) );
}

/*
================
gearJunk

Gear this character will not wear, read from the codename
(ITEM_CH_SPEAR_02_C_DEF, ITEM_CH_M_HEAVY_01_BA_A_DEF,
ITEM_EU_SHIELD_01_A_DEF, ITEM_CH_RING_01_A_DEF).
================
*/
function gearJunk( codename: string, ctx: LootContext ): string | undefined {
	const m = /^ITEM_(CH|EU)_(.+?)_(\d{2})_/.exec( codename );
	if ( !m ) return undefined;
	const [, race, part, degreeText] = m;
	if ( ctx.race && race !== ctx.race ) return "gear for the other race";
	if ( Number( degreeText ) < degreeForLevel( ctx.level ) ) return "gear below the character's degree";
	const weapon = WEAPON_PARTS[`${race}_${part}`];
	if ( weapon !== undefined ) {
		return ctx.weapons?.length && !ctx.weapons.includes( weapon ) ? "a weapon the build does not use" : undefined;
	}
	if ( part === "SHIELD" ) return ctx.shield ? undefined : "a shield beside a two-handed weapon";
	const armour = /^([MW])_(HEAVY|LIGHT|CLOTHES)$/.exec( part );
	if ( armour ) {
		if ( ctx.sex && armour[1] !== ctx.sex ) return "armour for the other gender";
		// The game's one mixing rule: clothes never beside light or heavy.
		if ( ctx.armour && (ARMOUR_CLASSES[armour[2]] === "clothes") !== (ctx.armour === "clothes") ) {
			return "clothes and armour do not mix";
		}
	}
	return undefined;
}
