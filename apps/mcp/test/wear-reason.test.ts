/*
===========================================================================

wear-reason.test.ts - why the game did not move an item

A notice still holding its blanks is no reason (outfit.ts moveAndWait), and
the battle refusal of an item use has words (refusals.ts). No game server
needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { moveAndWait } from "../src/outfit";
import { refusalMeaning } from "../src/refusals";

/*
================
refusingClient

A client whose move changes nothing and raises these notice lines.
================
*/
function refusingClient( lines: readonly string[], error: string ) {
	const gameplay = {
		inventory: [ { slot: 13, refObjId: 5 }, { slot: 6, refObjId: 4 } ],
		inventoryPending: false,
		notices: [] as unknown[],
		error: null as string | null
	};
	return {
		gameplay,
		command() {
			gameplay.notices.push( ...lines.map( ( text, i ) => ({ key: "", value: 0, text, sequence: i + 1 }) ) );
			gameplay.error = error;
		},
		sleepUntil: async ( done: () => boolean ) => done()
	} as unknown as Parameters<typeof moveAndWait>[0];
}

test("A pickup line still holding its blanks is not the reason a move failed", async () => {
	const reason = await moveAndWait(
		refusingClient( [ "Too heavy for you", "Got [%s] x[%d]" ], "Inventory rejected: 2" ),
		13,
		6
	);
	assert.equal( reason, "Too heavy for you" );
	const bare = await moveAndWait( refusingClient( [ "Got [%s] x[%d]" ], "Inventory rejected: 120" ), 13, 6 );
	assert.equal( bare, "Inventory rejected: 120" );
});

test("The battle refusal has words", () => {
	assert.match( refusalMeaning( { family: "inventory", code: 0x78 } ), /in a fight/ );
});
