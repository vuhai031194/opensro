/*
===========================================================================

surplus.test.ts - outgrown potions, pills, arrows and seal gear

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InventoryItem } from "@/engine/contracts/gameplay";
import type { HeadlessClient } from "../src/client";
import { loadNames } from "../src/names";
import { junkNow, outgrownSeal, judge, lootContext, storeNow } from "../src/outfit";
import { noteStoredElixirs, storedElixirsOver, surplusSupplies } from "../src/surplus";

const ETC = 0x6c;
// A bow (TID3 6, kind 6) and a hat (TID3 3, head).
const BOW = 0x2c | 6 << 7 | 6 << 11;
const HAT = 0x2c | 3 << 7 | 1 << 11;

function row( slot: number, codename: string, quantity = 1, typeFlags = ETC ) {
	return { slot, codename, quantity, typeFlags, refObjId: slot, plus: 0 } as unknown as InventoryItem;
}

function client( inventory: InventoryItem[], maxHp = 2000 ) {
	return {
		gameplay: { inventory, progression: { level: 57, masteries: [] }, guide: { country: 0 }, localSex: 1 },
		localVitals: () => ({ hp: maxHp, maxHp, mp: 3000, maxMp: 3000 })
	} as unknown as HeadlessClient;
}

test("weak potions go once enough stronger drinks are held; grains, bags and elixirs stay", () => {
	const bag = [
		row( 13, "ITEM_ETC_HP_POTION_01", 50 ),
		row( 14, "ITEM_ETC_HP_POTION_02", 50 ),
		row( 15, "ITEM_ETC_HP_POTION_04", 50 ),
		row( 16, "ITEM_MALL_HP_SUPERSET_5_BAG", 200 ),
		row( 17, "ITEM_ETC_MP_POTION_02", 50 ),
		row( 18, "ITEM_ETC_HP_SPOTION_01", 50 ),
		row( 19, "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_WEAPON_B", 1 )
	];
	// At level 57 a base heals three times over (potionGrowth): 364 and 667 HP, weak beside 6,000.
	// No stronger MP is held, so the small MP potions stay.
	assert.deepEqual( surplusSupplies( client( bag, 6000 ) ).map( x => x.item.slot ), [ 13, 14 ] );
	assert.deepEqual( surplusSupplies( client( [ bag[0]!, bag[1]! ], 6000 ) ), [], "nothing stronger held" );
	assert.deepEqual( surplusSupplies( client( bag ) ), [], "at 2,000 HP they still heal 18% and more" );
});

test("a nearly full bag keeps the two strongest kinds of HP and MP drinks and sells the weaker ones", () => {
	// Playtest, 2026-11-30: small potions that still healed 18% of the pool were all kept, the bag filled with
	// them, and the bag trip found nothing to sell.
	const bag = [
		row( 13, "ITEM_ETC_HP_POTION_01", 50 ),
		row( 14, "ITEM_ETC_HP_POTION_02", 50 ),
		row( 15, "ITEM_ETC_HP_POTION_04", 50 ),
		row( 16, "ITEM_MALL_HP_SUPERSET_5_BAG", 200 ),
		row( 17, "ITEM_ETC_MP_POTION_02", 50 ),
		row( 18, "ITEM_ETC_MP_POTION_03", 50 ),
		row( 19, "ITEM_ETC_HP_SPOTION_01", 50 )
	];
	const sized = ( slots: number ) => {
		const c = client( bag );
		(c.gameplay as { inventorySlotCount: number; }).inventorySlotCount = slots;
		return surplusSupplies( c ).map( x => x.item.slot );
	};
	assert.deepEqual( sized( 13 + 7 + 3 ), [ 13, 14 ], "three free: the HP kinds past the best two go" );
	assert.deepEqual( sized( 13 + 7 + 30 ), [], "room in the bag: all kept" );
});

test("plain potions go once a mall bag as strong holds plenty of drinks", () => {
	// Play, 2026-12-04: fifteen stacks of fifty large potions beside 989 large and 369 X-large drinks.
	const potions = [
		row( 13, "ITEM_ETC_HP_POTION_04", 50 ),
		row( 14, "ITEM_ETC_HP_POTION_05", 50 ),
		row( 15, "ITEM_ETC_MP_POTION_04", 50 ),
		row( 16, "ITEM_ETC_ALL_POTION_04", 50 )
	];
	const hp = row( 17, "ITEM_MALL_HP_SUPERSET_4_BAG", 989 ), mp = row( 18, "ITEM_MALL_MP_SUPERSET_5_BAG", 977 );
	const sold = ( ...bags: InventoryItem[] ) =>
		surplusSupplies( client( [ ...potions, ...bags ] ) ).map( x => x.item.slot );
	assert.deepEqual( sold( hp ), [ 13 ], "the X-large potion is stronger; MP has no bag" );
	assert.deepEqual( sold( hp, mp ), [ 13, 15, 16 ] );
	assert.deepEqual( sold( row( 17, "ITEM_MALL_HP_SUPERSET_4_BAG", 120 ) ), [], "the bag is running out" );
});

test("weak pills go once enough far stronger ones are held", () => {
	const bag = [
		row( 13, "ITEM_ETC_CURE_ALL_01", 50 ),
		row( 14, "ITEM_ETC_CURE_ALL_03", 50 ),
		row( 15, "ITEM_ETC_CURE_ALL_04", 50 ),
		row( 16, "ITEM_ETC_CURE_ALL_04", 50 )
	];
	assert.deepEqual( surplusSupplies( client( bag ) ).map( x => x.item.slot ), [ 13 ] );
});

test("arrows beyond five thousand are surplus, from the later stacks", () => {
	const bow = row( 6, "ITEM_CH_BOW_06_C_RARE", 1, BOW );
	const arrows = [ 13, 14, 15 ].map( slot => row( slot, "ITEM_ETC_AMMO_ARROW_01", 2500 ) );
	assert.deepEqual( surplusSupplies( client( [ bow, ...arrows ] ) ).map( x => [ x.item.slot, x.quantity ] ), [
		[ 15, 2500 ]
	] );
});

test("elixirs beyond thirty of each kind are surplus, from the later stacks", () => {
	// Owner, 2026-11-30: keep 30 a kind, sell the rest.
	const bag = [
		row( 13, "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_WEAPON_B", 20 ),
		row( 14, "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_ARMOR_B", 25 ),
		row( 15, "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_WEAPON_B", 25 )
	];
	assert.deepEqual( surplusSupplies( client( bag ) ).map( x => [ x.item.slot, x.quantity ] ), [ [ 15, 15 ] ] );
});

test("the storage's elixirs count toward the thirty, and those past it come out", () => {
	// Play, 2026-12-04: 73 weapon elixirs, a slot each, in a full storage.
	const WEAPON = "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_WEAPON_B", ARMOR = "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_ARMOR_B";
	const stored = [
		...Array.from( { length: 73 }, ( _, i ) => row( i, WEAPON, 1 ) ),
		...Array.from( { length: 28 }, ( _, i ) => row( 73 + i, ARMOR, 1 ) ),
		row( 120, "ITEM_CH_BOW_10_C_RARE", 1, BOW )
	];
	assert.deepEqual(
		storedElixirsOver( stored ).map( i => i.slot ),
		Array.from( { length: 43 }, ( _, i ) => 30 + i )
	);
	const c = client( [ row( 13, WEAPON, 1 ), row( 14, ARMOR, 1 ), row( 15, ARMOR, 1 ), row( 16, ARMOR, 1 ) ] );
	assert.deepEqual( surplusSupplies( c ), [], "nothing is known of the storage" );
	noteStoredElixirs( c, stored );
	assert.deepEqual( surplusSupplies( c ).map( x => x.item.slot ).sort(), [ 13, 16 ] );
});

test("two stacks of each grain are kept, the rest is sold", () => {
	const bag = [
		...[ 13, 14, 15, 16 ].map( slot => row( slot, "ITEM_ETC_HP_SPOTION_01", 50 ) ),
		row( 17, "ITEM_ETC_MP_SPOTION_01", 50 )
	];
	assert.deepEqual( surplusSupplies( client( bag ) ).map( x => [ x.item.slot, x.quantity ] ), [ [ 16, 50 ], [
		15,
		50
	] ] );
});

test("seal gear under the worn degree is sold, gear for later is stored", () => {
	const codenames = [
		"ITEM_CH_BOW_04_C_RARE",
		"ITEM_CH_BOW_07_C_RARE",
		"ITEM_CH_M_HEAVY_05_HA_C_RARE",
		"ITEM_EU_TSWORD_06_C_RARE"
	];
	const dir = mkdtempSync( join( tmpdir(), "sro-surplus-" ) );
	writeFileSync(
		join( dir, "itemdata_5000.txt" ),
		`${
			codenames.map( ( codename, n ) => {
				const columns = Array.from( { length: 40 }, () => "0" );
				columns[1] = String( 7000 + n );
				columns[2] = codename;
				columns[26] = "120";
				return columns.join( "\t" );
			} ).join( "\n" )
		}\n`
	);
	loadNames( dir, "en" );
	const worn = [
		row( 0, "ITEM_CH_M_HEAVY_06_HA_C_RARE", 1, HAT ),
		row( 6, "ITEM_CH_BOW_06_C_RARE", 1, BOW )
	];
	const bag = [
		row( 13, codenames[0]!, 1, BOW ),
		row( 14, codenames[1]!, 1, BOW ),
		row( 15, codenames[2]!, 1, HAT ),
		row( 16, codenames[3]!, 1, 0x2c | 6 << 7 | 8 << 11 )
	];
	const c = client( [ ...worn, ...bag ] ), build = { key: "pacheon", masteries: [], stats: "int" } as never;
	assert.deepEqual( junkNow( c, build, false ).map( j => j.item.slot ), [ 13, 15, 16 ] );
	assert.deepEqual( storeNow( c, build ).map( j => j.item.slot ), [ 14 ] );
	assert.equal( outgrownSeal( judge( c, build ), bag[1]!, lootContext( c, build ) ), false );
});
