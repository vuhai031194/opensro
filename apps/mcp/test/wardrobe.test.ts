/*
===========================================================================

wardrobe.test.ts - which stored pieces the level now allows

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { dueFromStorage, piece, ringSockets } from "../src/wardrobe";

const wear = ( ...codenames: string[] ) =>
	codenames.map( ( codename, slot ) => ({ slot, codename }) ) as unknown as InventoryItem[];
const WORN = wear(
	"ITEM_CH_W_CLOTHES_05_AA_C_RARE",
	"ITEM_CH_W_CLOTHES_04_BA_C_RARE",
	"ITEM_CH_BOW_05_C_RARE",
	"ITEM_CH_RING_05_C_RARE",
	"ITEM_CH_RING_04_B"
);

test("a piece's level follows its degree and part", () => {
	assert.equal( piece( "ITEM_CH_BOW_06_C_RARE" )?.requires, 42 );
	assert.equal( piece( "ITEM_CH_W_CLOTHES_06_BA_C_RARE" )?.requires, 47 );
	assert.equal( piece( "ITEM_CH_NECKLACE_05_C_RARE" )?.requires, 36 );
	assert.equal( piece( "ITEM_ETC_HP_POTION_01" ), undefined );
});

test("only what beats the worn piece and the level allows is fetched", () => {
	const stored = [
		"ITEM_CH_BOW_06_C_RARE",
		"ITEM_CH_W_CLOTHES_06_AA_C_RARE",
		"ITEM_CH_W_CLOTHES_05_BA_C_RARE",
		"ITEM_CH_W_CLOTHES_06_BA_C_RARE",
		"ITEM_CH_RING_05_C_RARE",
		"ITEM_CH_RING_06_C_RARE",
		"ITEM_CH_SWORD_06_C_RARE",
		"ITEM_CH_M_HEAVY_06_HA_C_RARE"
	];
	// The plain degree 4 ring is already beaten; the degree 5 chest waits for level 37.
	assert.deepEqual( dueFromStorage( stored, WORN, 36 ), [ "ITEM_CH_RING_05_C_RARE" ] );
	assert.deepEqual( dueFromStorage( stored, WORN, 37 ).sort(), [
		"ITEM_CH_RING_05_C_RARE",
		"ITEM_CH_W_CLOTHES_05_BA_C_RARE"
	] );
	// At 42 the bow, the arms and one ring (it takes the weaker ring's place); the sword and the heavy
	// hat have nothing to replace.
	assert.deepEqual( dueFromStorage( stored, WORN, 42 ).sort(), [
		"ITEM_CH_BOW_06_C_RARE",
		"ITEM_CH_RING_06_C_RARE",
		"ITEM_CH_W_CLOTHES_05_BA_C_RARE",
		"ITEM_CH_W_CLOTHES_06_AA_C_RARE"
	] );
});

test("new rings take the weakest sockets, one each", () => {
	const ring = ( slot: number, codename: string ) => ({ slot, codename }) as unknown as InventoryItem;
	const worn = [ ring( 11, "ITEM_CH_RING_05_C_RARE" ), ring( 12, "ITEM_CH_RING_04_B" ) ];
	assert.deepEqual( ringSockets( worn, 2 ), [ 12, 11 ] );
	assert.deepEqual( ringSockets( worn, 1 ), [ 12 ] );
	assert.deepEqual( ringSockets( [ worn[1]! ], 1 ), [ 11 ] );
});

test("A plain piece stored to wait for its level is fetched too", () => {
	const stored = [ "ITEM_CH_W_CLOTHES_06_AA_B", "ITEM_CH_W_CLOTHES_05_AA_B" ];
	assert.deepEqual( dueFromStorage( stored, WORN, 41 ), [], "the degree 5 plain is no better than the Sun arms" );
	assert.deepEqual( dueFromStorage( stored, WORN, 42 ), [ "ITEM_CH_W_CLOTHES_06_AA_B" ] );
});
