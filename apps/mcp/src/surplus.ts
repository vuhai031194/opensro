/*
===========================================================================

surplus.ts - potions, pills and arrows the character has outgrown

The bag filled with the small potions the drops paid, long after the
character drank from the mall's large bags, and the hunt walked to town for
nothing (play, 2026-11-29; owner: sell what heals too little now, the pills
likewise, and whatever is far too plentiful). A potion goes once it heals
little of the pool and enough stronger drinks are held; a pill once enough
much stronger ones are; arrows beyond ARROWS_KEEP; elixirs beyond
ELIXIRS_KEEP of each kind (owner, 2026-11-30). Grains and the mall's bags
are never sold.

===========================================================================
*/
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { equippedWeaponKind } from "@/engine/foundation/gameplay/press-admission";
import { BAG_FIRST_SLOT, POTION_BAG } from "./actions";
import type { HeadlessClient } from "./client";
import { AMMO_CODENAMES } from "./loot";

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
// Stronger drinks held before a weaker potion goes.
export const STRONGER_HELD = 100;
// Universal pills (ITEM_ETC_CURE_ALL_01..05): points each, and how many
// pills at least twice as strong are held before a weaker tier goes.
const PILL_POINTS = [ 36, 68, 108, 172, 228 ] as const;
const PILLS_HELD = 150;
// The other cure (ITEM_ETC_CURE_RANDOM_0N): a higher grade held this often
// replaces a lower one.
const GRADES_HELD = 20;
export const ARROWS_KEEP = 5000;
export const ELIXIRS_KEEP = 30;

const POTION = /^ITEM_ETC_(HP|MP|ALL)_POTION_0([1-5])(_BASIC)?$/;
const PILL = /^ITEM_ETC_CURE_ALL_0([1-5])$/;
const GRADE = /^ITEM_ETC_CURE_RANDOM_0([1-4])$/;
const ARROWS = /^ITEM_ETC_AMMO_/;
const ELIXIR = /^ITEM_ETC_ARCHEMY_(UPPER_)?REINFORCE_RECIPE_/;

export interface Surplus {
	readonly item: InventoryItem;
	readonly quantity: number;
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
	const stronger = ( kind: "HP" | "MP", heals: number ) =>
		held( codename => {
			const size = POTION_BAG.exec( codename );
			if ( size ) {
				return size[1] === kind &&
					(POTION_BAG_SIZES.find( b => b.size === Number( size[2] ) )?.heals ?? 0) > heals;
			}
			const potion = POTION.exec( codename );
			return !!potion && (potion[1] === kind || potion[1] === "ALL") &&
				TIER_HEALS[Number( potion[2] ) - 1]! > heals;
		} );
	const outgrown = ( kind: "HP" | "MP", heals: number ) => {
		const pool = kind === "HP" ? me?.maxHp : me?.maxMp;
		return !!pool && heals < pool * LOW_HEAL_SHARE && stronger( kind, heals ) >= STRONGER_HELD;
	};
	const useless = ( codename: string ) => {
		const potion = POTION.exec( codename );
		if ( potion ) {
			const heals = TIER_HEALS[Number( potion[2] ) - 1]!;
			return potion[1] === "ALL" ?
				outgrown( "HP", heals ) && outgrown( "MP", heals ) :
				outgrown( potion[1] as "HP" | "MP", heals );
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
	// Elixirs beyond ELIXIRS_KEEP of each kind (owner, 2026-11-30: keep 30 a
	// kind, sell the rest; the worn gear's +5 draws on them first,
	// runtime-enhance.ts).
	const kinds = new Map<string, InventoryItem[]>();
	for ( const i of bag ) {
		if ( ELIXIR.test( i.codename ?? "" ) ) kinds.set( i.codename!, [ ...(kinds.get( i.codename! ) ?? []), i ] );
	}
	for ( const stacks of kinds.values() ) out.push( ...beyond( stacks, ELIXIRS_KEEP ) );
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
