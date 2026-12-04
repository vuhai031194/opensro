/*
===========================================================================

shop-gear.test.ts - when the jewellery shop is worth a visit, and what is bought there

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { HeadlessClient } from "../src/client";
import { buyUpgrades, jewelleryDue } from "../src/shop-gear";

// itemdata's levels: the ring, the earring and the necklace open two levels apart.
const FIRST: Readonly<Record<string, readonly number[]>> = {
	RING: [ 1, 8, 16, 24, 32, 42, 52, 64, 76 ],
	EARRING: [ 1, 10, 18, 26, 34, 44, 54, 66, 78 ],
	NECKLACE: [ 1, 12, 20, 28, 36, 46, 56, 68, 80 ]
};
const levelOf = ( codename: string ) => {
	const m = /^ITEM_CH_(RING|EARRING|NECKLACE)_(\d\d)_A$/.exec( codename );
	return m ? FIRST[m[1]!]![Number( m[2] ) - 1] : undefined;
};

// Worn jewellery by degree: earring, necklace and the two rings.
function worn( ...degrees: (number | undefined)[] ) {
	return degrees.flatMap( ( degree, i ) =>
		degree === undefined ? [] : [ { slot: 9 + i, tooltip: { fields: { itemClass: degree * 3 - 2 } } } ]
	) as unknown as Parameters<typeof jewelleryDue>[0];
}

test("The jewellery shop is visited for a piece behind its level or a bare socket", () => {
	// Play, 2026-12-03: a degree 4 necklace and rings at level 70.
	assert.equal( jewelleryDue( worn( 8, 4, 4, 4 ), 70, levelOf ), true );
	assert.equal( jewelleryDue( worn( 8, 8, 8, 8 ), 70, levelOf ), false, "all at the level's degree" );
	assert.equal( jewelleryDue( worn( 8, 8, 8 ), 70, levelOf ), true, "one ring only" );
	assert.equal( jewelleryDue( worn( 8, 8, 8, 9 ), 70, levelOf ), false, "a better one is no reason" );
});

test("The shop is not walked to while the next degree opens within four levels", () => {
	assert.equal( jewelleryDue( worn( 8, 8, 7, 7 ), 72, levelOf ), false, "degree 9 rings at 76" );
	assert.equal( jewelleryDue( worn( 8, 8, 7, 7 ), 71, levelOf ), true );
	assert.equal( jewelleryDue( worn( 9, 9, 8, 8 ), 80, levelOf ), true, "no degree 10 known" );
});

/*
================
jewelleryShop

An open shop of one ring and a character whose moves the game accepts; a
purchase lands in the first free bag slot.
================
*/
function jewelleryShop( gold: number, rings: number ) {
	// A ring (type 1/5, part 3): its tooltip carries the absorption the gain is read from.
	const RING = 0x2c | 5 << 7 | 3 << 11;
	const ring = ( slot: number, refObjId: number, absorb: number ) => ({
		slot,
		refObjId,
		codename: `ITEM_CH_RING_0${refObjId}_A`,
		typeFlags: RING,
		quantity: 1,
		plus: 0,
		durability: 1,
		variance: "0",
		magic: [],
		tooltip: {
			fields: {
				itemClass: refObjId * 3 - 2,
				varianceFloatMin1e0: absorb,
				varianceFloatMax1e4: absorb,
				varianceFloatPerPlus1e8: 0,
				varianceFloatMin200: absorb,
				varianceFloatMax204: absorb,
				varianceFloatPerPlus208: 0
			}
		}
	});
	const gameplay = {
		inventory: Array.from( { length: rings }, ( _, i ) => ring( 11 + i, 4, 5 ) ),
		inventorySlotCount: 40,
		inventoryPending: false,
		notices: [],
		progression: { gold, level: 70, masteries: [] },
		guide: { country: 0 },
		localSex: 1,
		shop: { npc: 1, offers: [ { tab: 0, slot: 0, refObjId: 8, price: 705000, items: [ ring( 0, 8, 20 ) ] } ] }
	};
	const bought: number[] = [];
	const client = {
		gameplay,
		command( command: { kind: string; source?: number; destination?: number; } ) {
			if ( command.kind === "shop-buy" ) {
				let slot = 13;
				while ( gameplay.inventory.some( i => i.slot === slot ) ) slot++;
				gameplay.inventory = [ ...gameplay.inventory, ring( slot, 8, 20 ) ];
				gameplay.progression = { ...gameplay.progression, gold: gameplay.progression.gold - 705000 };
				bought.push( slot );
			}
			if ( command.kind === "inventory-move" ) {
				const { source, destination } = command;
				gameplay.inventory = gameplay.inventory.map( i =>
					i.slot === source ?
						{ ...i, slot: destination! } :
						i.slot === destination ?
						{ ...i, slot: source! } :
						i
				);
			}
			return 1;
		},
		sleepUntil: async ( predicate: () => boolean ) => predicate()
	};
	return { client: client as unknown as HeadlessClient, gameplay, bought };
}

test("The same ring is bought for both fingers, and not a third time", async () => {
	const shop = jewelleryShop( 10_000_000, 2 );
	const notes = await buyUpgrades( shop.client, undefined, 20000 );
	assert.equal( shop.bought.length, 2, notes.join( "; " ) );
	const on = shop.gameplay.inventory.filter( i => i.slot === 11 || i.slot === 12 ).map( i => i.refObjId );
	assert.deepEqual( on, [ 8, 8 ] );
});

test("A purse that pays for one ring buys one", async () => {
	const shop = jewelleryShop( 1_000_000, 2 );
	await buyUpgrades( shop.client, undefined, 20000 );
	assert.equal( shop.bought.length, 1 );
});
