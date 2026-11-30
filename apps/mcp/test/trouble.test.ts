/*
===========================================================================

trouble.test.ts - places one character found deadly or impassable warn
the others on the shard (store.ts troubleSpots, runtime-escape.ts)

===========================================================================
*/
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HeadlessClient } from "../src/client";
import { ChatGuard } from "../src/policy";
import { Runtime } from "../src/runtime";
import { deadlySpecies, noteTrouble, seatHunt } from "../src/runtime-escape";
import { Store } from "../src/store";

function character( store: Store, name: string ): Runtime {
	const client = { gameplay: null, lastEventSeq: () => 0 } as unknown as HeadlessClient;
	return new Runtime( { client, nav: null, chat: new ChatGuard(), store, character: name } );
}

test("One character's death on the way and stuck walk warn another; old spots lapse", () => {
	// Playtest, 2026-11-30: two archers died on one walk six minutes apart.
	const dir = mkdtempSync( join( tmpdir(), "sro-trouble-" ) );
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const store = new Store( dir );
		const first = character( store, "AI_N21B" ), second = character( store, "AI_N21A" );
		noteTrouble( first, { x: 1600, y: 0 }, "death" );
		noteTrouble( first, { x: 874, y: 123 }, "stuck" );
		const caution = second.areaCaution();
		assert.deepEqual( caution.fled.map( f => [ f.x, f.y ] ), [ [ 1600, 0 ] ], "a death is a danger" );
		assert.ok( caution.avoid.some( p => p.x === 874 && p.y === 123 ), "a stuck walk's area is avoided" );
		// The one who found them keeps them as its own, not twice.
		assert.equal( first.areaCaution().fled.length, 1 );
		// A ranked species that killed is left alone by everyone (a giant spider, playtest 2026-11-30).
		noteTrouble( first, { x: 2000, y: 500 }, "deadly", 1977 );
		assert.ok( deadlySpecies( first ).has( 1977 ) );
		// The others read the shared file once a minute.
		mock.timers.tick( 61000 );
		assert.ok( deadlySpecies( second ).has( 1977 ) );
		mock.timers.tick( 7 * 60 * 60000 );
		const later = character( store, "AI_N12A" ).areaCaution();
		assert.equal( later.fled.length, 0, "six hours on, the spot no longer counts" );
	} finally {
		mock.timers.reset();
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("Where one character hunts is crowd for the others, not for itself; an old seat lapses", () => {
	// Playtest, 2026-11-30: three AIs on one field thinned it to under five kills a minute.
	const dir = mkdtempSync( join( tmpdir(), "sro-seat-" ) );
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const store = new Store( dir );
		const first = character( store, "AI_Blade" ), second = character( store, "AI_SwdNuke" );
		seatHunt( first, { x: 4100, y: 2000 }, 80, true );
		assert.deepEqual( second.areaCaution().crowd.map( s => [ s.x, s.y, s.radius ] ), [ [ 4100, 2000, 80 ] ] );
		assert.equal( first.areaCaution().crowd.length, 0 );
		mock.timers.tick( 21 * 60000 );
		assert.equal( second.areaCaution().crowd.length, 0, "a seat not refreshed for 20 minutes is gone" );
	} finally {
		mock.timers.reset();
		rmSync( dir, { recursive: true, force: true } );
	}
});
