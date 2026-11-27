/*
===========================================================================

vsroCharacterData.test.mjs - VSRO characterdata rows in the v1.150 layout

LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1). A 104-column VSRO row gains
v1.150's six resistance columns after MaxMP, so the server's v1.150 column
reads land on the right cells. Without them the block-rate read hit the
3000 ms knockdown recovery and every attack was blocked. Synthetic rows
carrying MOB_CH_MANGNYANG's VSRO values; no game data is read.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";

import {
	normalizeVsroCharacterDataBytes,
	normalizeVsroCharacterRow,
	VSRO_CHARACTER_COLUMNS,
	vsroCharacterLayoutEnabled
} from "../../build/shared/vsroCharacterData.mjs";

// The server's v1.150 positions (apps/server/internal/game/world/monster/textdata.go).
const V150 = {
	level: 57,
	maxHP: 59,
	physicalDef: 77,
	magicalDef: 78,
	evasion: 81,
	block: 82,
	hit: 83,
	knockdown: 87,
	koRecoverMs: 88,
	defaultSkill1: 89
};

/*
================
mangnyangRow

MOB_CH_MANGNYANG as the VSRO client ships it: level 57, MaxHP 59, PD 71,
MD 72, ER 75, BR 76, HR 77, knockdown 81, KO recovery 82, skills from 83.
================
*/
function mangnyangRow() {
	const cols = Array( VSRO_CHARACTER_COLUMNS ).fill( "0" );
	cols[0] = "1";
	cols[1] = "1933";
	cols[2] = "MOB_CH_MANGNYANG";
	Object.assign( cols, {
		57: "1",
		59: "54",
		71: "7",
		72: "10",
		75: "27",
		76: "0",
		77: "27",
		81: "3",
		82: "3000",
		83: "160",
		84: "161"
	} );
	return cols;
}

test("a VSRO row reads its own values at the v1.150 positions", () => {
	const row = normalizeVsroCharacterRow( mangnyangRow() );
	assert.equal( row.length, VSRO_CHARACTER_COLUMNS + 6 );
	assert.equal( row[V150.level], "1" );
	assert.equal( row[V150.maxHP], "54" );
	assert.equal( row[V150.physicalDef], "7" );
	assert.equal( row[V150.magicalDef], "10" );
	assert.equal( row[V150.evasion], "27" );
	assert.equal( row[V150.block], "0", "the block cell is the block rate, not the 3000 ms recovery" );
	assert.equal( row[V150.hit], "27" );
	assert.equal( row[V150.knockdown], "3" );
	assert.equal( row[V150.koRecoverMs], "3000" );
	assert.equal( row[V150.defaultSkill1], "160" );
	assert.deepEqual( row.slice( 61, 67 ), Array( 6 ).fill( "0" ), "the inserted resistances are empty" );
});

test("rows of any other width are left alone", () => {
	for ( const cols of [ [ "CharacterData_5000.txt" ], Array( 110 ).fill( "1" ), [] ] ) {
		assert.strictEqual( normalizeVsroCharacterRow( cols ), cols );
	}
});

test("a shard file keeps its UTF-16LE byte-order mark and line endings", () => {
	const text = "﻿// comment\r\n" + mangnyangRow().join( "\t" ) + "\r\n" + mangnyangRow().join( "\t" ) + "\n";
	const out = normalizeVsroCharacterDataBytes( Buffer.from( text, "utf16le" ) );
	assert.deepEqual( [ ...out.subarray( 0, 2 ) ], [ 0xff, 0xfe ] );
	const decoded = out.toString( "utf16le" );
	const lines = decoded.slice( 1 ).split( /(\r?\n)/ );
	assert.equal( lines[0], "// comment" );
	assert.equal( lines[1], "\r\n" );
	assert.equal( lines[2].split( "\t" ).length, VSRO_CHARACTER_COLUMNS + 6 );
	assert.equal( lines[3], "\r\n" );
	assert.equal( lines[4].split( "\t" )[V150.block], "0" );
	assert.equal( lines[5], "\n" );
	assert.equal( lines[6], "" );
});

test("the layout fix runs only on a VSRO base", () => {
	assert.equal( vsroCharacterLayoutEnabled( { SRO_VSRO_BASE: "1" } ), true );
	assert.equal( vsroCharacterLayoutEnabled( {} ), false );
	assert.equal( vsroCharacterLayoutEnabled( { SRO_VSRO_BASE: "0" } ), false );
});
