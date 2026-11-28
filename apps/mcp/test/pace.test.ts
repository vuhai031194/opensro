/*
===========================================================================

pace.test.ts - commands within the server's inbound budget

===========================================================================
*/
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { Pacer } from "../src/pace";

test("A burst goes at once, the rest in order at the sustained rate", () => {
	mock.timers.enable( { apis: [ "Date", "setTimeout" ], now: 1_000_000 } );
	try {
		const sent: number[] = [], pacer = new Pacer( 10, 3 );
		for ( let i = 0; i < 6; i++ ) pacer.run( () => sent.push( i ) );
		assert.deepEqual( sent, [ 0, 1, 2 ] );
		mock.timers.tick( 100 );
		assert.deepEqual( sent, [ 0, 1, 2, 3 ] );
		// A later command waits behind the held ones.
		pacer.run( () => sent.push( 6 ) );
		for ( let t = 0; t < 4; t++ ) mock.timers.tick( 100 );
		assert.deepEqual( sent, [ 0, 1, 2, 3, 4, 5, 6 ] );
		for ( let i = 7; i < 12; i++ ) pacer.run( () => sent.push( i ) );
		pacer.clear();
		mock.timers.tick( 2000 );
		assert.deepEqual( sent.slice( 7 ), [ 7 ], "one saved token; a cleared queue sends nothing more" );
	} finally {
		mock.timers.reset();
	}
});
