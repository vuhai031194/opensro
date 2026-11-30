/*
===========================================================================

cure.test.ts - cure pills are drunk for the effects they treat

The pills are read as the MCP reads them, from itemdata rows with the
shipped pills' types and parameters. The runtime runs against a scripted
bag and scripted effects. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HeadlessClient } from "../src/client";
import { cureItem, loadNames } from "../src/names";
import { ChatGuard } from "../src/policy";
import { Runtime } from "../src/runtime";

const SMALL = "ITEM_ETC_CURE_ALL_01", LARGE = "ITEM_ETC_CURE_ALL_03", SPECIAL = "ITEM_ETC_CURE_RANDOM_01";
const PET = "ITEM_COS_P_CURE_ALL_01";
// The Special Universal Pill's shipped mask: sleep, root, fear and the rest,
// not stun (bit 14).
const SPECIAL_MASK = 25145280;
const FREEZE = 0, BURN = 2, POISON = 4, SLEEP = 6, STUN = 14;

/*
================
itemRow

An itemdata row: service, id, codename, TypeID1..4 from column 9 and
Param1..6 at every second column from 118.
================
*/
function itemRow( id: number, codename: string, types: readonly number[], params: readonly number[] ): string {
	const row = new Array<string>( 132 ).fill( "0" );
	row[0] = "1";
	row[1] = String( id );
	row[2] = codename;
	types.forEach( ( t, i ) => row[9 + i] = String( t ) );
	params.forEach( ( p, i ) => row[118 + i * 2] = String( p ) );
	return row.join( "\t" );
}

const points = ( n: number ) => new Array<number>( 6 ).fill( n );
const textdata = mkdtempSync( path.join( os.tmpdir(), "sro-cure-" ) );
writeFileSync(
	path.join( textdata, "itemdata_5000.txt" ),
	[
		itemRow( 1, SMALL, [ 3, 3, 2, 6 ], points( 36 ) ),
		itemRow( 2, LARGE, [ 3, 3, 2, 6 ], points( 108 ) ),
		itemRow( 3, SPECIAL, [ 3, 3, 2, 1 ], [ SPECIAL_MASK, 3, 100 ] ),
		itemRow( 4, PET, [ 3, 3, 2, 7 ], points( 36 ) )
	].join( "\r\n" )
);
loadNames( textdata, "en" );

/*
================
fixture

A character with the given pills in its bag and the given effects on it.
================
*/
function fixture( pills: readonly string[] ) {
	const used: number[] = [], notes: string[] = [];
	const vitals = { hp: 100, maxHp: 100 };
	const gameplay = {
		inventory: pills.map( ( codename, i ) => ({ slot: 13 + i, codename, quantity: 10, refObjId: i }) ),
		abnormalRecords: [] as {
			bit: number;
			level: number;
			grade: number;
			durationMs: number;
			elapsedMs: number;
			receivedAtMs: number;
		}[]
	};
	const client = {
		gameplay,
		simTimeMs: 1000,
		lastEventSeq: () => 0,
		note: ( _kind: string, words: string ) => notes.push( words ),
		localVitals: () => vitals,
		command: ( c: { kind: string; slot?: number; } ) => (c.kind === "item-use" && used.push( c.slot! ), 1)
	};
	const rt = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: null,
		character: "Tester"
	} );
	const afflict = ( bit: number, leftMs: number, grade = 0 ) =>
		gameplay.abnormalRecords = [ { bit, level: 10, grade, durationMs: leftMs, elapsedMs: 0, receivedAtMs: 1000 } ];
	return { rt, used, notes, afflict, vitals };
}

test("a character's cures are read by type; the pet's is not one", () => {
	assert.equal( cureItem( SMALL )?.kind, "points" );
	assert.equal( cureItem( SPECIAL )?.kind, "grade" );
	assert.equal( cureItem( PET ), undefined );
});

test("the smallest pill that ends what is left is drunk, else the strongest", () => {
	const { rt, used, afflict } = fixture( [ LARGE, SMALL ] );
	// 10 s of burn is 14 points: the small pill (slot 14).
	afflict( BURN, 10000 );
	assert.equal( rt.cureTick( 100000 ), true );
	// 8 s of freeze is 83 points: the large pill (slot 13).
	afflict( FREEZE, 8000 );
	assert.equal( rt.cureTick( 100500 ), false, "the reuse lane is still locked" );
	assert.equal( rt.cureTick( 102000 ), true );
	// More than any pill ends: the strongest.
	afflict( FREEZE, 60000 );
	assert.equal( rt.cureTick( 104000 ), true );
	assert.deepEqual( used, [ 14, 13, 13 ] );
});

test("a state of the other kind takes the special pill, only if its mask covers it", () => {
	const { rt, used, afflict } = fixture( [ SMALL, SPECIAL ] );
	afflict( SLEEP, 20000, 2 );
	assert.equal( rt.cureTick( 100000 ), true );
	assert.deepEqual( used, [ 14 ] );
	assert.equal( rt.cureTick( 110000 ), false, "its lane is locked for 20 s" );
	afflict( STUN, 20000, 2 );
	assert.equal( rt.cureTick( 130000 ), false );
});

test("an effect nearly over is left, and a missing pill is said once", () => {
	const { rt, used, notes, afflict } = fixture( [] );
	afflict( BURN, 1500 );
	assert.equal( rt.cureTick( 1000000 ), false );
	assert.equal( notes.length, 0 );
	afflict( BURN, 20000 );
	rt.cureTick( 1001000 );
	rt.cureTick( 1005000 );
	assert.equal( notes.length, 1 );
	assert.equal( used.length, 0 );
	// Having needed one, leaving town buys pills even with potions enough.
	(rt as unknown as { client: { gameplay: { inventory: unknown[]; }; }; }).client.gameplay.inventory.push(
		{ slot: 20, codename: "ITEM_ETC_HP_POTION_01", quantity: 50 }
	);
	assert.equal( rt.leaveTownStock( () => true )?.item, "cure-pill" );
	assert.equal( rt.leaveTownStock( () => false ), null, "no trip back to town for pills" );
});

test("poison put back at once waits, unless the character is hurt", () => {
	const { rt, used, afflict, vitals } = fixture( [ SMALL ] );
	afflict( POISON, 20000 );
	assert.equal( rt.cureTick( 100000 ), true );
	afflict( POISON, 20000 );
	assert.equal( rt.cureTick( 103000 ), false );
	vitals.hp = 40;
	assert.equal( rt.cureTick( 105000 ), true );
	vitals.hp = 100;
	assert.equal( rt.cureTick( 116000 ), true );
	assert.equal( used.length, 3 );
});

test("a zombie drinks no HP, only the pill and plain MP", () => {
	const { rt, used, afflict, vitals } = fixture( [
		LARGE,
		"ITEM_ETC_HP_POTION_05",
		"ITEM_ETC_ALL_POTION_01",
		"ITEM_ETC_MP_POTION_05"
	] );
	Object.assign( rt.client, { localGid: () => 1 } );
	Object.assign( vitals, { hp: 10, mp: 5, maxMp: 100 } );
	const records = afflict( 5, 20000 );
	rt.potion = { enabled: true, hpBelow: 50, mpBelow: 30 };
	rt.drinkPotions();
	assert.deepEqual( used, [ 16 ], "the MP potion alone" );
	rt.cureTick( 100000 );
	assert.deepEqual( used, [ 16, 13 ] );
	records.length = 0;
	rt.drinkPotions();
	assert.equal( used.at( -1 ), 14, "HP again once it ends" );
});
