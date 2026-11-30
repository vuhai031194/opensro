/*
===========================================================================

shared-board.test.ts - trouble spots and hunt seats of every player's AI
(shared-board.ts, store.ts, runtime-escape.ts trustTrouble)

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HeadlessClient } from "../src/client";
import { readBoard, SharedBoard } from "../src/shared-board";
import { trustTrouble } from "../src/runtime-escape";
import { Store, type TroubleSpot } from "../src/store";

test("The board's ages are read against its own clock; it names no one; rows not of its shape are left out", () => {
	const body = {
		now: 1_000_000,
		spots: [
			{ x: 10, y: 20, layer: 0, kind: "death", by: "a1", mine: true, at: 940_000 },
			{ x: 10, y: 20, layer: 7, kind: "death", by: "a1", mine: false, at: 940_000 },
			{ x: "10", y: 20, layer: 0, kind: "death", by: "a1", mine: false, at: 940_000 },
			{ x: 1, y: 2, layer: 0, kind: "deadly", species: 1977, by: "b2", mine: false, at: 990_000 }
		],
		seats: [
			{ x: 5, y: 6, layer: 0, radius: 80, mine: false, at: 999_000 },
			{ x: 7, y: 8, layer: 0, radius: 80, mine: true, at: 999_000 }
		]
	};
	const board = readBoard( body, 5_000_000, "Zin" );
	assert.deepEqual( board.spots.map( s => [ s.x, s.at, s.species, s.who ] ), [ [ 10, 4_940_000, undefined, "Zin" ], [
		1,
		4_990_000,
		1977,
		"~b2"
	] ], "its own spots under its own name, the others' under their tag" );
	assert.deepEqual( board.seats.map( s => [ s.x, s.at ] ), [ [ 5, 4_999_000 ] ], "its own seat is no crowd" );
	assert.deepEqual( readBoard( { spots: [] }, 0, "Zin" ), { spots: [], seats: [] }, "no clock, nothing" );
});

test("A remote spot is trusted when a second account or this machine agrees; alone it only lowers a score", () => {
	// sro-62 review, 2026-11-30: one account could otherwise shut every field to every AI.
	const spot = ( x: number, by?: string, kind = "death" ): TroubleSpot => ({
		x,
		y: 0,
		at: 1,
		kind,
		who: "W",
		...(by ? { by } : {})
	});
	const { spots, doubtful } = trustTrouble( [
		spot( 0, "a" ),
		spot( 1000, "a" ),
		spot( 1030, "b" ),
		spot( 2000, "a" ),
		spot( 2010 ),
		spot( 3000, "a", "deadly" ),
		spot( 3005, "b", "stuck" )
	] );
	assert.deepEqual( spots.map( s => s.x ).sort( ( p, q ) => p - q ), [ 1000, 1030, 2000, 2010 ] );
	assert.deepEqual( doubtful.map( s => s.x ), [ 0, 3000, 3005 ], "one account, or two of other kinds" );
});

test("The store reads the board beside its own file; a seat of this character is not crowd", () => {
	const dir = mkdtempSync( join( tmpdir(), "sro-board-" ) );
	try {
		const store = new Store( dir );
		const now = Date.now();
		const posted: unknown[] = [];
		store.attachShared( {
			trouble: () => [ { x: 1, y: 2, at: now - 1000, kind: "death", who: "Hero", by: "b2" } ],
			others: () => [
				{ x: 5, y: 6, radius: 80, at: now - 1000, who: "Hero", by: "b2" },
				{ x: 7, y: 8, radius: 80, at: now - 1000, who: "Zin", by: "a1" }
			],
			postSpot: ( spot: unknown, outdoors: boolean ) => posted.push( [ spot, outdoors ] ),
			postSeat: () => {}
		} as unknown as SharedBoard );
		store.addTroubleSpot( { x: 9, y: 9, at: now, kind: "stuck", who: "Zin" }, false );
		assert.deepEqual( store.troubleSpots( now ).map( s => [ s.x, s.by ] ), [ [ 1, "b2" ], [ 9, undefined ] ] );
		assert.equal( (posted[0] as unknown[])[1], false, "a dungeon spot goes to the board as such" );
		assert.deepEqual( store.otherHunts( "Zin", now ).map( s => s.who ), [ "Hero" ] );
	} finally {
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("The board posts in turn, reads a minute apart, and stays off where the server has none", async () => {
	const calls: object[] = [];
	let answer = { ok: true, status: 200, body: { now: Date.now(), spots: [], seats: [] } as unknown, code: "" };
	const client = {
		inWorld: () => true,
		aiShared: async ( entry: object ) => (calls.push( entry ), { operationId: 1, ...answer })
	} as unknown as HeadlessClient;
	const board = new SharedBoard( () => client, {} );
	const settle = () => new Promise( r => setImmediate( r ) );
	board.postSpot( { x: 10.4, y: 20, at: 0, kind: "deadly", who: "Zin", species: 1977 }, true );
	await settle();
	board.postSpot( { x: 1, y: 1, at: 0, kind: "death", who: "Zin" }, false );
	board.tick( Date.now() + 1000 );
	await settle();
	assert.deepEqual(
		calls,
		[ { spot: { x: 10, y: 20, layer: 0, kind: "deadly", species: 1977 } } ],
		"dungeon: kept here"
	);
	board.tick( Date.now() + 61000 );
	await settle();
	assert.deepEqual( calls[1], {}, "a read a minute on" );
	answer = { ok: false, status: 404, body: { ok: false }, code: "AI_SHARED_DISABLED" };
	board.tick( Date.now() + 122000 );
	await settle();
	board.postSeat( { x: 1, y: 1, radius: 80, at: 0 }, true );
	board.tick( Date.now() + 200000 );
	await settle();
	assert.equal( calls.length, 3, "a server without the board is not asked again soon" );
	assert.equal( new SharedBoard( () => client, { SRO_AI_SHARED: "0" } ).enabled(), false );
});
