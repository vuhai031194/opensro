/*
===========================================================================

pill-trip.test.ts - a hunt goes for universal pills before they run out
(runtime-cure.ts pillTrip). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { pillTrip } from "../src/runtime-cure";

test("A hunt that met effects goes for pills between fights, once in a while", () => {
	const tasks: string[] = [];
	const runtime = ( met: number ) =>
		({
			curedAt: { points: met, none: 0 },
			client: { gameplay: { inventory: [] }, localGid: () => 1, simTimeMs: 0, note: () => {} },
			restockAffordable: () => null,
			runTask: ( name: string ) => (tasks.push( name ), true)
		}) as unknown as Parameters<typeof pillTrip>[0];
	assert.equal( pillTrip( runtime( 0 ), false, 1000 ), false, "never met an effect" );
	const hunting = runtime( 5 );
	assert.equal( pillTrip( hunting, true, 1000 ), false, "mid-fight, not a zombie" );
	assert.equal( pillTrip( hunting, false, 2000 ), true );
	assert.equal( pillTrip( hunting, false, 3000 ), false, "just gone" );
	assert.deepEqual( tasks, [ "low on universal pills: restock" ] );
});
