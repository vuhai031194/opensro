/*
===========================================================================

entry-hold.test.ts - commands given while the same world is entered again
(pace.ts). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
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
