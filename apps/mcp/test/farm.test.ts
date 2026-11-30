/*
===========================================================================

farm.test.ts - the monster levels a character farms by its gear

Pure rules (farm.ts) and the straightness of an area's own walks
(areas.ts openness). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { openness } from "../src/areas";
import { degreeForLevel, farmWindow, PLAIN_WINDOW, SUN_WINDOW, sunReady, WARY_WINDOW } from "../src/farm";
import type { HuntArea } from "../src/guide";
import { areaOutgrown } from "../src/runtime-field";

const PARTS = [ "HA", "SA", "BA", "LA", "AA", "FA" ];
const set = ( degree: string, weapon = `ITEM_CH_BOW_${degree}_C_RARE` ) =>
	[
		...PARTS.map( ( part, slot ) => ({ slot, codename: `ITEM_CH_W_CLOTHES_${degree}_${part}_C_RARE` }) ),
		{ slot: 6, codename: weapon }
	] as unknown as InventoryItem[];

test("a degree opens at its seal gear's level", () => {
	assert.equal( degreeForLevel( 1 ), 1 );
	assert.equal( degreeForLevel( 41 ), 5 );
	assert.equal( degreeForLevel( 42 ), 6 );
	assert.equal( degreeForLevel( 90 ), 10 );
});

test("the full Sun set of the level's degree opens the higher window", () => {
	assert.equal( sunReady( set( "05" ), 36 ), true );
	assert.equal( sunReady( set( "05" ), 41 ), true );
	assert.equal( sunReady( set( "05" ), 42 ), false, "a degree 6 weapon and arms can be worn" );
	// The chest of a degree opens five levels after its weapon.
	const mixed = set( "05" ).map( i => i.slot === 2 ? { ...i, codename: "ITEM_CH_W_CLOTHES_04_BA_C_RARE" } : i );
	assert.equal( sunReady( mixed, 36 ), true );
	assert.equal( sunReady( mixed, 37 ), false );
	assert.equal( sunReady( set( "05", "ITEM_CH_BOW_05_C" ), 36 ), false, "a plain weapon" );
	assert.equal( sunReady( set( "05", "ITEM_CH_BOW_05_A_RARE" ), 36 ), false, "a Star seal is not Sun" );
	assert.equal( sunReady( set( "05" ).slice( 1 ), 36 ), false, "a missing piece" );
	assert.deepEqual( farmWindow( set( "05" ), 36, [], 0 ), SUN_WINDOW );
	assert.deepEqual( farmWindow( set( "05" ), 36, [ 1000, 2000 ], 3000 ), PLAIN_WINDOW, "two deaths" );
	assert.deepEqual( farmWindow( set( "05" ), 36, [ 1000, 2000 ], 60 * 60000 ), SUN_WINDOW, "old deaths" );
	assert.deepEqual( farmWindow( set( "05" ), 36, [], 3000, [ 1000 ] ), WARY_WINDOW, "one scare" );
	assert.deepEqual( farmWindow( set( "05" ), 36, [], 3000, [ 1000, 2000 ] ), PLAIN_WINDOW, "two scares" );
});

test("a strong character outgrows monsters at its own level", () => {
	assert.equal( areaOutgrown( 36, 36, SUN_WINDOW ), true );
	assert.equal( areaOutgrown( 36, 39, SUN_WINDOW ), false );
	assert.equal( areaOutgrown( 36, 34, PLAIN_WINDOW ), false );
	assert.equal( areaOutgrown( 36, 33, PLAIN_WINDOW ), true );
});

test("walls inside an area lower its openness", async () => {
	const center = { x: 0, y: 0, dungeon: false };
	const area = {
		center,
		points: [ { x: 100, y: 0, dungeon: false }, { x: 0, y: 50, dungeon: false } ]
	} as unknown as HuntArea;
	assert.equal( await openness( area, { length: async ( _f, to ) => Math.hypot( to.x, to.y ) } ), 1 );
	assert.equal( await openness( area, { length: async ( _f, to ) => 2 * Math.hypot( to.x, to.y ) } ), 0.5 );
	assert.equal( await openness( area, { length: async () => null } ), 0.3 );
	assert.equal( await openness( area, { length: async () => undefined } ), 1 );
});
