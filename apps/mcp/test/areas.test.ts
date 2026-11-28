/*
===========================================================================

areas.test.ts - hunting areas by the walk there

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { areaLevel, betterArea, reachableAreas, Walks } from "../src/areas";
import { toWorld } from "../src/geo";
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
