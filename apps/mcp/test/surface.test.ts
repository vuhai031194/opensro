/*
===========================================================================

surface.test.ts - the character's surface kept as the server keeps it
(surface.ts). No game server and no route service needed: a scripted
one answers.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { HeadlessClient } from "../src/client";
import { fromWorld } from "../src/geo";
import { type NavPose, type NavQuery, SEALED_NOTE, walkTo } from "../src/nav";
import { keepSurface } from "../src/surface";

const DECK = { Kind: 2, Object: { Surface: 23431, Object: 3, Cell: 224 } };
const GROUND = { Kind: 1 };

/*
================
scripted

A character at a world point, and a route service that answers owner
with what is under a point and clip with where a replayed move stops.
================
*/
function scripted() {
	const state = { at: { x: 100, y: 100 }, height: 243, revision: 1, moving: false };
	const asked: { op: string; owner?: unknown; }[] = [];
	const answers = {
		under: GROUND as unknown,
		// Where a replayed move stops, and on what; null: where it was aimed.
		stop: null as { x: number; y: number; } | null,
		on: DECK as unknown
	};
	const client = {
		localPosition: () => {
			const wire = fromWorld( state.at.x, state.at.y, state.height );
			return { point: { ...state.at, dungeon: false }, regionId: wire.regionId, height: state.height, wire };
		},
		travelState: () => ({ revision: state.revision, settled: true }),
		gameplay: {
			get moving() {
				return state.moving;
			}
		}
	} as unknown as HeadlessClient;
	const nav = {
		available: () => true,
		async ask( request: Record<string, unknown> ) {
			asked.push( { op: request.op as string, owner: request.owner } );
			if ( request.op === "owner" ) return { id: asked.length, ok: true, owner: answers.under };
			const to = request.to as NavPose;
			const end = answers.stop ? fromWorld( answers.stop.x, answers.stop.y, 0 ) : undefined;
			const rest = end ? { region: end.regionId, x: end.x, y: 0, z: end.z } : to;
			return { id: asked.length, ok: true, rest, owner: answers.on };
		}
	};
	return { client, nav, state, asked, answers };
}

test("The first look takes the teleport rule's surface; staying put asks nothing", async () => {
	const { client, nav, asked } = scripted();
	assert.deepEqual( await keepSurface( client, nav ), GROUND );
	assert.deepEqual( await keepSurface( client, nav ), GROUND );
	assert.deepEqual( asked, [ { op: "owner", owner: undefined } ] );
});

test("A move is walked again from the kept surface, and keeps where it ends", async () => {
	const { client, nav, state, asked } = scripted();
	await keepSurface( client, nav );
	state.at = { x: 104, y: 100 };
	// Up onto the deck: the replay ends on it, although the height heard
	// (an int16) would put it on the ground.
	assert.deepEqual( await keepSurface( client, nav ), DECK );
	assert.deepEqual( asked.at( -1 ), { op: "clip", owner: GROUND } );
	state.at = { x: 108, y: 100 };
	await keepSurface( client, nav );
	assert.deepEqual( asked.at( -1 ), { op: "clip", owner: DECK }, "the next move leaves from the deck" );
});

test("A replay that stops short asks the spot, the kept surface as the hint", async () => {
	const { client, nav, state, asked, answers } = scripted();
	await keepSurface( client, nav );
	answers.stop = { x: 101, y: 100 };
	answers.under = DECK;
	state.at = { x: 110, y: 100 };
	assert.deepEqual( await keepSurface( client, nav ), DECK );
	assert.deepEqual( asked.slice( -2 ), [ { op: "clip", owner: GROUND }, { op: "owner", owner: GROUND } ] );
});

test("Run on past a stop of the server's, the client's spot changes no surface", async () => {
	const { client, nav, state, asked, answers } = scripted();
	await keepSurface( client, nav );
	// The server stopped the walk at a post; the client still walks on.
	state.moving = true;
	state.at = { x: 110, y: 100 };
	answers.stop = { x: 106, y: 100 };
	answers.under = DECK;
	assert.deepEqual( await keepSurface( client, nav ), GROUND );
	assert.equal( asked.at( -1 )!.op, "clip", "the spot past the stop is not asked" );
	// Its next position puts the client back: walked again from before.
	state.moving = false;
	state.at = { x: 106, y: 100 };
	answers.on = GROUND;
	assert.deepEqual( await keepSurface( client, nav ), GROUND );
	assert.deepEqual( asked.at( -1 ), { op: "clip", owner: GROUND } );
});

test("A travel takes the surface afresh, as the server places a teleport", async () => {
	const { client, nav, state, asked, answers } = scripted();
	answers.under = DECK;
	await keepSurface( client, nav );
	state.revision++;
	state.at = { x: 900, y: 900 };
	answers.under = GROUND;
	assert.deepEqual( await keepSurface( client, nav ), GROUND );
	assert.deepEqual( asked.at( -1 ), { op: "owner", owner: undefined } );
});

test("Asked many times while one look runs, one more look follows, shared", async () => {
	const { client, nav, state, asked } = scripted();
	await keepSurface( client, nav );
	state.at = { x: 104, y: 100 };
	const looks = [ keepSurface( client, nav ), keepSurface( client, nav ), keepSurface( client, nav ) ];
	state.at = { x: 108, y: 100 };
	await Promise.all( looks );
	// The first look, then one replay running and one following it.
	assert.ok( asked.length <= 3, `${asked.length} asks for three looks at two moves` );
});

/*
================
walker

A character standing still that counts the clicks walkTo sends.
================
*/
function walker( at: { x: number; y: number; } ) {
	let clicks = 0;
	const client = {
		entities: new Map(),
		gameplay: { moving: false },
		simTimeMs: 0,
		isDead: () => false,
		localEntity: () => ({ runSpeed: 50 }),
		localPosition: () => ({
			point: { x: at.x, y: at.y, dungeon: false },
			regionId: 0,
			height: 243,
			wire: fromWorld( at.x, at.y, 243 )
		}),
		travelState: () => ({ revision: 1, settled: true }),
		note: () => undefined,
		command: ( command: { kind: string; } ) => command.kind === "move" ? ++clicks : 0
	};
	return { client: client as unknown as HeadlessClient, clicks: () => clicks };
}

test("A walk asks its route from the surface the character is kept on", async () => {
	const { client } = walker( { x: 6300, y: 1140 } );
	const routes: unknown[] = [];
	const nav = {
		available: () => true,
		async ask( request: { op: string; owner?: unknown; } ) {
			if ( request.op === "owner" ) return { id: 0, ok: true, owner: DECK };
			if ( request.op === "height" ) return { id: 0, ok: true, height: 243 };
			if ( request.op === "route" ) routes.push( request.owner );
			return { id: 0, ok: false, status: "blocked" };
		}
	};
	await walkTo( client, nav as unknown as NavQuery, { x: 6250, y: 1140 }, 3000 );
	assert.deepEqual( routes[0], DECK );
});

test("On a closed-off floor the walk ends at once, saying so, with no steps off", async () => {
	const { client, clicks } = walker( { x: 6300, y: 1140 } );
	let looks = 0;
	const nav = {
		available: () => true,
		async ask( request: { op: string; } ) {
			if ( request.op === "owner" ) {
				looks++;
				return { id: 0, ok: true, owner: DECK };
			}
			if ( request.op === "height" ) return { id: 0, ok: true, height: 243 };
			return { id: 0, ok: false, status: "sealed" };
		}
	};
	const result = await walkTo( client, nav as unknown as NavQuery, { x: 6250, y: 1140 }, 30000 );
	assert.deepEqual( [ result.arrived, result.blocked, result.note, clicks() ], [ false, true, SEALED_NOTE, 0 ] );
	assert.equal( looks, 2, "the surface was looked at afresh before the floor was believed" );
});

/*
================
sealedWhileOn

A route service that finds no way off floor, and a straight one from any
other surface; the first look says floor, the next ones after.
================
*/
function sealedWhileOn( floor: unknown, after: unknown ) {
	let looks = 0;
	return {
		available: () => true,
		async ask( request: { op: string; owner?: unknown; to?: unknown; } ) {
			if ( request.op === "owner" ) return { id: 0, ok: true, owner: looks++ ? after : floor };
			if ( request.op === "height" ) return { id: 0, ok: true, height: 243 };
			if ( request.op === "clip" ) return { id: 0, ok: true, rest: request.to, owner: request.owner };
			if ( request.owner === floor ) return { id: 0, ok: false, status: "sealed" };
			return { id: 0, ok: true, status: "ready", points: [ request.to ] };
		}
	} as unknown as NavQuery;
}

test("A closed-off floor kept by mistake is doubted once, and the walk goes on", async () => {
	const at = { x: 6300, y: 1140 };
	const { client, clicks } = walker( at );
	const walked = client as unknown as { command: ( c: { kind: string; destination?: never; } ) => number; };
	const count = walked.command;
	walked.command = command => {
		at.x = 6290;
		return count( command );
	};
	const result = await walkTo( client, sealedWhileOn( DECK, GROUND ), { x: 6290, y: 1140 }, 30000 );
	assert.deepEqual( [ result.arrived, clicks() ], [ true, 1 ] );
});

test("Doubted and still held, the floor is closed off after the first walk that goes nowhere", async () => {
	const { client, clicks } = walker( { x: 6300, y: 1140 } );
	const result = await walkTo( client, sealedWhileOn( DECK, GROUND ), { x: 6290, y: 1140 }, 30000 );
	assert.deepEqual( [ result.blocked, result.note ], [ true, SEALED_NOTE ] );
	assert.ok( clicks() <= 2, `${clicks()} clicks at a floor nothing walks off` );
});
