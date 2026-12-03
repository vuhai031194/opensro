/*
===========================================================================

reverse.test.ts - back to the farm by reverse return

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { HeadlessClient } from "../src/client";
import {
	lastRecall,
	noteRecall,
	noteTrap,
	pointsMoved,
	recallMoved,
	restorePoints,
	REVERSE_SCROLL,
	reverseToSpot,
	savedPoints
} from "../src/reverse";

// A character in town whose command lands it at the farm.
function scripted( scrolls: number ) {
	const commands: Record<string, unknown>[] = [];
	const notes: string[] = [];
	let at = { x: 6400, y: 1100, dungeon: false }, revision = 1;
	const vitals = { hp: 1000, maxHp: 1000 };
	const client = {
		gameplay: {
			countJobs: [],
			inventory: scrolls ? [ { slot: 13, quantity: scrolls, codename: REVERSE_SCROLL } ] : []
		},
		isDead: () => false,
		localVitals: () => vitals,
		localPosition: () => ({ point: at, height: 0 }),
		travelState: () => ({ revision, settled: true }),
		lastEventSeq: () => 0,
		eventsSince: () => [],
		note: ( _kind: string, words: string ) => notes.push( words ),
		command( command: Record<string, unknown> ) {
			commands.push( command );
			at = { x: 4930, y: 955, dungeon: false };
			revision++;
		},
		sleepUntil: async ( predicate: () => boolean ) => predicate()
	};
	return { client: client as unknown as HeadlessClient, commands, notes, vitals };
}

const FARM = { x: 4926, y: 957 };

test("A return read at the farm lets a bag scroll bring the character back", async () => {
	const { client, commands } = scripted( 3 );
	noteRecall( client, { x: 4900, y: 950, dungeon: false } );
	assert.equal( await reverseToSpot( client, FARM, 0 ), true );
	assert.deepEqual( commands, [ { kind: "item-use", slot: 13, reverseChoice: 2 } ] );
	// Used once: the next errand reads a new recall first.
	assert.equal( await reverseToSpot( client, FARM, 0 ), false );
});

test("No reverse return without a scroll, an old recall or a recall elsewhere", async () => {
	const none = scripted( 0 );
	noteRecall( none.client, { x: 4900, y: 950, dungeon: false } );
	assert.equal( await reverseToSpot( none.client, FARM, 0 ), false );
	const old = scripted( 1 );
	noteRecall( old.client, { x: 4900, y: 950, dungeon: false } );
	assert.equal( await reverseToSpot( old.client, FARM, Date.now() + 1000 ), false );
	const far = scripted( 1 );
	noteRecall( far.client, { x: 3000, y: 100, dungeon: false } );
	assert.equal( await reverseToSpot( far.client, FARM, 0 ), false );
	assert.deepEqual( [ ...old.commands, ...far.commands ], [] );
});

test("A recall well on the way is taken though not at the farm itself", async () => {
	const near = scripted( 1 );
	noteRecall( near.client, { x: FARM.x, y: FARM.y + 264 } as never );
	await reverseToSpot( near.client, FARM, 0 );
	assert.equal( near.commands.length, 1 );
});

test("a new recall point is written once", () => {
	const c = {} as HeadlessClient;
	assert.equal( recallMoved( c ), false );
	noteRecall( c, { x: 10, y: 10, dungeon: false } );
	assert.equal( recallMoved( c ), true );
	assert.equal( recallMoved( c ), false );
	noteRecall( c, { x: 90, y: 10, dungeon: false } );
	assert.equal( recallMoved( c ), true );
});

test("No reverse return to a spot fled lately, nor at low HP: the walk goes instead", async () => {
	// sro-94, 2026-12-01: a return scroll took an archer away from a giant; the reverse return put it back beside the
	// giant five seconds later, at 13% HP.
	const fled = scripted( 3 );
	noteRecall( fled.client, { x: 4900, y: 950, dungeon: false } );
	const giant = { x: 4890, y: 1000, at: Date.now() - 60000 };
	assert.equal( await reverseToSpot( fled.client, FARM, 0, [ giant ] ), false );
	assert.deepEqual( fled.commands, [] );
	assert.ok( fled.notes.some( n => /fled or died at 1 min ago; walking back instead/.test( n ) ) );
	// Ten minutes on, the way is open again.
	assert.equal( await reverseToSpot( fled.client, FARM, 0, [ { ...giant, at: Date.now() - 11 * 60000 } ] ), true );
	const hurt = scripted( 3 );
	noteRecall( hurt.client, { x: 4900, y: 950, dungeon: false } );
	hurt.vitals.hp = 130;
	assert.equal( await reverseToSpot( hurt.client, FARM, 0 ), false );
	assert.deepEqual( hurt.commands, [] );
	hurt.vitals.hp = 700;
	assert.equal( await reverseToSpot( hurt.client, FARM, 0 ), true, "HP back: on by scroll" );
});

test("With the recall point elsewhere, the reverse return goes by where the character last died", async () => {
	// sro-94, 2026-12-01: a return scroll out of a stuck pocket left the recall point 1,600 units off, the last death
	// 145 units from the field; the walk took 30 minutes.
	const late = scripted( 3 );
	noteRecall( late.client, { x: 3000, y: 100, dungeon: false } );
	late.client.deathPoint = { point: { x: 4930, y: 1100, dungeon: false }, at: Date.now() - 11 * 60000 };
	assert.equal( await reverseToSpot( late.client, FARM, 0 ), true );
	assert.deepEqual( late.commands, [ { kind: "item-use", slot: 13, reverseChoice: 3 } ] );
	assert.ok( late.notes.some( n => /by where the character last died/.test( n ) ) );
	// Died there two minutes ago: what killed it may still be there.
	const fresh = scripted( 3 );
	fresh.client.deathPoint = { point: { x: 4930, y: 1100, dungeon: false }, at: Date.now() - 2 * 60000 };
	assert.equal( await reverseToSpot( fresh.client, FARM, 0 ), false );
	assert.deepEqual( fresh.commands, [] );
	assert.ok( fresh.notes.some( n => /fled or died at 2 min ago/.test( n ) ) );
});

test("No reverse return into a spot a walk was walled in at, for an hour", async () => {
	// sro-62, 2026-12-01: the scroll out of a walled-in spot left the recall point there; a walk started in town
	// meanwhile read the reverse return straight back in, two seconds later.
	const trapped = scripted( 3 );
	noteTrap( trapped.client, { x: 4910, y: 960, dungeon: false } );
	noteRecall( trapped.client, { x: 4900, y: 950, dungeon: false } );
	assert.equal( await reverseToSpot( trapped.client, FARM, 0 ), false );
	assert.deepEqual( trapped.commands, [] );
	assert.ok( trapped.notes.some( n => /walled a walk in 1 min ago; walking back instead/.test( n ) ) );
	const later = scripted( 3 );
	noteTrap( later.client, { x: 4910, y: 960, dungeon: false }, Date.now() - 61 * 60000 );
	noteRecall( later.client, { x: 4900, y: 950, dungeon: false } );
	assert.equal( await reverseToSpot( later.client, FARM, 0 ), true, "an hour on, it is read toward again" );
});

test("The scroll's two points are written once each and read back at the next session", () => {
	const c = {} as HeadlessClient;
	assert.equal( pointsMoved( c ), false );
	noteRecall( c, { x: 10, y: 10, dungeon: false } );
	c.deathPoint = { point: { x: 40.4, y: 50.6, dungeon: false }, at: 1234 };
	assert.equal( pointsMoved( c ), true );
	assert.equal( pointsMoved( c ), false );
	const saved = savedPoints( c );
	assert.deepEqual( saved, { recall: { x: 10, y: 10 }, death: { x: 40, y: 51, at: 1234 } } );
	const next = {} as HeadlessClient;
	restorePoints( next, saved );
	assert.deepEqual( next.deathPoint, { point: { x: 40, y: 51, dungeon: false }, at: 1234 } );
	assert.equal( pointsMoved( next ), true, "the recall point is written again" );
});

test("A reverse return that lands far from the noted point learns the server's point", async () => {
	// sro-94, 2026-12-01: a return scroll read by hand left an old point noted; three reverse returns went 29 minutes off.
	const { client } = scripted( 3 );
	noteRecall( client, { x: 4900, y: 950, dungeon: false } );
	(client as unknown as Record<string, unknown>).command = () => {
		Object.assign( client, { localPosition: () => ({ point: { x: -652, y: -501, dungeon: false }, height: 0 }) } );
	};
	assert.equal( await reverseToSpot( client, FARM, 0 ), false );
	assert.deepEqual( lastRecall( client ), { x: -652, y: -501, dungeon: false } );
});
