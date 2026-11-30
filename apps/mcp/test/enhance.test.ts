/*
===========================================================================

enhance.test.ts - which worn pieces a full storage's elixirs go into

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { findElixir } from "../src/reinforce";
import type { Runtime } from "../src/runtime";
import { elixirSurplus, enhanceFromStorage, wantsPlus } from "../src/runtime-enhance";

// typeFlags by TID3: weapon 6, armour 3, accessory 5.
const flags = ( group: number ) => 0x0c | 0x20 | group << 7 | 1 << 11;
const item = ( slot: number, codename: string, group: number, plus: number ) =>
	({ slot, codename, typeFlags: flags( group ), plus, quantity: 1, refObjId: slot }) as unknown as InventoryItem;

test("worn pieces under +5 want elixirs, the weapon first; the bag's and the better ones do not", () => {
	const inventory = [
		item( 0, "ITEM_CH_W_CLOTHES_05_HA_C_RARE", 3, 1 ),
		item( 1, "ITEM_CH_W_CLOTHES_05_BA_C_RARE", 3, 5 ),
		item( 6, "ITEM_CH_BOW_05_C_RARE", 6, 3 ),
		item( 9, "ITEM_CH_RING_05_C_RARE", 5, 0 ),
		item( 20, "ITEM_CH_RING_04_C_RARE", 5, 0 )
	];
	assert.deepEqual( wantsPlus( inventory ).map( i => i.slot ), [ 6, 0, 9 ] );
});

test("each piece takes its own family's elixir", () => {
	const bag = [
		item( 13, "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_WEAPON_B", 10, 0 ),
		item( 14, "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_ARMOR_B", 10, 0 )
	];
	assert.equal( findElixir( bag, item( 0, "ITEM_CH_W_CLOTHES_05_HA_C_RARE", 3, 0 ) )?.slot, 14 );
	assert.equal( findElixir( bag, item( 9, "ITEM_CH_RING_05_C_RARE", 5, 0 ) ), undefined );
});

test("stored elixirs that fit a worn piece under +5 are used, unless the playbook said no", async () => {
	// Owner, 2026-11-30: every worn piece to +5, not only when the storage fills.
	const worn = item( 0, "ITEM_CH_W_CLOTHES_05_HA_C_RARE", 3, 1 );
	const storage = {
		phase: "open",
		capacity: 150,
		items: [ item( 3, "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_ARMOR_B", 10, 0 ) ]
	};
	const rt = { autoEnhance: false, client: { gameplay: { storage, inventory: [ worn ] } } };
	const notes = await enhanceFromStorage.call( rt as unknown as Runtime );
	assert.match( notes[0]!, /this playbook keeps them/ );
	// Nothing fits the worn gear: nothing is said.
	const none = {
		autoEnhance: true,
		client: { gameplay: { storage: { ...storage, items: [] }, inventory: [ worn ] } }
	};
	assert.deepEqual( await enhanceFromStorage.call( none as unknown as Runtime ), [] );
});

test("twenty elixirs of one family are far too many", () => {
	const stored = ( count: number ) =>
		Array.from( { length: count }, ( _, i ) => item( i, "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_ARMOR_B", 10, 0 ) );
	assert.equal( elixirSurplus( stored( 19 ) ), false );
	assert.equal( elixirSurplus( stored( 20 ) ), true );
});
