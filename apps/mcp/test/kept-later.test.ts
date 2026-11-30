/*
===========================================================================

kept-later.test.ts - the plain drop kept until its level (outfit.ts
keptForLater). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { keptForLater } from "../src/outfit";

const BOW = 0x2c | 6 << 7 | 6 << 11;

/*
================
bow

A bow whose every stat field reads power, so a higher power scores higher.
================
*/
function bow( slot: number, codename: string, power: number ) {
	const fields = new Proxy( {}, { get: () => power } );
	return {
		slot,
		codename,
		refObjId: slot,
		typeFlags: BOW,
		quantity: 1,
		plus: 0,
		variance: "0",
		magic: [],
		tooltip: { fields }
	} as unknown as InventoryItem;
}

test("Only the best plain piece that beats the worn one is kept for its level", () => {
	const worn = [ bow( 6, "ITEM_CH_BOW_02_A", 20 ) ];
	const weaker = bow( 13, "ITEM_CH_BOW_01_A", 10 ),
		better = bow( 14, "ITEM_CH_BOW_03_A", 30 ),
		best = bow( 15, "ITEM_CH_BOW_04_A", 40 ),
		sealed = bow( 16, "ITEM_CH_BOW_05_C_RARE", 50 );
	const kept = keptForLater( worn, [ weaker, better, best, sealed ], "int", () => true, [ 6 ] );
	assert.deepEqual( [ ...kept ], [ best ], "seal gear has its own rules" );
	assert.equal( keptForLater( worn, [ weaker ], "int", () => true, [ 6 ] ).size, 0 );
	assert.equal( keptForLater( worn, [ best ], "int", () => false, [ 6 ] ).size, 0, "never fits the body" );
});
