/*
===========================================================================

patrol.test.ts - a patrol walks from nest to nest

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { distance, fromWorld } from "../src/geo";
import type { AtlasEntry } from "../src/guide";
import { nestPoints, ringPoints } from "../src/patrol";

const CENTRE = { x: -223, y: -77, dungeon: false };
const species = ( level: number, spots: readonly (readonly [number, number])[] ) =>
	({
		refObjId: level,
		name: "m",
		nameKey: "m",
		level,
		points: spots.map( ( [x, y] ) => {
			const wire = fromWorld( x, y, 0 );
			return { regionId: wire.regionId, x: wire.x, z: wire.z };
		} )
	}) as AtlasEntry;

test("The round goes over the nests within reach once, in order around the centre", () => {
	// West of Hotan: the ring's first point, (-156,-77), lies over a cliff.
	const atlas = [
		species( 46, [ [ -295, -30 ], [ -212, -29 ], [ -208, -64 ], [ -206, -131 ], [ -207, -148 ], [ -20, -77 ] ] ),
		species( 60, [ [ -240, -100 ] ] )
	];
	const round = nestPoints( atlas, CENTRE, 96, 47 ).map( p => [ Math.round( p.x ), Math.round( p.y ) ] );
	assert.deepEqual( round, [ [ -206, -131 ], [ -208, -64 ], [ -212, -29 ], [ -295, -30 ] ] );
});

test("Too few nests, or an area under ground, leave the ring", () => {
	const atlas = [ species( 46, [ [ -212, -29 ], [ -206, -131 ] ] ) ];
	assert.deepEqual( nestPoints( atlas, CENTRE, 96, 47 ), [] );
	assert.deepEqual( nestPoints( atlas, { ...CENTRE, dungeon: true }, 96, 47 ), [] );
	const ring = ringPoints( CENTRE, 100 );
	assert.equal( ring.length, 6 );
	assert.ok( ring.every( p => Math.abs( distance( p, CENTRE ) - 70 ) < 0.01 ) );
});
