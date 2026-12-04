/*
===========================================================================

nav-wall.test.ts - a walker on a wall steps off it, then walks on

The wall is the one on the border of two regions north of Hotan: from (94,
1344) every click to the west and south-west stopped at once, and from two
units north the way was open. The route service is scripted.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { fromWorld, toWorld } from "../src/geo";
import type { HeadlessClient } from "../src/client";
import { type NavPose, type NavQuery, walkTo } from "../src/nav";
import { stepOffWall } from "../src/nav-wall";

const WALL = { x: 94, y: 1344 };
const GOAL = { x: 70, y: 1390 };
const DECK = { Kind: 1 };

interface Ask {
	readonly op: string;
	readonly from?: NavPose;
	readonly to?: NavPose;
	readonly owner?: unknown;
}

const pose = ( p: { x: number; y: number; } ): NavPose => {
	const w = fromWorld( p.x, p.y, 154 );
	return { region: w.regionId, x: w.x, y: w.y, z: w.z };
};
const spot = ( p: NavPose ) => toWorld( p.region, p.x, p.z );

/*
================
walled

The route service around the wall: standing on it, a click more than open
degrees off north goes nowhere. Everything else is clear.
================
*/
function walled( open: number ) {
	const asked: Ask[] = [];
	const nav = {
		available: () => true,
		async ask( r: Ask ) {
			asked.push( r );
			if ( r.op === "height" ) return { id: 0, ok: true, height: 154 };
			if ( r.op === "owner" ) return { id: 0, ok: true, owner: DECK };
			if ( r.op === "route" ) return { id: 0, ok: true, status: "ready", points: [ r.to! ] };
			const from = spot( r.from! ), to = spot( r.to! );
			const onWall = Math.hypot( from.x - WALL.x, from.y - WALL.y ) < 0.5;
			const off = Math.abs( Math.atan2( to.x - from.x, to.y - from.y ) ) * 180 / Math.PI;
			const clear = !onWall || off <= open;
			return {
				id: 0,
				ok: true,
				status: clear ? "arrived" : "blocked",
				clear,
				rest: clear ? r.to : r.from,
				owner: DECK
			};
		}
	};
	return { nav: nav as unknown as NavQuery, asked };
}

test("On a wall, the step from which the way is open is found, nearest the way first", async () => {
	const { nav, asked } = walled( 20 );
	const step = await stepOffWall( nav, pose( WALL ), pose( GOAL ), DECK );
	assert.ok( step );
	const at = spot( step );
	assert.ok( Math.abs( Math.hypot( at.x - WALL.x, at.y - WALL.y ) - 2 ) < 0.2, `two units off: ${at.x}, ${at.y}` );
	assert.ok( at.y > WALL.y, "to the open side" );
	assert.ok( asked.every( r => r.owner === DECK ), "walked from the surface kept" );
});

test("No step is taken where the way is open, or stops farther on, or no step opens it", async () => {
	assert.equal( await stepOffWall( walled( 180 ).nav, pose( WALL ), pose( GOAL ) ), undefined );
	assert.equal( await stepOffWall( walled( -1 ).nav, pose( WALL ), pose( GOAL ) ), undefined );
	const far = {
		ask: async ( r: Ask ) => ({ id: 0, ok: true, clear: false, rest: pose( { x: 80, y: 1370 } ), owner: r.owner })
	};
	assert.equal( await stepOffWall( far as unknown as NavQuery, pose( WALL ), pose( GOAL ) ), undefined );
});

test("A walk stopped by the wall goes on after one stall", async () => {
	const { nav } = walled( 20 );
	// It comes to the wall on the way: such a stall, nearer the goal than ever,
	// is not counted against the walk and still has its step.
	let at = { x: 99, y: 1330 }, clicks = 0, intoWall = 0;
	const client = {
		entities: new Map(),
		gameplay: { moving: false },
		simTimeMs: 0,
		isDead: () => false,
		localEntity: () => ({ runSpeed: 50 }),
		localPosition: () => ({
			point: { ...at, dungeon: false },
			regionId: 0,
			height: 154,
			wire: fromWorld( at.x, at.y, 154 )
		}),
		travelState: () => ({ revision: 1, settled: true }),
		note: () => undefined,
		async command(
			command: { kind: string; destination: { regionId: number; x: number; y: number; z: number; }; }
		) {
			if ( command.kind !== "move" ) return;
			clicks++;
			const d = command.destination, to: NavPose = { region: d.regionId, x: d.x, y: d.y, z: d.z };
			const clip = await nav.ask( { op: "clip", from: pose( at ), to } );
			if ( clicks === 1 ) at = { ...WALL };
			else if ( clip.clear ) at = { x: spot( to ).x, y: spot( to ).y };
			else intoWall++;
		}
	};
	const result = await walkTo( client as unknown as HeadlessClient, nav, GOAL, 30000 );
	assert.equal( result.arrived, true );
	// To the wall, off it, and the way in clicks of 22 units at most; without
	// the step it clicked into the wall again.
	assert.ok( intoWall <= 1, `${intoWall} clicks into the wall, ${clicks} in all` );
});
