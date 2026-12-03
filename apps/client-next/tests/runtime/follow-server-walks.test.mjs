/*
===========================================================================

follow-server-walks.test.mjs - a host with no navigation follows the server's walk

The AI player (apps/mcp) hosts the simulation without the region navigation
a page loads. A walk over ground the client has no coverage for stands
still until the server's next position, up to five seconds later, so every
click of an AI player took five seconds whatever its speed or mount
(measured live, 2026-12-03). With followServerWalks on, the walk moves along
the leg the server answered with and ends when the server ends it. Off, the
page's rule stands: no step without coverage.

===========================================================================
*/
import "../helpers/native-source-loader.mjs";
import { pathToFileURL as sourceFileUrl } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { pose } from "../helpers/navigation-fixture.mjs";

const { createMovement } = await import(
	sourceFileUrl( "src/engine/runtime/simulation/worker/session/world/gameplay/movement/movement.ts" ).href
);

const CLICK_AT = 0;
const ANSWER_AT = 40;
// 220 units at a mount's 150 a second.
const WALK_MS = 1467;

/*
================
answer

The server's receipt of move id: the walk leaves from as the receipt does.
================
*/
function answer( id, from, to, walkMs = WALK_MS ) {
	return new TextEncoder().encode( JSON.stringify( {
		v: 1,
		id,
		gid: 7,
		accepted: true,
		serverTimeMs: 1000,
		world: { spawn: to, moveSegment: { from, startedAtMs: 1000, arrivesAtMs: 1000 + walkMs } }
	} ) );
}

/*
================
clicked

A mover with no navigation that clicked from -> to and got its receipt.
================
*/
function clicked( follow, from, to ) {
	const movement = createMovement( () => {} );
	movement.followServerWalks( follow );
	movement.seed( from );
	movement.request( to, CLICK_AT );
	movement.receive( answer( 1, from, to ), ANSWER_AT, 7 );
	return movement;
}

const from = { ...pose, x: 10, y: 4, z: 100 }, to = { ...pose, x: 230, y: 24, z: 100 };

test("Without navigation the walk follows the server's leg and ends on its time", () => {
	const movement = clicked( true, from, to );
	movement.step( ANSWER_AT + WALK_MS / 2 );
	const half = movement.state();
	assert.ok( Math.abs( half.pose.x - 120 ) < 1, `half way at ${half.pose.x}` );
	assert.ok( Math.abs( half.pose.y - 14 ) < 1, "the height runs between the server's two" );
	assert.equal( half.moving, true );
	movement.step( ANSWER_AT + WALK_MS );
	const end = movement.state();
	assert.deepEqual( [ end.pose.x, end.pose.y, end.pose.z, end.moving ], [ to.x, to.y, to.z, false ] );
	movement.clear();
});

test("The next click leaves from where the walk stands, between steps too", () => {
	const movement = clicked( true, from, to );
	movement.step( 500 );
	const onward = { ...pose, x: 230, y: 24, z: 320 };
	movement.request( onward, ANSWER_AT + WALK_MS / 2 );
	assert.ok( Math.abs( movement.state().pose.x - 120 ) < 1, `re-aimed at ${movement.state().pose.x}` );
	movement.clear();
});

test("The server's position resync on the way does not end the walk", () => {
	const movement = clicked( true, from, to );
	movement.step( 500 );
	// 0x3028, sent to every moving character every few seconds.
	movement.correct( { ...from, x: 80, y: 10 }, 507, true );
	const on = movement.state();
	assert.deepEqual( [ on.pose.x, on.moving ], [ 80, true ], "from the resynced point, still walking" );
	// 150 units left at the mover's 50 a second.
	movement.step( 507 + 1500 );
	assert.ok( Math.abs( movement.state().pose.x - 155 ) < 1, `at ${movement.state().pose.x}` );
	movement.step( 507 + 3100 );
	assert.deepEqual( [ movement.state().pose.x, movement.state().moving ], [ to.x, false ] );
	movement.clear();
});

test("A stop from the server ends the walk where it says", () => {
	const movement = clicked( true, from, to );
	movement.step( 500 );
	movement.correct( { ...from, x: 80, y: 10 }, 507 );
	movement.step( 900 );
	assert.deepEqual( [ movement.state().pose.x, movement.state().moving ], [ 80, false ] );
	movement.clear();
});

test("Off, a walk without navigation stands until the server says where", () => {
	const movement = clicked( false, from, to );
	movement.step( ANSWER_AT + WALK_MS );
	assert.equal( movement.state().pose.x, from.x );
	assert.equal( movement.state().moving, true );
	movement.clear();
});
