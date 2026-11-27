/*
===========================================================================

digest.test.ts - sro_wait lists the news and counts the routine (digest.ts)

A hunt's kills, pickups, potions and gains come back as one count line;
everything else, a rare drop's note, and any routine kind the wait was
told to stop on are listed. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { digestEvents } from "../src/digest";

let seq = 0;
const at = Date.UTC( 2026, 10, 27, 12, 56, 0 );
const ev = ( kind: string, text: string ) => ({ seq: ++seq, at, kind, text });

const HUNT = [
	ev( "loot", "Gold +145 (pet, now 286271)" ),
	ev( "gain", "[145] gold gained." ),
	ev( "kill", "Young Tiger was killed" ),
	ev( "gain", "[275] Experience Points gained." ),
	ev( "gain", "[65]skill experience point gained." ),
	ev( "kill", "Young Tiger was killed" ),
	ev( "kill", "Tiger was killed" ),
	ev( "loot", "Pet picked up HP Recovery Potion (small) x2" ),
	ev( "loot", "Obtained Arrow x250 (slot 20)" ),
	ev( "potion", "Drank HP Recovery Potion (small) at 60% HP (1694 HP potions left)" ),
	ev( "refused", "Game refused an action: Cast rejected: 16 (something blocks the line of attack)" ),
	ev( "loot", "A rare Bronze Bow lies on the ground; the pet does not pick gear: sro_pickup gid=9 takes it" )
];

test("Routine events are counted in one line; the news is listed", () => {
	const lines = digestEvents( HUNT, { until: [], all: false, limit: 40 } );
	assert.equal( lines.length, 3 );
	assert.match( lines[0], /\[refused\] Game refused an action: Cast rejected: 16/ );
	assert.match( lines[1], /\[loot\] A rare Bronze Bow lies on the ground/ );
	assert.equal(
		lines[2],
		"Also: 3 kills (Young Tiger ×2, Tiger), 3 pickups (145 gold, Arrow ×250, HP Recovery Potion (small) ×2), 1 HP potion drunk, 3 EXP/gold gain lines (all=true lists them)."
	);
});

test("A kind the wait stops on is listed, and all=true lists everything", () => {
	const kills = digestEvents( HUNT, { until: [ "kill", "death" ], all: false, limit: 40 } );
	assert.equal( kills.filter( l => /\[kill\]/.test( l ) ).length, 3 );
	assert.doesNotMatch( kills.at( -1 ) ?? "", /kills/ );
	assert.equal( digestEvents( HUNT, { until: [], all: true, limit: 40 } ).length, HUNT.length );
	assert.deepEqual( digestEvents( [], { until: [], all: false, limit: 40 } ), [] );
});

test("Past the limit the oldest listed events are left out, and said so", () => {
	const many = Array.from( { length: 5 }, ( _, i ) => ev( "hunt", `note ${i}` ) );
	const lines = digestEvents( many, { until: [], all: false, limit: 2 } );
	assert.equal( lines[0], "(3 older events omitted)" );
	assert.match( lines[2], /note 4$/ );
});
