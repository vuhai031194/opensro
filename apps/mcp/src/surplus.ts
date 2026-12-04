/*
===========================================================================

surplus.ts - potions, pills and arrows the character has outgrown

The bag filled with the small potions the drops paid, long after the
character drank from the mall's large bags, and the hunt walked to town for
nothing (play, 2026-11-29; owner: sell what heals too little now, the pills
likewise, and whatever is far too plentiful). A potion goes once it heals
little of the pool and enough stronger drinks are held, in a nearly full
bag once two stronger kinds are, or once a mall bag as strong holds
BAGGED_HELD drinks; a pill once enough
much stronger ones are; arrows beyond ARROWS_KEEP; elixirs beyond
ELIXIRS_KEEP of each kind, the storage's counted in (owner, 2026-11-30). Grains and the mall's bags
are never sold.

===========================================================================
*/
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { equippedWeaponKind } from "@/engine/foundation/gameplay/press-admission";
import { BAG_FIRST_SLOT, freeBagSlots, POTION_BAG } from "./actions";
import type { HeadlessClient } from "./client";
import { AMMO_CODENAMES } from "./loot";
import { codenameForRef } from "./names";

// What each potion tier (ITEM_ETC_*_POTION_01..05) and mall bag size heals
// (itemdata).
const TIER_HEALS = [ 120, 220, 370, 570, 820 ] as const;
export const POTION_BAG_SIZES: readonly { readonly size: number; readonly heals: number; }[] = [
	{ size: 5, heals: 820 },
	{ size: 4, heals: 570 },
	{ size: 3, heals: 370 },
	{ size: 2, heals: 220 }
];
// A potion healing under this share of the pool heals too little to keep.
export const LOW_HEAL_SHARE = 0.15;
// The server's growth of a potion's base (potionGrowth).
const POTION_STAT_SCALE = 416;
const POTION_LEVEL_GROWTH = 1.02;
// Stronger drinks held before a weaker potion goes.
export const STRONGER_HELD = 100;
// A bag with CROWDED_FREE free slots or fewer keeps KINDS_KEPT kinds of HP
// (and of MP) drinks, the strongest, while they hold STRONGER_HELD: the
// small potions that still healed 18% of the pool were all kept, filled the
// bag, and the bag trip found nothing to sell (playtest, 2026-11-30). Above
// the bag trip's own mark (runtime-upkeep.ts BAG_TRIP_FREE), so that trip
// finds them.
const CROWDED_FREE = 8;
const KINDS_KEPT = 2;
// Drinks in mall bags at least as strong as a plain potion that make it
// needless: a bag takes one slot whatever it holds, and fifteen stacks of fifty
// large potions lay unused beside 1,358 such drinks, a trip to town each half
// hour for want of room (play, 2026-12-04).
const BAGGED_HELD = 300;
// Universal pills (ITEM_ETC_CURE_ALL_01..05): points each, and how many
// pills at least twice as strong are held before a weaker tier goes.
const PILL_POINTS = [ 36, 68, 108, 172, 228 ] as const;
const PILLS_HELD = 150;
// The other cure (ITEM_ETC_CURE_RANDOM_0N): a higher grade held this often
// replaces a lower one.
const GRADES_HELD = 20;
export const ARROWS_KEEP = 5000;
export const ELIXIRS_KEEP = 30;
// The Magic POP's grains restore 25% at once, two stacks of a kind for a
// close call: 29 stacks filled a bag whose trip sold three items (play,
// 2026-12-03).
export const GRAINS_KEEP = 100;

const POTION = /^ITEM_ETC_(HP|MP|ALL)_POTION_0([1-5])(_BASIC)?$/;
const PILL = /^ITEM_ETC_CURE_ALL_0([1-5])$/;
const GRADE = /^ITEM_ETC_CURE_RANDOM_0([1-4])$/;
const ARROWS = /^ITEM_ETC_AMMO_/;
const ELIXIR = /^ITEM_ETC_ARCHEMY_(UPPER_)?REINFORCE_RECIPE_/;
const GRAIN = /^ITEM_ETC_(HP|MP|ALL)_SPOTION_/;

/*
================
noteStoredElixirs / storedElixirsOver

How many elixirs of each kind the storage held when last seen, and those in it
past ELIXIRS_KEEP. Counted in the bag alone, where each was stored before there
were thirty, 138 of them filled a storage of 150 and a Magic POP draw stopped
for want of room (play, 2026-12-04). They take a slot each.
================
*/
const storedElixirs = new WeakMap<HeadlessClient, ReadonlyMap<string, number>>();

export function noteStoredElixirs( c: HeadlessClient, items: readonly InventoryItem[] ) {
	const kinds = new Map<string, number>();
	for ( const i of items ) {
		const codename = i.codename ?? codenameForRef( i.refObjId ) ?? "";
		if ( ELIXIR.test( codename ) ) kinds.set( codename, (kinds.get( codename ) ?? 0) + i.quantity );
	}
	storedElixirs.set( c, kinds );
}

export function storedElixirsOver( items: readonly InventoryItem[] ): InventoryItem[] {
	const kept = new Map<string, number>();
	return items.filter( i => {
		const codename = i.codename ?? codenameForRef( i.refObjId ) ?? "";
		if ( !ELIXIR.test( codename ) ) return false;
		const before = kept.get( codename ) ?? 0;
		kept.set( codename, before + i.quantity );
		return before >= ELIXIRS_KEEP;
	} );
}

export interface Surplus {
	readonly item: InventoryItem;
	readonly quantity: number;
}

/*
================
potionGrowth

The server's factor on a potion's base (internal/game/action/potionamount.go,
the v1.188 rule): (stat / 416 + 1) * 1.02^(level - 1), STR for HP, INT for
MP. A level-54 hybrid's X-large potion restores some 3,400 HP, not 820.
================
*/
export function potionGrowth( level: number, stat: number ): number {
	return (stat / POTION_STAT_SCALE + 1) * POTION_LEVEL_GROWTH ** Math.max( 0, level - 1 );
}

/*
================
surplusSupplies

The bag's surplus potions, pills and arrows.
================
*/
export function surplusSupplies( c: HeadlessClient ): Surplus[] {
	const inventory = c.gameplay?.inventory ?? [];
	const bag = inventory.filter( i => i.slot >= BAG_FIRST_SLOT && i.quantity > 0 );
	const me = c.localVitals?.();
	const held = ( match: ( codename: string ) => boolean ) =>
		bag.reduce( ( sum, i ) => sum + (match( i.codename ?? "" ) ? i.quantity : 0), 0 );
	// Drinks of kind that heal more than heals.
	const strongerThan = ( kind: "HP" | "MP", heals: number ) => ( codename: string ) => {
		const size = POTION_BAG.exec( codename );
		if ( size ) {
			return size[1] === kind && (POTION_BAG_SIZES.find( b => b.size === Number( size[2] ) )?.heals ?? 0) > heals;
		}
		const potion = POTION.exec( codename );
		return !!potion && (potion[1] === kind || potion[1] === "ALL") && TIER_HEALS[Number( potion[2] ) - 1]! > heals;
	};
	const stronger = ( kind: "HP" | "MP", heals: number ) => held( strongerThan( kind, heals ) );
	// KINDS_KEPT stronger kinds held, and enough of them, in a crowded bag.
	const crowded = (freeBagSlots( c ) ?? Infinity) <= CROWDED_FREE;
	const pastKept = ( kind: "HP" | "MP", heals: number ) => {
		const better = strongerThan( kind, heals );
		const kinds = new Set( bag.filter( i => better( i.codename ?? "" ) ).map( i => i.codename ) );
		return crowded && kinds.size >= KINDS_KEPT && stronger( kind, heals ) >= STRONGER_HELD;
	};
	// Weighed as the server heals: a base grows with STR or INT and level.
	const p = c.gameplay?.progression, stats = p?.stats as { strength?: number; intellect?: number; } | undefined;
	const outgrown = ( kind: "HP" | "MP", heals: number ) => {
		const pool = kind === "HP" ? me?.maxHp : me?.maxMp;
		const growth = potionGrowth( p?.level ?? 1, (kind === "HP" ? stats?.strength : stats?.intellect) ?? 0 );
		return !!pool && heals * growth < pool * LOW_HEAL_SHARE && stronger( kind, heals ) >= STRONGER_HELD;
	};
	const bagged = ( kind: "HP" | "MP", heals: number ) =>
		held( codename => {
			const size = POTION_BAG.exec( codename );
			return size?.[1] === kind &&
				(POTION_BAG_SIZES.find( b => b.size === Number( size[2] ) )?.heals ?? 0) >= heals;
		} ) >= BAGGED_HELD;
	const useless = ( codename: string ) => {
		const potion = POTION.exec( codename );
		if ( potion ) {
			const heals = TIER_HEALS[Number( potion[2] ) - 1]!;
			const needless = ( kind: "HP" | "MP" ) => outgrown( kind, heals ) || bagged( kind, heals );
			if ( potion[1] === "ALL" ) return needless( "HP" ) && needless( "MP" );
			const kind = potion[1] as "HP" | "MP";
			return needless( kind ) || pastKept( kind, heals );
		}
		const pill = PILL.exec( codename );
		if ( pill ) {
			const weak = PILL_POINTS[Number( pill[1] ) - 1]!;
			return held( other => {
				const m = PILL.exec( other );
				return !!m && PILL_POINTS[Number( m[1] ) - 1]! >= 2 * weak;
			} ) >= PILLS_HELD;
		}
		const grade = GRADE.exec( codename );
		return !!grade && held( other => Number( GRADE.exec( other )?.[1] ?? 0 ) > Number( grade[1] ) ) >= GRADES_HELD;
	};
	const out: Surplus[] = bag.filter( i => useless( i.codename ?? "" ) ).map( item => ({
		item,
		quantity: item.quantity
	}) );
	const ammo = AMMO_CODENAMES[equippedWeaponKind( inventory )];
	out.push(
		...beyond( bag.filter( i => ARROWS.test( i.codename ?? "" ) && !!ammo?.test( i.codename! ) ), ARROWS_KEEP )
	);
	// Grains beyond GRAINS_KEEP and elixirs beyond ELIXIRS_KEEP of each kind (owner, 2026-11-30: keep 30 a
	// kind, sell the rest; the worn gear's +5 draws on them first,
	// runtime-enhance.ts).
	const kinds = new Map<string, InventoryItem[]>();
	for ( const i of bag ) {
		if ( ELIXIR.test( i.codename ?? "" ) || GRAIN.test( i.codename ?? "" ) ) {
			kinds.set( i.codename!, [ ...(kinds.get( i.codename! ) ?? []), i ] );
		}
	}
	for ( const [codename, stacks] of kinds ) {
		const keep = GRAIN.test( codename ) ?
			GRAINS_KEEP :
			Math.max( 0, ELIXIRS_KEEP - (storedElixirs.get( c )?.get( codename ) ?? 0) );
		out.push( ...beyond( stacks, keep ) );
	}
	return out;
}

/*
================
beyond

The part of stacks past the first keep, from the last bag slot back.
================
*/
function beyond( stacks: readonly InventoryItem[], keep: number ): Surplus[] {
	const out: Surplus[] = [];
	let over = stacks.reduce( ( sum, i ) => sum + i.quantity, 0 ) - keep;
	for ( const item of [ ...stacks ].sort( ( a, b ) => b.slot - a.slot ) ) {
		const quantity = Math.min( item.quantity, over );
		if ( quantity <= 0 ) break;
		over -= quantity;
		out.push( { item, quantity } );
	}
	return out;
}
