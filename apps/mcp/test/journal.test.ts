/*
===========================================================================

journal.test.ts - which events the client's journal keeps (client.ts
trimJournal). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { trimJournal } from "../src/client";

test("A death stays in the journal past four hundred routine events; the routine ones turn over", () => {
	// sro-94, 2026-11-30: a death fell out of the journal within ten minutes of a busy hunt.
	const routine = Array.from( { length: 450 }, ( _, i ) => ({ seq: i + 2, at: 0, kind: "kill", text: "killed" }) );
	const kept = trimJournal( [ { seq: 1, at: 0, kind: "death", text: "died" }, ...routine ] );
	assert.equal( kept.length, 401 );
	assert.deepEqual( [ kept[0]!.kind, kept[1]!.seq, kept.at( -1 )!.seq ], [ "death", 52, 451 ] );
});

test("The half minute before a death stays with it; older routine events still turn over", () => {
	// sro-94, 2026-12-01: an archer's death 85 minutes back had kept its line, not what led to it.
	const event = ( seq: number, at: number, kind = "hunt" ) => ({ seq, at, kind, text: kind });
	const before = [ event( 1, 0 ), event( 2, 50000 ), event( 3, 70000 ), event( 4, 79000, "potion" ) ];
	const after = Array.from( { length: 450 }, ( _, i ) => event( i + 6, 90000 + i ) );
	const kept = trimJournal( [ ...before, event( 5, 80000, "death" ), ...after ] );
	assert.deepEqual( kept.slice( 0, 4 ).map( e => e.seq ), [ 2, 3, 4, 5 ], "30 s before the death, not 80 s" );
	assert.equal( kept.length, 404 );
});
