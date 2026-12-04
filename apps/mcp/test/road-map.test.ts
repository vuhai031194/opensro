/*
===========================================================================

road-map.test.ts - long ways found on the lattice and walked along it

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { Walks } from "../src/areas";
import { distance, fromWorld, toWorld, type WorldPoint } from "../src/geo";
import type { NavAnswer, NavPose, NavQuery } from "../src/nav";
import { roadStride } from "../src/nav-stride";
import { ROAD_MAP_FORMAT, RoadMap } from "../src/road-map";

const at = ( x: number, y: number ): WorldPoint => ({ x, y, dungeon: false });
const pose = ( p: WorldPoint ): NavPose => {
	const w = fromWorld( p.x, p.y, 0 );
	return { region: w.regionId, x: w.x, y: 0, z: w.z };
};

/*
================
land

A lattice of wide by high spots from (0, 0), without the ones cut says; gaps join
spots by their cells.
================
*/
function land(
	wide: number,
	high: number,
	cut: ( x: number, y: number ) => boolean,
	gaps: readonly (readonly [number, number, number, number, number])[] = []
) {
	const cells: [number, number][] = [];
	for ( let x = 0; x < wide; x++ ) for ( let y = 0; y < high; y++ ) if ( !cut( x, y ) ) cells.push( [ x, y ] );
	const index = new Map( cells.map( ( [x, y], i ) => [ `${x},${y}`, i ] ) );
	const steps = [ [ 1, 0, 100 ], [ 0, 1, 100 ], [ 1, 1, 141 ], [ 1, -1, 141 ] ] as const;
	const spot = ( x: number, y: number ) => index.get( `${x},${y}` );
	return new RoadMap( {
		format: ROAD_MAP_FORMAT,
		version: 1,
		step: 100,
		spots: cells.map( ( [x, y] ) => [ x * 100, y * 100 ] as const ),
		ways: [
			...cells.flatMap( ( [x, y], i ) =>
				steps.flatMap( ( [dx, dy, length] ) => {
					const to = spot( x + dx, y + dy );
					return to === undefined ? [] : [ [ i, to, length ] as const ];
				} )
			),
			...gaps.map( ( [ax, ay, bx, by, length] ) => [ spot( ax, ay )!, spot( bx, by )!, length ] as const )
		]
	} );
}

// A wall at x 1000 with its one opening at the north end, y 2000: a dead end for who walks straight at (2000, 0).
const walled = land( 21, 21, ( x, y ) => x === 10 && y !== 20 );
// The planner of that land: some hundred units at once, and nothing through the wall.
const asked: WorldPoint[] = [];
const planner = {
	roads: walled,
	available: () => true,
	ask: async ( request: Record<string, unknown> ): Promise<NavAnswer> => {
		if ( request.op === "height" ) return { id: 0, ok: true, height: 0 };
		const from = request.from as NavPose, to = request.to as NavPose;
		const a = toWorld( from.region, from.x, from.z ), b = toWorld( to.region, to.x, to.z );
		asked.push( b );
		const through = (a.x < 1000) !== (b.x < 1000) && Math.min( a.y, b.y ) < 1800;
		if ( through || distance( a, b ) > 800 ) return { id: 0, ok: false, status: "search-exhausted" };
		return { id: 0, ok: true, status: "ready", points: [ to ] };
	}
};

test("The way round a wall is found at once, and its length is the walk's", async () => {
	const way = walled.way( at( 20, 0 ), at( 1980, 0 ) )!;
	assert.ok( way.points.some( p => p.x === 1000 && p.y === 2000 ), "through the opening" );
	assert.ok( way.length > 4400 && way.length < 5000, String( way.length ) );
	const walks = new Walks( planner as unknown as NavQuery );
	assert.equal( await walks.length( at( 20, 0 ), at( 1980, 0 ) ), way.length );
	// The walk map's null came of strides that ran into the wall.
	const mapped = new Walks( planner as unknown as NavQuery, undefined, { length: () => null } );
	assert.equal( await mapped.length( at( 20, 0 ), at( 1980, 0 ) ), way.length );
});

test("Where the map knows no way it says nothing", () => {
	const island = land( 21, 3, x => x === 10 );
	assert.equal( island.way( at( 0, 0 ), at( 2000, 0 ) ), undefined );
	assert.equal( island.way( at( 0, 0 ), at( 500, 900 ) ), undefined, "no spot near the goal" );
	// A bridge over the gap, as the tool's later rounds write it.
	const bridged = land( 21, 3, x => x === 10, [ [ 9, 1, 11, 1, 230 ] ] );
	assert.ok( bridged.way( at( 0, 0 ), at( 2000, 0 ) ) );
});

test("A long walk goes along the road map, a stride at a time, and never into the dead end", async () => {
	let here = at( 20, 0 ), strides = 0;
	const goal = at( 1980, 0 );
	while ( distance( here, goal ) > 1 && strides < 20 ) {
		const stride = await roadStride( planner, pose( here ), here, goal );
		strides++;
		if ( !stride ) break;
		assert.ok( distance( here, stride.end ) <= 620 );
		here = stride.end;
	}
	assert.ok( here.x > 1400 && distance( here, goal ) <= 720, "the last of it is planned whole" );
	assert.ok( strides >= 6 && strides <= 10, String( strides ) );
});

test("A way whose first leg is longer than a stride is walked too", async () => {
	// Towns are joined to fields up to 900 units off: the spot under the walker was the farthest within a stride.
	const town = new RoadMap( {
		format: ROAD_MAP_FORMAT,
		version: 1,
		step: 100,
		spots: [ [ 0, 0 ], [ 750, 0 ], [ 850, 0 ], [ 1500, 0 ] ],
		ways: [ [ 0, 1, 760 ], [ 1, 2, 100 ], [ 2, 3, 660 ] ]
	} );
	const here = at( 10, 0 ), nav = { ...planner, roads: town };
	nav.ask = async request =>
		request.op === "height" ?
			{ id: 0, ok: true, height: 0 } :
			{ id: 0, ok: true, status: "ready", points: [ request.to as NavPose ] };
	assert.equal( (await roadStride( nav, pose( here ), here, at( 1500, 0 ) ))?.end.x, 750 );
});

test("A short way the planner gave up on whole goes along the map all the same", async () => {
	const here = at( 0, 0 ), goal = at( 500, 0 );
	const stride = await roadStride( planner, pose( here ), here, goal, { failed: true } );
	assert.ok( stride && distance( stride.end, goal ) < 300 );
});

test("A short way is planned whole, and a near goal the map goes far round to", async () => {
	assert.equal( await roadStride( planner, pose( at( 0, 0 ) ), at( 0, 0 ), at( 500, 0 ) ), undefined );
	assert.equal( await roadStride( planner, pose( at( 800, 0 ) ), at( 800, 0 ), at( 1200, 0 ) ), undefined );
	assert.equal( await roadStride( { ask: planner.ask }, pose( at( 0, 0 ) ), at( 0, 0 ), at( 1980, 0 ) ), undefined );
});

test("A field with a spot of its own is reached by that spot's ways, not over a cliff from the nearest", () => {
	// The field (500, 450) lies under a cliff: 50 units from the lattice in a line, joined only from the far side.
	const spots: [number, number][] = [ [ 500, 500 ], [ 400, 500 ], [ 300, 400 ], [ 300, 300 ], [ 400, 300 ], [
		500,
		450
	] ];
	const ways = spots.slice( 1 ).map( ( _, i ) => [ i, i + 1, 150 ] as const );
	const map = new RoadMap( { format: ROAD_MAP_FORMAT, version: 1, step: 100, spots, ways } );
	assert.equal( map.way( at( 500, 500 ), at( 500, 450 ) )!.length, 750 );
	// Where nothing is known of the goal, the spots by it are all there is.
	assert.ok( map.way( at( 500, 500 ), at( 500, 420 ) )!.length < 200 );
	const island = new RoadMap( {
		format: ROAD_MAP_FORMAT,
		version: 1,
		step: 100,
		spots: [ ...spots, [ 560, 450 ] ],
		ways: [ ...ways.slice( 0, 4 ), [ 5, 6, 60 ] ]
	} );
	assert.equal( island.way( at( 500, 500 ), at( 500, 450 ) ), undefined, "no way known is not one of 60 units" );
});
