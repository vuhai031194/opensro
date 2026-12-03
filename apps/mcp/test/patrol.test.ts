/*
===========================================================================

patrol.test.ts - a patrol walks from nest to nest

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { distance, fromWorld } from "../src/geo";
import type { AtlasEntry } from "../src/guide";
import { emptyField, nestPoints, ringPoints } from "../src/patrol";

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

test("A field with nothing to fight for 45 s is left far, unless it is pinned or gave a kill", () => {
	const left: string[] = [];
	const rt = ( kills: number ) =>
		({
			client: { kills, note: () => {} },
			deps: { character: "Tester" },
			stuckCentres: [],
			leaveStuckArea: async ( _h: unknown, why: string ) => void left.push( why )
		}) as never;
	const hunt = ( plan: object = {} ) =>
		({ plan: { center: CENTRE, targets: [], ...plan }, idleSince: 1000, killsAtStart: 3 }) as never;
	assert.equal( emptyField( rt( 3 ), hunt(), 40000 ), false, "not yet" );
	assert.equal( emptyField( rt( 4 ), hunt(), 60000 ), false, "it gave a kill" );
	assert.equal( emptyField( rt( 3 ), hunt( { stay: true } ), 60000 ), false );
	assert.deepEqual( left, [] );
	assert.equal( emptyField( rt( 3 ), hunt(), 60000 ), true );
	assert.deepEqual( left, [ "no monster around (-223, -77) in 45 s" ] );
});
