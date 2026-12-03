/*
===========================================================================

outgrown.test.ts - leaving a too weak area while levelling fast
(outgrown.ts). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { PLAIN_WINDOW, SUN_WINDOW } from "../src/farm";
import { areaOutgrown, fastWindow, LevelPace, outgrownWalk, setShardExpRate } from "../src/outgrown";

const S = 1000;

/*
================
climb

A pace that reached each level of times ([level, seconds]).
================
*/
function climb( times: readonly (readonly [number, number])[] ): LevelPace {
	const pace = new LevelPace();
	for ( const [level, at] of times ) pace.note( level, at * S );
	return pace;
}

test("Eight levels in two minutes are fast, one level in four minutes is not", () => {
	// AI_Cung12 on level 14 tigers, 2026-12-03.
	const fast = climb( [ [ 13, 0 ], [ 14, 3 ], [ 15, 9 ], [ 16, 25 ], [ 18, 63 ], [ 19, 91 ], [ 20, 108 ] ] );
	assert.equal( fast.fast( 110 * S ), true );
	assert.equal( fast.ahead( 110 * S ), 3, "never more than three ahead" );
	const slow = climb( [ [ 40, 0 ], [ 41, 240 ] ] );
	assert.equal( slow.fast( 250 * S ), false );
	assert.equal( slow.ahead( 250 * S ), 0 );
	assert.equal( fast.fast( 700 * S ), false, "the pace of ten minutes ago is gone" );
});

test("A level lost starts the count again", () => {
	const pace = climb( [ [ 20, 0 ], [ 21, 5 ], [ 23, 10 ], [ 22, 20 ] ] );
	assert.equal( pace.gained( 30 * S ), 0 );
});

test("Levelling fast, the next area lies above the character, and two levels under is too weak", () => {
	const window = fastWindow( PLAIN_WINDOW, 3 );
	assert.deepEqual( window, { below: 0, above: 4, sweet: 3, fast: true } );
	assert.equal( areaOutgrown( 21, 14, window ), true );
	assert.equal( areaOutgrown( 16, 14, window ), true );
	assert.equal( areaOutgrown( 15, 14, window ), false );
	assert.equal( areaOutgrown( 16, 14, PLAIN_WINDOW ), false, "at an ordinary pace it stays" );
	assert.equal( fastWindow( PLAIN_WINDOW, 0 ), PLAIN_WINDOW );
	assert.equal( fastWindow( SUN_WINDOW, 2 ).above, SUN_WINDOW.above );
	const capped = { below: 3, above: 0, sweet: 0, capped: true };
	assert.equal( fastWindow( capped, 3 ), capped, "a full-INT ceiling stands" );
});

test("Ridden, the way worth taking is three times as long", () => {
	assert.equal( outgrownWalk( 5 ), 900 );
	assert.equal( outgrownWalk( 5, true ), 2700 );
	assert.equal( outgrownWalk( 1, true ), 1200 );
});

test("At a high shard rate a young character is levelling fast from its first minute", () => {
	const first = climb( [ [ 1, 0 ] ] );
	assert.equal( first.fast( 1 * S ), false );
	setShardExpRate( 100 );
	try {
		assert.equal( first.fast( 1 * S ), true );
		assert.equal( first.ahead( 1 * S ), 2 );
		assert.equal( climb( [ [ 40, 0 ] ] ).fast( 1 * S ), false );
		assert.equal( new LevelPace().fast( 0 ), false, "no level seen yet" );
	} finally {
		setShardExpRate( 1 );
	}
});
