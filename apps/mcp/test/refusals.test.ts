/*
===========================================================================

refusals.test.ts - the server's refusals, the ledger and the bench

What a refusal's text means; how many times in a row one action was
refused; an action benched until a time or until what refused it
changes. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { Bench, parseRefusal, RefusalLedger, refusalMeaning } from "../src/refusals";

test("A refusal's text reads as its family, code and meaning", () => {
	const cast = parseRefusal( "Game refused an action: Cast rejected: 13" );
	assert.deepEqual( cast, { family: "cast", code: 13 } );
	assert.equal( refusalMeaning( cast! ), "the worn equipment does not allow this skill" );
	const shop = parseRefusal( "Purchase refused: Inventory rejected: 2." );
	assert.deepEqual( shop, { family: "inventory", code: 2 } );
	assert.match( refusalMeaning( shop! ), /shop that is no longer open/ );
	assert.equal( parseRefusal( "Skill refused: {}" ), undefined );
	assert.match( refusalMeaning( { family: "cast", code: 0x2a } ), /no known meaning/ );
});

test("The ledger counts one action's refusals in a row: another code or a long gap starts again", () => {
	const ledger = new RefusalLedger();
	assert.equal( ledger.count( "skill:1", "cast:8", 0 ), 1 );
	assert.equal( ledger.count( "skill:1", "cast:8", 1000 ), 2 );
	assert.equal( ledger.count( "skill:2", "cast:8", 1000 ), 1, "per action" );
	assert.equal( ledger.count( "skill:1", "cast:3", 2000 ), 1, "another code" );
	assert.equal( ledger.count( "skill:1", "cast:3", 2000 + 6 * 60000 ), 1, "a long gap" );
	ledger.clear( "skill:2" );
	assert.equal( ledger.count( "skill:2", "cast:8", 3000 ), 1 );
});

test("The bench holds an action until its time, or until what refused it changes", () => {
	const bench = new Bench();
	let gear = "6:100";
	const fingerprints = ( condition: string ) => condition === "gear" ? gear : "";
	bench.put( "skill:1", 60000 );
	bench.put( "skill:2", 600000, { name: "gear", fingerprint: gear } );
	assert.equal( bench.benched( "skill:1", 1000, fingerprints ), true );
	assert.equal( bench.benched( "skill:1", 60000, fingerprints ), false, "its time is up" );
	assert.equal( bench.benched( "skill:2", 1000, fingerprints ), true );
	gear = "6:200";
	assert.equal( bench.benched( "skill:2", 2000, fingerprints ), false, "the gear changed" );
	gear = "6:100";
	assert.equal( bench.benched( "skill:2", 3000, fingerprints ), false, "and it stays off the bench" );
	assert.equal( bench.benched( "skill:3", 0, fingerprints ), false );
});
