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
import { repairAll } from "../src/actions";
import { fitsBody, junkNow, keptGear, petSupplies, sellJunk, storeNow, takeFromPet, unloadPet } from "../src/outfit";
import { waitsForNext } from "../src/shop-gear";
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
	assert.deepEqual( await sellJunk( client, undefined, true ), { count: 2, gold: 20, scraps: 20 } );
	assert.deepEqual( commands.map( c => c.kind ), [ "shop-sell", "cos-transfer", "shop-sell" ] );
	assert.deepEqual( pet.inventory.map( i => i.codename ), [ "ITEM_ETC_HP_POTION_01" ] );
	assert.deepEqual( gameplay.inventory, [] );
});

test("Gear the character never wears is junk with its stats unread; the rest is said why", () => {
	// Play, 2026-11-29: a repair sold nothing past European pieces and a glaive in an archer's bag.
	const gear = ( slot: number, codename: string, kind: number ) =>
		row( slot, codename, 1, 0x2c | (6 << 7) | (kind << 11) );
	const bag = [
		gear( 13, "ITEM_EU_TSWORD_06_C", 8 ),
		gear( 14, "ITEM_CH_TBLADE_07_A", 5 ),
		gear( 15, "ITEM_CH_BOW_06_A", 6 )
	];
	loadPrices( bag.map( i => i.codename ) );
	const client = {
		gameplay: { inventory: bag, progression: { level: 55, masteries: [] }, guide: { country: 0 }, localSex: 1 }
	} as unknown as HeadlessClient;
	const build = { key: "pacheon", masteries: [], stats: "int" } as unknown as Parameters<typeof junkNow>[1];
	assert.deepEqual( junkNow( client, build, false ).map( j => j.item.slot ), [ 13, 14 ] );
	assert.match( keptGear( client, build ).join(), /its stats are not read/ );
});

test("A sale that finds no shop says so", async () => {
	const bag = [ row( 13, "ITEM_ETC_ARCHEMY_MATERIAL_CH_TIGER1", 1 ) ];
	loadPrices( bag.map( i => i.codename ) );
	const client = {
		gameplay: { inventory: bag, progression: { level: 20, masteries: [] } },
		command: () => 0,
		sleepUntil: async ( p: () => boolean ) => p()
	} as unknown as HeadlessClient;
	assert.deepEqual( await sellJunk( client, undefined, false ), {
		count: 0,
		gold: 0,
		refused: "the shop is not open"
	} );
});

test("A sale the shop does not answer is tried again with the shop reopened", async () => {
	const bag = [ row( 13, "ITEM_ETC_ARCHEMY_MATERIAL_CH_TIGER1", 1 ) ];
	loadPrices( bag.map( i => i.codename ) );
	let opened = 0;
	const gameplay = {
		inventory: bag,
		progression: { level: 20, masteries: [], gold: "0" },
		target: 9,
		shop: { npc: 9, offers: [ {} ] } as { npc: number; offers: unknown[]; error?: string; }
	};
	const client = {
		gameplay,
		command( command: { kind: string; } ) {
			if ( command.kind === "shop-open" ) opened++;
			if ( command.kind === "shop-sell" && opened ) {
				gameplay.inventory = [];
				gameplay.progression.gold = "10";
			}
			return 0;
		},
		sleepUntil: async ( p: () => boolean ) => p()
	} as unknown as HeadlessClient;
	assert.deepEqual( await sellJunk( client, undefined, false ), { count: 1, gold: 10, scraps: 10 } );
	assert.equal( opened, 1 );
});

test("A repair the shop drops is sent once more", async () => {
	const worn = { slot: 6, quantity: 1, durability: 40, tooltip: { fields: { maxDurability: 50 } } };
	const gameplay = {
		inventory: [ worn ],
		progression: { gold: "1000" },
		target: 9,
		targetCapabilities: 0x8,
		shop: { npc: 9, offers: [ {} ] }
	};
	let sent = 0;
	const client = {
		gameplay,
		command( command: { kind: string; } ) {
			if ( command.kind === "shop-repair" && ++sent === 2 ) {
				worn.durability = 50;
				gameplay.progression.gold = "900";
			}
			return 0;
		},
		sleepUntil: async ( p: () => boolean ) => p()
	} as unknown as HeadlessClient;
	assert.equal( await repairAll( client ), 100 );
	assert.equal( sent, 2 );
});

test("A refused sale that left no merchant selected selects it again", async () => {
	const bag = [ row( 13, "ITEM_ETC_ARCHEMY_MATERIAL_CH_TIGER1", 1 ) ];
	loadPrices( bag.map( i => i.codename ) );
	const here = { x: 0, y: 0, dungeon: false };
	const gameplay = {
		inventory: bag,
		progression: { level: 20, masteries: [], gold: "0" },
		target: 9,
		targetCapabilities: 0x1,
		shop: { npc: 9, offers: [ {} ] }
	};
	let selected = 0;
	const client = {
		gameplay,
		tracked: () => [ { gid: 9, kind: "npc", name: "Smith", search: "smith", pos: here } ],
		localPosition: () => ({ point: here, height: 0 }),
		isDead: () => false,
		note: () => 0,
		command( command: { kind: string; } ) {
			if ( command.kind === "select" ) selected++, gameplay.target = 9;
			else if ( command.kind === "shop-sell" && !selected ) gameplay.target = 0;
			else if ( command.kind === "shop-sell" ) {
				gameplay.inventory = [];
				gameplay.progression.gold = "10";
			}
			return 0;
		},
		sleepUntil: async ( p: () => boolean ) => p()
	} as unknown as HeadlessClient;
	assert.deepEqual( await sellJunk( client, undefined, false ), { count: 1, gold: 10, scraps: 10 } );
	assert.equal( selected, 1 );
});

test("Armour the next degree replaces within four levels is not bought", () => {
	// Play, 2026-12-03: a degree 6 set at level 52, degree 7 on half an hour later.
	const shelf = [ { typeFlags: 100, needs: 44 }, { typeFlags: 100, needs: 54 }, { typeFlags: 200, needs: 60 } ];
	assert.equal( waitsForNext( shelf, 100, 52 ), true );
	assert.equal( waitsForNext( shelf, 100, 49 ), false, "five levels of wear" );
	assert.equal( waitsForNext( shelf, 100, 54 ), false, "the next is the one on the shelf" );
	assert.equal( waitsForNext( shelf, 200, 52 ), false );
});
