/*
===========================================================================

walk-map.test.ts - walk lengths looked up instead of searched

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { soon, Walks } from "../src/areas";
import { loadWalkMap, WALK_MAP_FORMAT, WalkMap, type WalkMapFile } from "../src/walk-map";

const at = ( x: number, y: number ) => ({ x, y, dungeon: false });
const FILE: WalkMapFile = {
	format: WALK_MAP_FORMAT,
	version: 1,
	hubs: [ [ 0, 0 ], [ 2000, 0 ] ],
	goals: [ [ 1000, 0 ], [ 1080, 0 ], [ 1000, 900 ] ],
	walks: [ [ [ 0, 1200 ], [ 1, 1500 ], [ 2, -1 ] ], [ [ 0, 1100 ] ] ]
};

test("A walk from a town to a mapped field is looked up, either way round", () => {
	const map = new WalkMap( FILE );
	assert.equal( map.length( at( 0, 0 ), at( 1000, 0 ) ), 1200 );
	assert.equal( map.length( at( 1000, 0 ), at( 0, 0 ) ), 1200 );
	// Some steps off the hub and the field: added in a straight line, the nearest field answers.
	assert.equal( map.length( at( 0, 100 ), at( 1000, 30 ) ), 1330 );
	assert.equal( map.length( at( 0, 0 ), at( 1070, 0 ) ), 1510 );
	assert.equal( map.length( at( 2000, 0 ), at( 1000, 0 ) ), 1100 );
});

test("No way is an answer, a place off the map or under ground is not", () => {
	const map = new WalkMap( FILE );
	assert.equal( map.length( at( 0, 0 ), at( 1000, 900 ) ), null );
	assert.equal( map.length( at( 0, 0 ), at( 1500, 0 ) ), undefined );
	assert.equal( map.length( at( 600, 0 ), at( 1000, 0 ) ), undefined );
	assert.equal( map.length( { ...at( 0, 0 ), dungeon: true }, at( 1000, 0 ) ), undefined );
});

test("The map is asked before the route service, and a file of another kind is no map", async () => {
	// No route service at all: only the map can answer.
	const walks = new Walks( null, undefined, new WalkMap( FILE ) );
	assert.equal( await walks.length( at( 0, 0 ), at( 1000, 0 ) ), 1200 );
	assert.equal( await walks.length( at( 600, 0 ), at( 1000, 0 ) ), undefined );
	const dir = mkdtempSync( path.join( os.tmpdir(), "walk-map-" ) ), file = path.join( dir, "walk-map.json" );
	try {
		assert.equal( loadWalkMap( file ), null );
		writeFileSync( file, JSON.stringify( { ...FILE, version: 2 } ) );
		assert.equal( loadWalkMap( file ), null );
		writeFileSync( file, JSON.stringify( FILE ) );
		assert.equal( loadWalkMap( file )?.length( at( 0, 0 ), at( 1000, 0 ) ), 1200 );
	} finally {
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("Wanted soon, a slow search counts as unknown", async () => {
	const slow = new Promise<number>( resolve => setTimeout( () => resolve( 700 ), 3000 ).unref() );
	const hold = setTimeout( () => {}, 5000 );
	assert.equal( await soon( slow, true ), undefined );
	assert.equal( await soon( Promise.resolve( 700 ), true ), 700 );
	assert.equal( await soon( Promise.resolve( null ), false ), null );
	clearTimeout( hold );
});
