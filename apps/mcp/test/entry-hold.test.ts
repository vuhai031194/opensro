/*
===========================================================================

entry-hold.test.ts - commands given while the same world is entered again
(pace.ts). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { HeadlessClient } from "../src/client";
import { type Ctx, guard, ok, requireWorld } from "../src/context";
import { EntryHold } from "../src/pace";

test("A world entered again holds the commands and sends them in order", () => {
	const hold = new EntryHold(), sent: number[] = [];
	assert.equal( hold.holds( 1000 ), false );
	hold.phase( "world", "entering-world", 1000 );
	assert.equal( hold.holds( 1500 ), true );
	hold.add( () => sent.push( 1 ) );
	hold.add( () => sent.push( 2 ) );
	hold.phase( "entering-world", "world", 2000 );
	hold.release( 2000 );
	assert.deepEqual( sent, [ 1, 2 ] );
	hold.release( 2100 );
	assert.deepEqual( sent, [ 1, 2 ], "once" );
	assert.equal( hold.holds( 2100 ), false );
});

test("A lost connection holds nothing, and what waited too long is dropped", () => {
	const hold = new EntryHold(), sent: number[] = [];
	hold.phase( "world", "entering-world", 1000 );
	hold.add( () => sent.push( 1 ) );
	hold.phase( "entering-world", "reconnecting", 1500 );
	hold.phase( "reconnecting", "entering-world", 1600 );
	assert.equal( hold.holds( 1700 ), false, "a first entry after a loss is no short absence" );
	hold.release( 2000 );
	hold.phase( "world", "entering-world", 3000 );
	hold.add( () => sent.push( 2 ) );
	hold.release( 14000 );
	assert.deepEqual( sent, [] );
});

test("A tool called while the world is entered again waits for it and answers", async () => {
	// Play, 2026-12-03: told to call again, the model missed it and the character stood four minutes with no hunt.
	let inWorld = false, holds = true, ran = 0;
	const client = {
		entryHold: { holds: () => holds },
		inWorld: () => inWorld,
		localGid: () => 1,
		travelState: () => ({ revision: 1, settled: true }),
		eventsSince: () => [],
		sleepUntil: async ( predicate: () => boolean ) => {
			inWorld = true;
			return predicate();
		}
	} as unknown as HeadlessClient;
	const ctx = { session: { client, runtime: {} } } as unknown as Ctx;
	const tool = guard( async () => {
		requireWorld( ctx );
		ran++;
		return ok( "hunting" );
	} );
	const text = async () => JSON.stringify( await tool( {} ) );
	assert.match( await text(), /hunting/ );
	assert.equal( ran, 1 );
	// A lost connection is not waited for.
	inWorld = holds = false;
	assert.match( await text(), /Call sro_connect to enter again/ );
	assert.equal( ran, 1 );
});
