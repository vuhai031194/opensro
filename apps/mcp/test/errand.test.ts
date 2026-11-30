/*
===========================================================================

errand.test.ts - an errand never leaves its hunt idle without a word

===========================================================================
*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import type { HeadlessClient } from "../src/client";
import { ChatGuard } from "../src/policy";
import { Runtime } from "../src/runtime";
import type { HuntState } from "../src/runtime-shared";
import { PLAN } from "./reflex-fixture";

/*
================
fixture

A hunting runtime whose walk back arrives at once and whose hunt starts are
only recorded.
================
*/
function fixture( inventory: readonly unknown[] = [] ) {
	const notes: string[] = [];
	const client = {
		gameplay: { inventory },
		lastEventSeq: () => 0,
		eventsSince: () => [],
		inWorld: () => true,
		isDead: () => false,
		localPosition: () => ({ point: PLAN.center }),
		command: () => 1,
		sleepUntil: async () => true,
		note: ( _kind: string, words: string ) => notes.push( words )
	};
	const rt = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: null,
		character: "Tester"
	} );
	const started: unknown[] = [];
	const spy = rt as unknown as Record<string, unknown>;
	spy.startHunt = ( plan: unknown ) => {
		started.push( plan );
		rt.hunt = { plan, returnTo: null } as unknown as HuntState;
	};
	spy.walkToArea = async () => ({ reached: true, attacked: false, at: PLAN.center });
	rt.hunt = { plan: PLAN, returnTo: null } as unknown as HuntState;
	return { rt, notes, started };
}

test("a short errand hands back to its hunt", async () => {
	const { rt, started } = fixture();
	rt.runTask( "raise the Fire Shield", async () => "done" );
	for ( let i = 0; i < 5; i++ ) await settle();
	assert.deepEqual( started, [ PLAN ] );
	assert.equal( rt.task, null );
});

test("a task record replaced meanwhile does not lose the way back", async () => {
	const { rt, started } = fixture();
	rt.runTask( "raise the Fire Shield", async () => {
		rt.task = null;
		return "done";
	} );
	for ( let i = 0; i < 5; i++ ) await settle();
	assert.deepEqual( started, [ PLAN ] );
});

test("an errand cut off by a change of hands hunts again once back", async () => {
	const { rt, started } = fixture();
	rt.runTask( "raise the Fire Shield", async () => {
		throw new Error( "Not in the world. Call sro_connect first." );
	} );
	for ( let i = 0; i < 5; i++ ) await settle();
	assert.deepEqual( started, [ PLAN ] );
});

test("a cancelled errand stays where it stopped", async () => {
	const { rt, started } = fixture();
	rt.runTask( "restock", async () => {
		rt.cancelTask( "asked to stop" );
		return "cancelled";
	} );
	for ( let i = 0; i < 5; i++ ) await settle();
	assert.deepEqual( started, [] );
});

test("a failed optional errand never leaves the hunt waiting", async () => {
	const potions = [ { slot: 20, codename: "ITEM_ETC_HP_POTION_01", quantity: 50 } ];
	const { rt, notes, started } = fixture( potions );
	rt.runTask( "wear stored gear", async () => {
		throw new Error( "Walking to the Storage-keeper stopped" );
	} );
	for ( let i = 0; i < 12; i++ ) await settle();
	assert.deepEqual( started, [ PLAN ] );
	assert.ok( notes.some( n => /can wait: hunting on/.test( n ) ), notes.join( " | " ) );
});

test("a failed errand the hunt needs still waits for a decision", async () => {
	const { rt, started } = fixture();
	rt.runTask( "restock", async () => {
		throw new Error( "the Herbalist was not reached" );
	} );
	for ( let i = 0; i < 12; i++ ) await settle();
	assert.deepEqual( started, [] );
});
