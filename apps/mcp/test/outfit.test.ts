/*
===========================================================================

outfit.test.ts - the pick-up pet's bag and the junk rules (outfit.ts)

The pet's potions, arrows and scrolls come into the bag while it keeps
room for drops; gear never moves that way. Only plain equipment is ever
junk. Driven with a scripted client: a transfer lands in the first free
bag slot. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HeadlessClient } from "../src/client";
import { loadNames } from "../src/names";
import { fitsBody, junkNow, petSupplies, sellJunk, storeNow, takeFromPet, unloadPet } from "../src/outfit";
import { PICKUP_BAND } from "../src/pets";

// typeFlags of plain rows: an expendable (not equipment) and a weapon.
const EXPENDABLE = 0x3 << 1;
const WEAPON = 0x2c | (6 << 11);

function row( slot: number, codename: string, quantity = 1, typeFlags = EXPENDABLE ) {
	return {
		slot,
		codename,
		refObjId: 1000 + slot,
		typeFlags,
		quantity,
		plus: 0,
		durability: 0,
		variance: "0",
		magic: []
	};
}

/*
================
scriptedOwner

A character with a bag of bagSize slots and one pick-up pet out. A
cos-transfer moves the pet's row into the first free bag slot.
================
*/
function scriptedOwner( bagSize: number, bag: ReturnType<typeof row>[], petBag: ReturnType<typeof row>[] ) {
	const pet = { gid: 77, refObjId: 5, band: PICKUP_BAND, hp: 1, mp: 0, status: 20, dead: false, inventory: petBag };
	const commands: { kind: string; source?: number; slot?: number; }[] = [];
	const gameplay = {
		inventory: [ ...bag ],
		inventorySlotCount: 13 + bagSize,
		inventoryPending: false,
		notices: [],
		progression: { gold: 0 },
		shop: undefined as object | undefined,
		cosRecords: [ pet ]
	};
	const client = {
		gameplay,
		command( command: { kind: string; source?: number; slot?: number; } ) {
			commands.push( command );
			if ( command.kind === "shop-sell" ) {
				gameplay.inventory = gameplay.inventory.filter( i => i.slot !== command.slot );
				gameplay.progression.gold += 10;
			}
			if ( command.kind === "cos-transfer" ) {
				const item = pet.inventory.find( i => i.slot === command.source );
				if ( !item ) return 0;
				let slot = 13;
				while ( gameplay.inventory.some( i => i.slot === slot ) ) slot++;
				if ( slot >= gameplay.inventorySlotCount ) return 0;
				pet.inventory = pet.inventory.filter( i => i !== item );
				gameplay.inventory = [ ...gameplay.inventory, { ...item, slot } ];
			}
			return commands.length;
		},
		sleepUntil: async ( predicate: () => boolean ) => predicate()
	};
	return { client: client as unknown as HeadlessClient, commands, pet, gameplay };
}

test("The pet's potions, the worn bow's arrows and scrolls come into the bag; gear, elixirs and bolts stay", async () => {
	// A bow worn (durability: a broken one counts as none).
	const bow = { ...row( 6, "ITEM_CH_BOW_01_A", 1, WEAPON ), durability: 30 };
	const { client, gameplay, pet } = scriptedOwner( 10, [ bow ], [
		row( 0, "ITEM_ETC_HP_POTION_01", 30 ),
		row( 1, "ITEM_CH_BOW_01_A", 1, WEAPON ),
		row( 2, "ITEM_ETC_AMMO_ARROW_01", 250 ),
		row( 3, "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_WEAPON_A_01", 2 ),
		row( 4, "ITEM_ETC_SCROLL_RETURN_01", 1 ),
		row( 5, "ITEM_ETC_AMMO_BOLT_01", 20 )
	] );
	assert.deepEqual( petSupplies( client ).map( x => x.item.slot ), [ 0, 2, 4 ] );
	const notes = await unloadPet( client );
	assert.equal( notes.length, 3 );
	assert.deepEqual( gameplay.inventory.map( i => i.codename ), [
		"ITEM_CH_BOW_01_A",
		"ITEM_ETC_HP_POTION_01",
		"ITEM_ETC_AMMO_ARROW_01",
		"ITEM_ETC_SCROLL_RETURN_01"
	] );
	assert.deepEqual( pet.inventory.map( i => i.slot ), [ 1, 3, 5 ], "the bow, the elixir and the bolts stay" );
});

test("Herbs and pills in the pet are taken into the bag, a mall potion bag or not", () => {
	const { client } = scriptedOwner( 10, [
		row( 13, "ITEM_MALL_HP_SUPERSET_3_BAG", 1000 ),
		row( 14, "ITEM_MALL_MP_SUPERSET_3_BAG", 1000 )
	], [ row( 0, "ITEM_ETC_ALL_POTION_01", 40 ), row( 1, "ITEM_ETC_CURE_ALL_01", 5 ) ] );
	// The owner's pickup list takes herbs whatever the stock (2026-11-27).
	assert.deepEqual( petSupplies( client ).map( x => x.item.slot ), [ 0, 1 ] );
});

test("Unloading the pet stops while the bag keeps two slots for drops", async () => {
	const { client, gameplay } = scriptedOwner( 4, [ row( 13, "ITEM_ETC_MP_POTION_01", 5 ) ], [
		row( 0, "ITEM_ETC_HP_POTION_01", 30 ),
		row( 1, "ITEM_ETC_AMMO_ARROW_01", 250 )
	] );
	await unloadPet( client );
	assert.equal( gameplay.inventory.length, 2, "3 free: one moved, then 2 left free" );
});

test("A transfer the bag has no room for is not taken", async () => {
	const { client, pet } = scriptedOwner( 1, [ row( 13, "ITEM_ETC_MP_POTION_01", 5 ) ], [
		row( 0, "ITEM_ETC_HP_POTION_01", 30 )
	] );
	assert.equal( await takeFromPet( client, pet, pet.inventory[0] ), undefined );
	assert.equal( pet.inventory.length, 1 );
});

test("The bag's potions, elixirs, scrolls and pet items are never junk", () => {
	const { client } = scriptedOwner( 10, [
		row( 13, "ITEM_ETC_HP_POTION_01", 30 ),
		row( 14, "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_WEAPON_A_01", 2 ),
		row( 15, "ITEM_ETC_SCROLL_RETURN_01", 1 ),
		row( 16, "ITEM_COS_P_RABBIT_SCROLL", 1 )
	], [ row( 0, "ITEM_ETC_SCROLL_RETURN_01", 1 ) ] );
	assert.deepEqual( junkNow( client, undefined, true ), [] );
});

test("Light and heavy mix and the other gender fits nothing; clothes only beside clothes", () => {
	// A real chest word (6444, light); bits 7-10 hold the class: clothes 1, light 2, heavy 3.
	const body = ( codename: string, cls: number ) => row( 1, codename, 1, 6444 + (cls - 2) * 128 );
	const light = body( "ITEM_CH_M_LIGHT_01_BA_A_DEF", 2 );
	const heavy = body( "ITEM_CH_M_HEAVY_02_HA_A", 3 );
	const female = body( "ITEM_CH_W_HEAVY_02_HA_A", 3 );
	const cloth = body( "ITEM_CH_M_CLOTHES_02_BA_A", 1 );
	assert.equal( fitsBody( [ light ], "M", heavy ), true );
	assert.equal( fitsBody( [ light ], "M", female ), false );
	assert.equal( fitsBody( [ light ], "M", cloth ), false );
	assert.equal( fitsBody( [ cloth ], "M", heavy ), false );
	assert.equal( fitsBody( [ cloth ], "M", cloth ), true );
});

test("A full bag's trip stores the alchemy from both bags and sells the materials", () => {
	const { client } = scriptedOwner( 10, [
		row( 13, "ITEM_ETC_ARCHEMY_MAGICSTONE_STR_01" ),
		row( 14, "ITEM_ETC_ARCHEMY_MATERIAL_CH_TIGER1", 20 ),
		row( 15, "ITEM_ETC_HP_POTION_01", 30 )
	], [ row( 0, "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_WEAPON_A_01", 2 ) ] );
	assert.deepEqual( storeNow( client, undefined ).map( x => x.item.codename ), [
		"ITEM_ETC_ARCHEMY_MAGICSTONE_STR_01",
		"ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_WEAPON_A_01"
	] );
});

// Priced rows for the sale: itemdata columns codename 2, price 26.
function loadPrices( codenames: readonly string[] ) {
	const dir = mkdtempSync( join( tmpdir(), "sro-outfit-" ) );
	const lines = codenames.map( ( codename, n ) => {
		const columns = Array.from( { length: 40 }, () => "0" );
		columns[1] = String( 5000 + n );
		columns[2] = codename;
		columns[26] = "120";
		return columns.join( "\t" );
	} );
	writeFileSync( join( dir, "itemdata_5000.txt" ), `${lines.join( "\n" )}\n` );
	loadNames( dir, "en" );
}

test("A town sale takes the pet's junk too, each piece through the bag", async () => {
	const material = "ITEM_ETC_ARCHEMY_MATERIAL_CH_TIGER1";
	loadPrices( [ material ] );
	const { client, gameplay, pet, commands } = scriptedOwner( 3, [ row( 13, material, 5 ) ], [
		row( 0, material, 2 ),
		row( 1, "ITEM_ETC_HP_POTION_01", 30 )
	] );
	gameplay.shop = {};
	assert.deepEqual( await sellJunk( client, undefined, true ), { count: 2, gold: 20 } );
	assert.deepEqual( commands.map( c => c.kind ), [ "shop-sell", "cos-transfer", "shop-sell" ] );
	assert.deepEqual( pet.inventory.map( i => i.codename ), [ "ITEM_ETC_HP_POTION_01" ] );
	assert.deepEqual( gameplay.inventory, [] );
});
