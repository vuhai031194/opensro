/*
===========================================================================

reverse.test.ts - back to the farm by reverse return

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { HeadlessClient } from "../src/client";
import { noteRecall, REVERSE_SCROLL, reverseToSpot, recallMoved } from "../src/reverse";

// A character in town whose command lands it at the farm.
function scripted( scrolls: number ) {
	const commands: Record<string, unknown>[] = [];
	let at = { x: 6400, y: 1100, dungeon: false }, revision = 1;
	const client = {
		gameplay: {
			countJobs: [],
			inventory: scrolls ? [ { slot: 13, quantity: scrolls, codename: REVERSE_SCROLL } ] : []
		},
		isDead: () => false,
		localPosition: () => ({ point: at, height: 0 }),
		travelState: () => ({ revision, settled: true }),
		lastEventSeq: () => 0,
		eventsSince: () => [],
		note: () => undefined,
		command( command: Record<string, unknown> ) {
			commands.push( command );
			at = { x: 4930, y: 955, dungeon: false };
			revision++;
		},
		sleepUntil: async ( predicate: () => boolean ) => predicate()
	};
	return { client: client as unknown as HeadlessClient, commands };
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
