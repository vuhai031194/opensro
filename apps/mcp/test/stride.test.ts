/*
===========================================================================

stride.test.ts - long routes planned a stride at a time (nav-stride.ts) and
the teleport that lands far from a far goal (travel.ts)

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Walk } from "../src/areas";
import { distance, fromWorld, toWorld, type WorldPoint } from "../src/geo";
import type { NavAnswer, NavPose } from "../src/nav";
import { measureByStrides, strideToward } from "../src/nav-stride";
import type { TeleportData, TeleportPoint } from "../src/teleports";
import { Journeys } from "../src/travel";

const at = ( x: number, y: number ): WorldPoint => ({ x, y, dungeon: false });
const pose = ( p: WorldPoint ): NavPose => {
	const w = fromWorld( p.x, p.y, 0 );
	return { region: w.regionId, x: w.x, y: 0, z: w.z };
};

// A planner that gives up on anything over 1,200 units, as the real one
// does on long ways; blocked(point) are spots it cannot reach.
function planner( blocked: ( p: WorldPoint ) => boolean = () => false ) {
	return {
		ask: async ( request: Record<string, unknown> ): Promise<NavAnswer> => {
			if ( request.op === "height" ) return { id: 0, ok: true, height: 0 };
			const from = request.from as NavPose, to = request.to as NavPose;
			const a = toWorld( from.region, from.x, from.z ), b = toWorld( to.region, to.x, to.z );
			if ( blocked( b ) || distance( a, b ) > 1200 ) {
				return { id: 0, ok: false, status: "search-exhausted" };
			}
			return { id: 0, ok: true, status: "ready", points: [ to ] };
		}
	};
}

test("A walk too long to plan whole is measured a stride at a time", async () => {
	const from = at( 6000, 1000 ), goal = at( 3500, 1000 );
	const length = await measureByStrides( planner(), pose( from ), from, pose( goal ), goal );
	assert.ok( length !== null && Math.abs( length - 2500 ) < 20, String( length ) );
});

test("A stride turns aside when straight on has no route; none at all is no walk", async () => {
	const from = at( 6000, 1000 ), goal = at( 3500, 1000 );
	const wall = ( p: WorldPoint ) => Math.abs( p.y - 1000 ) < 1;
	const stride = await strideToward( planner( wall ), pose( from ), from, goal );
	assert.ok( stride && Math.abs( stride.end.y - 1000 ) > 100 );
	assert.equal( await measureByStrides( planner( () => true ), pose( from ), from, pose( goal ), goal ), null );
});

test("A far goal is reached by a gate that still lands far from it", async () => {
	// Jangan's gate to Donwhang lands 2,030 units from a level-35 field.
	const point = ( id: number, x: number ): [number, TeleportPoint] => [
		id,
		{ id, codename: `G${id}`, ref: id, zoneSymbol: `G${id}`, arrival: at( x, 1000 ), world: 1 }
	];
	const data: TeleportData = {
		points: new Map( [ point( 1, 6400 ), point( 2, 3500 ) ] ),
		links: [ { source: 1, target: 2, fee: 5000, noTransport: false } ]
	};
	const walks = {
		length: async ( a: WorldPoint, b: WorldPoint ): Promise<Walk> =>
			distance( a, b ) > 2600 ? null : distance( a, b )
	};
	const found = await new Journeys( walks, () => data ).plan( at( 6400, 1000 ), at( 1500, 1000 ), {
		level: 35,
		gold: 100000
	} );
	assert.equal( found?.via?.link.target, 2 );
});

test("A goal only two teleports lead to is reached by the first of them", async () => {
	// The walker's side of the map and the goal's meet by a ferry and a gate.
	const point = ( id: number, x: number, y: number ): [number, TeleportPoint] => [
		id,
		{ id, codename: `G${id}`, ref: id, zoneSymbol: `G${id}`, arrival: at( x, y ), world: 1 }
	];
	const data: TeleportData = {
		points: new Map( [ point( 1, 2600, 0 ), point( 2, 1000, 0 ), point( 3, 1100, 100 ), point( 4, 3500, 2000 ) ] ),
		links: [
			{ source: 1, target: 2, fee: 500, noTransport: false },
			{ source: 3, target: 4, fee: 5000, noTransport: false }
		]
	};
	const side = ( p: WorldPoint ) => p.y >= 1900 || p.x === 2400 ? "goal" : p.x >= 2500 ? "walker" : "middle";
	const walks = {
		length: async ( a: WorldPoint, b: WorldPoint ): Promise<Walk> =>
			side( a ) === side( b ) ? distance( a, b ) : null
	};
	const journeys = new Journeys( walks, () => data );
	const found = await journeys.plan( at( 2581, 622 ), at( 2400, 738 ), { level: 42, gold: 100000 } );
	assert.equal( found?.via?.link.target, 2, "the ferry first" );
	// From its far end the gate alone is enough, though it lands farther off than the walker stands.
	const next = await journeys.plan( at( 1000, 0 ), at( 2400, 738 ), { level: 42, gold: 100000 } );
	assert.equal( next?.via?.link.target, 4 );
	assert.equal(
		await journeys.plan( at( 2581, 622 ), at( 2400, 738 ), { level: 42, gold: 5200 } ),
		null,
		"no gold for the gate"
	);
});

test("A goal no route goes straight to is walked round by a landmark, before any far teleport", async () => {
	const point = ( id: number, x: number, y: number ): [number, TeleportPoint] => [
		id,
		{ id, codename: `G${id}`, ref: id, zoneSymbol: `G${id}`, arrival: at( x, y ), world: 1 }
	];
	const data: TeleportData = {
		points: new Map( [ point( 1, 1600, 0 ), point( 2, 1000, 0 ) ] ),
		links: [ { source: 1, target: 2, fee: 500, noTransport: false } ]
	};
	const start = at( 2581, 622 ), goal = at( 2410, 738 );
	const walks = {
		length: async ( a: WorldPoint, b: WorldPoint ): Promise<Walk> =>
			distance( a, start ) < 1 && distance( b, goal ) < 1 ? null : distance( a, b )
	};
	const found = await new Journeys( walks, () => data ).plan( start, goal, { level: 42, gold: 100000 } );
	assert.equal( found?.round?.id, 1 );
	assert.equal( found?.via, undefined );
});
