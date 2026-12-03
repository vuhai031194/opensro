/*
===========================================================================

mount.test.ts - riding and stepping off (mount.ts). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { HeadlessClient } from "../src/client";
import { dismount, dismountSoon, ride, RIDE_MIN_WALK, RIDING } from "../src/mount";

const MOUNT = 900;

/*
================
rider

A character with one Pegasus scroll in the bag: using it seats the rider,
a step down is refused while the mount runs, as the server refuses it.
================
*/
function rider( seated: boolean ) {
	const sent: string[] = [];
	const state = { on: seated ? MOUNT : 0, moving: false };
	const client = {
		entities: new Map(),
		gameplay: {
			get moving() {
				return state.moving;
			},
			progression: { level: 15 },
			inventory: [ { slot: 20, quantity: 1, codename: "ITEM_COS_C_PEGASUS_SCROLL" } ]
		},
		localEntity: () => ({ mountedOn: state.on || undefined }),
		note: () => undefined,
		lastEventSeq: () => 0,
		eventsSince: () => [],
		async sleepUntil( done: () => boolean, ms: number ) {
			for ( const end = Date.now() + ms; Date.now() < end; ) {
				if ( done() ) return true;
				await new Promise( wake => setTimeout( wake, 5 ) );
			}
			return done();
		},
		command( command: { kind: string; mounted?: boolean; } ) {
			sent.push( command.kind );
			if ( command.kind === "item-use" ) state.on = MOUNT;
			if ( command.kind === "cos-ride" && !state.moving ) state.on = 0;
			return 1;
		}
	};
	return { client: client as unknown as HeadlessClient, state, sent };
}

test("Riding is on, and a short walk stays on foot", async () => {
	assert.equal( RIDING, true );
	const { client, sent } = rider( false );
	assert.equal( await ride( client, RIDE_MIN_WALK - 1, false ), "short walk" );
	assert.equal( await ride( client, RIDE_MIN_WALK, false ), undefined );
	assert.deepEqual( sent, [ "item-use" ] );
});

test("The rider steps down once the mount stands, asked once", async () => {
	const { client, state, sent } = rider( true );
	state.moving = true;
	setTimeout( () => (state.moving = false), 60 );
	assert.equal( await dismount( client ), true );
	assert.deepEqual( sent, [ "cos-ride" ] );
});

test("A tick asks nothing of a running mount", () => {
	const { client, state, sent } = rider( true );
	state.moving = true;
	assert.equal( dismountSoon( client ), true );
	assert.deepEqual( sent, [] );
	state.moving = false;
	assert.equal( dismountSoon( client ), true );
	assert.equal( dismountSoon( client ), false );
	assert.deepEqual( sent, [ "cos-ride" ] );
});
