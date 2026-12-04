/*
===========================================================================

areas.test.ts - hunting areas by the walk there

===========================================================================
*/
import { test } from "node:test";
import path from "node:path";
import os from "node:os";
import { mkdtempSync } from "node:fs";
import assert from "node:assert/strict";
import { walkOrigin } from "../src/actions";
import { areaLevel, betterArea, reachableAreas, speciesAround, Walks } from "../src/areas";
import { outgrownWalk } from "../src/outgrown";
import { fromWorld, toWorld } from "../src/geo";
import { type AtlasEntry, huntAreas } from "../src/guide";
import type { NavQuery } from "../src/nav";

const REGION = 25000;
const AT = ( x: number, z: number ) => toWorld( REGION, x, z );
const HOME = AT( 0, 0 );

// Two spawn points ten units apart, x in region units (a tenth of a map unit).
function nest( refObjId: number, level: number, x: number ): AtlasEntry {
	return {
		refObjId,
		name: `m${refObjId}`,
		nameKey: `m${refObjId}`,
		level,
		points: [ { regionId: REGION, x, z: 0 }, { regionId: REGION, x: x + 100, z: 0 } ]
	};
}

// Level 20 wolves near and far, level 14 tigers where the hunt stands.
const ATLAS = [ nest( 1, 20, 3000 ), nest( 2, 20, 8000 ), nest( 3, 14, -3000 ) ];

type Answer = Partial<Awaited<ReturnType<NavQuery["ask"]>>>;

function navAnswering( answer: () => Answer ) {
	let routes = 0;
	const nav = {
		available: () => true,
		ask: async ( request: { op: string; to?: unknown; } ) => {
			if ( request.op === "height" ) return { id: 0, ok: true, height: 0 };
			routes++;
			return { id: 0, ...answer(), ...(answer().ok ? { points: [ request.to ] } : {}) };
		}
	} as unknown as NavQuery;
	return { nav, routes: () => routes };
}

test("A walk is asked once; no route is remembered, a failing service is not", async () => {
	const none = navAnswering( () => ({ ok: false }) );
	const walks = new Walks( none.nav );
	assert.equal( await walks.length( HOME, AT( 1000, 0 ) ), null );
	assert.equal( await walks.length( HOME, AT( 1000, 0 ) ), null );
	assert.equal( none.routes(), 1 );
	const broken = navAnswering( () => ({ ok: false, error: "sro-navquery exited" }) );
	const retried = new Walks( broken.nav );
	assert.equal( await retried.length( HOME, AT( 1000, 0 ) ), undefined );
	assert.equal( await retried.length( HOME, AT( 1000, 0 ) ), undefined );
	assert.equal( broken.routes(), 2 );
	const found = new Walks( navAnswering( () => ({ ok: true }) ).nav );
	assert.equal( Math.round( (await found.length( HOME, AT( 1000, 0 ) ))! ), 100 );
	assert.equal( await new Walks( null ).length( HOME, AT( 1000, 0 ) ), undefined );
});

test("The character's own walk starts at its feet, not on the ground under the bridge it stands on", async () => {
	// Hotan's west gate, play, 2026-12-04: the gorge 600 under it had no way to the smith.
	const starts: number[] = [];
	const walks = new Walks( {
		available: () => true,
		ask: async ( q: { op: string; from?: { y: number; }; to?: unknown; } ) => {
			if ( q.op === "height" ) return { id: 0, ok: true, height: -587 };
			starts.push( q.from!.y );
			return q.from!.y === 12 ?
				{ id: 0, ok: true, status: "ready", points: [ q.to ] } :
				{ id: 0, ok: false, status: "blocked" };
		}
	} as unknown as NavQuery );
	const bridge = { x: -146, y: 42, dungeon: false }, smith = { x: 50, y: 77, dungeon: false };
	walks.standing = () => ({ point: bridge, wire: fromWorld( bridge.x, bridge.y, 12 ) });
	assert.equal( Math.round( (await walks.length( bridge, smith ))! ), 199 );
	assert.equal( await walks.length( { ...bridge, y: 300 }, smith ), null, "another spot is on the ground" );
	assert.deepEqual( starts, [ 12, -587 ] );
});

test("Areas no walk reaches are set apart, and the time limit leaves the rest", async () => {
	const areas = huntAreas( ATLAS, { level: 20, from: HOME } );
	assert.equal( areas.length, 2 );
	const split = await reachableAreas( areas, HOME, {
		length: async () => null
	}, { want: 5, budgetMs: 1000 } );
	assert.equal( split.unreached.length, 2 );
	const slow = await reachableAreas( areas, HOME, {
		length: () => new Promise<number>( () => {} )
	}, { want: 5, budgetMs: 20 } );
	assert.deepEqual( [ slow.reached.length, slow.unchecked.length ], [ 0, 2 ] );
});

test("An area's level is the mean of the spawn points a hunt there covers", () => {
	assert.equal( areaLevel( ATLAS, AT( -2950, 0 ), 30 ), 14 );
	assert.equal( areaLevel( ATLAS, AT( 100000, 0 ), 30 ), undefined );
});

test("A better area is the reachable one with the best walk, not the one left", async () => {
	const q = { level: 20, origin: HOME, current: AT( -2950, 0 ), supply: [] };
	// The near wolves lie behind a mountain: a long walk. The far ones are direct.
	const behind = await betterArea( ATLAS, q, {
		length: async ( _, to ) => to.x < AT( 5000, 0 ).x ? 1900 : 820
	} );
	assert.equal( Math.round( behind!.area.center.x ), Math.round( AT( 8050, 0 ).x ) );
	assert.equal( behind!.walk, 820 );
	assert.equal( await betterArea( ATLAS, q, { length: async () => null } ), undefined );
	assert.equal( await betterArea( ATLAS, q, { length: async () => 3600 } ), undefined, "too long a walk" );
});

test("a no-walk answer is not kept across a restart", async () => {
	const file = path.join( mkdtempSync( path.join( os.tmpdir(), "sro-walks-" ) ), "walks.json" );
	let asked = 0;
	const nav = {
		available: () => true,
		ask: async ( q: { op: string; } ) => {
			if ( q.op !== "route" ) return { ok: true, height: 0 };
			asked++;
			return { ok: false, error: "the search timed out" };
		}
	} as unknown as NavQuery;
	const from = { x: 100, y: 100, dungeon: false }, to = { x: 900, y: 100, dungeon: false };
	const first = await new Walks( nav, file ).length( from, to );
	const again = await new Walks( nav, file ).length( from, to );
	assert.equal( again, first );
	// "No walk" is asked again after a restart: a slow search reads the same.
	assert.equal( first, null );
	assert.equal( again, null );
	assert.equal( asked, 2 );
});

test("a walk found is read back from the file", async () => {
	const file = path.join( mkdtempSync( path.join( os.tmpdir(), "sro-walks-" ) ), "walks.json" );
	let asked = 0;
	const nav = {
		available: () => true,
		ask: async ( q: { op: string; to?: unknown; } ) => {
			if ( q.op !== "route" ) return { ok: true, height: 0 };
			asked++;
			return { ok: true, points: [ q.to ] };
		}
	} as unknown as NavQuery;
	const from = { x: 100, y: 100, dungeon: false }, to = { x: 900, y: 100, dungeon: false };
	const first = await new Walks( nav, file ).length( from, to );
	assert.equal( await new Walks( nav, file ).length( from, to ), first );
	assert.equal( asked, 1 );
});

test("a thin group nearer than a dense field is passed over for it", async () => {
	// Play, 2026-11-29: two nests a little nearer were chosen over a field of 27.
	const field = nest( 4, 20, 8000 );
	const rich = { ...field, points: [ 0, 1, 2, 3, 4 ].flatMap( () => field.points ) };
	const found = await betterArea( [ nest( 1, 20, 3000 ), rich ], {
		level: 20,
		origin: HOME,
		current: AT( -2950, 0 ),
		supply: []
	}, { length: async ( _, to ) => to.x < AT( 5000, 0 ).x ? 300 : 900 } );
	assert.equal( Math.round( found!.area.center.x ), Math.round( AT( 8050, 0 ).x ) );
});

test("a place fled from is taken again when it is the only better one", async () => {
	const walks = { length: async () => 3000 };
	const spot = AT( 8050 + 3000, 0 );
	const found = await betterArea( [ nest( 1, 20, 3000 ) ], {
		level: 20,
		origin: AT( 8050, 0 ),
		current: AT( 100, 0 ),
		supply: [],
		fled: [ spot ],
		avoid: [ spot ]
	}, walks );
	assert.ok( found );
});

test("areas by a fled place or of a species fled twice are passed over while others remain", async () => {
	const q = { level: 20, origin: HOME, current: AT( -2950, 0 ), supply: [] };
	const walks = { length: async () => 500 };
	const shunned = await betterArea( ATLAS, { ...q, shun: new Set( [ 1 ] ) }, walks );
	assert.equal( shunned!.area.species[0]!.refObjId, 2 );
	const fled = await betterArea( ATLAS, { ...q, fled: [ AT( 8050 + 3000, 0 ) ] }, walks );
	assert.equal( fled!.area.species[0]!.refObjId, 1 );
	const only = await betterArea( ATLAS, { ...q, shun: new Set( [ 1, 2 ] ) }, walks );
	assert.ok( only, "no other area: the shunned ones still count" );
});

test("fields by trouble count again, at a lower score, rather than leave no field at all", async () => {
	// Playtest, 2026-11-30: shared trouble spots shut every field near Donwhang and a level-40 blade waited in town.
	const q = { level: 20, origin: HOME, current: AT( -2950, 0 ), supply: [] };
	const walks = { length: async () => 500 };
	const both = [ AT( 3050, 0 ), AT( 8050, 0 ) ];
	const found = await betterArea( ATLAS, { ...q, avoid: both }, walks );
	assert.ok( found, "every field shut: the best of them still" );
	// A risky field loses to a clear one, though it scores higher by itself.
	const clear = await betterArea( ATLAS, { ...q }, walks );
	const risky = await betterArea( ATLAS, { ...q, risky: [ clear!.area.center ] }, walks );
	assert.notEqual( Math.round( risky!.area.center.x ), Math.round( clear!.area.center.x ) );
});

test("A field a little outgrown is left only for a near one; far under, for a far one", () => {
	assert.equal( outgrownWalk( 1 ), 400 );
	assert.equal( outgrownWalk( 3 ), 400 );
	assert.equal( outgrownWalk( 5 ), 900 );
	assert.equal( outgrownWalk( 8 ), 1800 );
	assert.equal( outgrownWalk( 14 ), 3600 );
});

test("Area walks start from the last town only while it is near; far off, from where the character stands", () => {
	// Playtest, 2026-11-30: at Tarim, with Jangan 3,600 units off as the last town, every near field read "too far".
	const at = ( x: number, y: number ) =>
		({
			localPosition: () => ({ point: { x, y, dungeon: false } }),
			gameplay: null
		}) as unknown as Parameters<typeof walkOrigin>[0];
	const field = at( 2840, 357 );
	assert.deepEqual( walkOrigin( field, { x: 6436, y: 1034, dungeon: false } ), { x: 2840, y: 357, dungeon: false } );
	assert.deepEqual( walkOrigin( field, { x: 2600, y: 500, dungeon: false } ), { x: 2600, y: 500, dungeon: false } );
});

test("The species a hunt at a centre covers come from the atlas", () => {
	assert.deepEqual( [ ...speciesAround( ATLAS, AT( 3050, 0 ), 30 ) ], [ 1 ] );
	assert.equal( speciesAround( ATLAS, AT( 100000, 0 ), 30 ).size, 0 );
});
