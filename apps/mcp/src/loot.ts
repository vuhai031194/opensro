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
- shield elixirs, for a build whose weapons carry no shield (owner,
  2026-11-29: bows and spears may sell them);
- gear for the other race or gender, clothes beside armour (or armour
  beside clothes), a weapon the build does not fight with, a shield beside a
  two-handed weapon, or a degree below the character's.

Gold, rare (_RARE) and event items, quest items, potions and cures,
every other elixir, stones, tablets, scrolls and anything unknown are kept. A full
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
export const WEAPON_PARTS: Readonly<Record<string, number>> = {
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

// The shop's shield elixirs; event and rented ones are not matched.
const SHIELD_ELIXIR = /^ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_SHIELD_[AB]$/;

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
	// The degree worn in each slot (wornSlot), to know a drop that may
	// still beat it; absent: only the character's degree is asked.
	readonly worn?: ReadonlyMap<string, number>;
}

/*
================
degreeForLevel
================
*/
export function degreeForLevel( level: number ): number {
	return Math.floor( (Math.max( 1, level ) - 1) / LEVELS_PER_DEGREE ) + 1;
}

// A weapon is one slot whatever its kind; armour and jewellery go by part.
const ARMOUR_SLOT = /^ITEM_(?:CH|EU)_[MW]_(?:HEAVY|LIGHT|CLOTHES)_\d{2}_([A-Z]{2})(?:_|$)/;
const OTHER_SLOT = /^ITEM_(?:CH|EU)_([A-Z]+)_\d{2}(?:_|$)/;

/*
================
wornSlot

The slot an equipment codename fills, as LootContext.worn keys it.
================
*/
export function wornSlot( codename: string ): string | undefined {
	const armour = ARMOUR_SLOT.exec( codename )?.[1];
	if ( armour ) return armour;
	const m = /^ITEM_(CH|EU)_(.+?)_\d{2}(?:_|$)/.exec( codename );
	if ( m && WEAPON_PARTS[`${m[1]}_${m[2]}`] !== undefined ) return "WEAPON";
	return OTHER_SLOT.exec( codename )?.[1];
}

/*
================
wornDegrees
================
*/
export function wornDegrees( worn: readonly { readonly codename?: string; }[] ): ReadonlyMap<string, number> {
	const out = new Map<string, number>();
	for ( const item of worn ) {
		const slot = wornSlot( item.codename ?? "" );
		const degree = Number( /^ITEM_(?:CH|EU)_.+?_(\d{2})(?:_|$)/.exec( item.codename ?? "" )?.[1] ?? 0 );
		if ( slot && degree ) out.set( slot, Math.min( degree, out.get( slot ) ?? degree ) );
	}
	return out;
}

/*
================
unusedShieldElixir

A shield elixir the character has no use for: its weapons are known and
none of them leaves a hand for a shield.
================
*/
export function unusedShieldElixir( codename: string, ctx: LootContext ): boolean {
	return !ctx.shield && !!ctx.weapons?.length && SHIELD_ELIXIR.test( codename );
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
	if ( unusedShieldElixir( codename, ctx ) ) return "an elixir for a shield the build does not carry";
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
// The pet takes the monsters' scraps too (alchemy materials, 11/4), to sell
// (owner, 2026-12-03: "level cao nhưng ko có vàng"): they sell for a median
// of 924 gold each and stack to 250. The character does not walk to them.
const HERB_TYPES = [ etcTypeKey( 1, 1 ), etcTypeKey( 1, 2 ), etcTypeKey( 1, 3 ) ];
const ELIXIR_TYPES = [ etcTypeKey( 10, 1 ), etcTypeKey( 10, 4 ) ];
const SCRAP_TYPES = [ etcTypeKey( 11, 4 ) ];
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
ammunition only for a bow or a crossbow); the pet's has the scraps too.
================
*/
export function pickupFilter( weaponKind: number | undefined, pet = false ): PickupFilter {
	const ammo = weaponKind === undefined ? undefined : AMMO_TYPES[weaponKind];
	return {
		kinds: PICKUP_KIND_GOLD | PICKUP_KIND_EQUIPMENT,
		types: [
			...HERB_TYPES,
			...ELIXIR_TYPES,
			...(pet ? SCRAP_TYPES : []),
			...(ammo === undefined ? [] : [ ammo ])
		],
		text: `gold, gear, herbs, elixirs${pet ? ", scraps" : ""}${
			ammo === undefined ? "" : `, ${AMMO_WORDS[weaponKind!]}`
		}`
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
	// Below the character's degree it is still worth picking up when it is
	// above what the slot wears (owner, 2026-11-30: armour that beats the
	// worn piece is kept; a level-20 archer in degree 1 left degree 2 lying).
	const slot = wornSlot( codename );
	const worn = slot === undefined ? undefined : ctx.worn?.get( slot );
	if (
		Number( degreeText ) < degreeForLevel( ctx.level ) && !(worn !== undefined && Number( degreeText ) > worn)
	) return "gear below the character's degree";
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
