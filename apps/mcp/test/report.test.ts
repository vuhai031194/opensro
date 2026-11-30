/*
===========================================================================

report.test.ts - reports and telemetry for the game's owner: the parts stay
within the Agent's bounds, the zip is well formed, the tool log counts
failures, and telemetry is on until the player turns it off.
No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32 } from "node:zlib";
import { composeReport, DIAGNOSTIC_MEMBERS, MAX_DESCRIPTION, reportProblem, ToolLog, zipStore } from "../src/report";
import { Telemetry, telemetryPayload } from "../src/telemetry";
import { idleReason, type SessionRecord } from "../src/metrics";
import { tally, talliesOf } from "../src/tally";
import type { HeadlessClient } from "../src/client";
import type { Runtime } from "../src/runtime";

/*
================
readZip

The members of a stored zip, read back through its central directory the
way archive/zip does.
================
*/
function readZip( zip: Buffer ): Map<string, Buffer> {
	const end = zip.length - 22;
	assert.equal( zip.readUInt32LE( end ), 0x06054b50 );
	const count = zip.readUInt16LE( end + 10 ), dirOffset = zip.readUInt32LE( end + 16 );
	const out = new Map<string, Buffer>();
	let at = dirOffset;
	for ( let i = 0; i < count; i++ ) {
		assert.equal( zip.readUInt32LE( at ), 0x02014b50 );
		const crc = zip.readUInt32LE( at + 16 ),
			size = zip.readUInt32LE( at + 24 ),
			nameLength = zip.readUInt16LE( at + 28 );
		const local = zip.readUInt32LE( at + 42 ),
			name = zip.subarray( at + 46, at + 46 + nameLength ).toString( "utf8" );
		assert.equal( zip.readUInt32LE( local ), 0x04034b50 );
		const start = local + 30 + zip.readUInt16LE( local + 26 );
		const data = zip.subarray( start, start + size );
		assert.equal( crc32( data ), crc, `crc of ${name}` );
		out.set( name, data );
		at += 46 + nameLength;
	}
	return out;
}

const RECORD: SessionRecord = {
	character: "KitTest01",
	startedAt: "2026-11-27T04:00:00.000Z",
	updatedAt: "2026-11-27T04:30:00.000Z",
	minutes: 30,
	startLevel: 1,
	level: 4,
	expGained: 900,
	expPerHour: 1800,
	goldStart: 0,
	gold: 500,
	goldPerHour: 1000,
	kills: 60,
	deaths: 1,
	levelUps: 3,
	idleMinutes: 2,
	playerTookControl: 0,
	toolCalls: 40,
	stuck: 2
};

test("The tool log keeps the recent calls and counts failures per tool", () => {
	const log = new ToolLog();
	log.record( "sro_move", { content: [ { type: "text", text: "ok" } ] } );
	log.record( "sro_move", { isError: true, content: [ { type: "text", text: "kept getting stuck\nmore" } ] } );
	log.record( "sro_npc", { isError: true, content: [ { type: "text", text: "no such NPC" } ] } );
	log.record( "sro_move", { isError: true, content: [ { type: "text", text: "kept getting stuck" } ] } );
	assert.deepEqual( log.failureCounts(), { sro_move: 2, sro_npc: 1 } );
	assert.equal( log.recent().length, 4 );
	assert.equal( log.recent()[1]!.error, "kept getting stuck" );
	for ( let i = 0; i < 100; i++ ) log.record( "sro_wait", {} );
	assert.equal( log.recent().length, 60 );
	log.reset();
	assert.deepEqual( log.failureCounts(), {} );
});

test("A report's text must be a sentence the Agent accepts", () => {
	assert.match( reportProblem( "lag" )!, /Too short/ );
	assert.equal( reportProblem( "AI kept getting stuck at the west gate" ), undefined );
	assert.match( reportProblem( "x".repeat( MAX_DESCRIPTION ) )!, /Too long/ );
});

test("A composed report stays within the Agent's bounds", () => {
	const log = new ToolLog();
	for ( let i = 0; i < 70; i++ ) {
		log.record( "sro_move", { isError: true, content: [ { type: "text", text: "y".repeat( 900 ) } ] } );
	}
	const parts = composeReport( {
		kind: "bug",
		text: "Nhân vật cứ kẹt ở cổng tây Trường An",
		observed: "sro_move failed 3 times near (6295, 1138)",
		context: {
			Source: "Silkroad MCP 0.4.0",
			Level: 4,
			Zone: "Trường An",
			Empty: "",
			Missing: undefined,
			Long: "z".repeat( 300 )
		},
		toolLog: log.recent(),
		state: { status: "Lv 4" },
		events: [ { seq: 1, kind: "stuck", text: "stuck" } ],
		environment: { node: "v24" }
	} );
	assert.match( parts.description, /^\[AI bug\] Nhân vật cứ kẹt/ );
	assert.match( parts.description, /AI observed: sro_move failed/ );
	const meta = JSON.parse( parts.meta ) as { context: { name: string; value: string; }[]; errors: string[]; };
	assert.equal( meta.context[0]!.value, "AI bug" );
	assert.ok( !meta.context.some( f => f.name === "Empty" || f.name === "Missing" ) );
	assert.ok( meta.context.every( f => [ ...f.value ].length <= 200 ) );
	assert.ok( meta.context.length <= 16 );
	assert.ok( meta.errors.length > 0 && meta.errors.length <= 50 );
	assert.ok( meta.errors.every( line => [ ...line ].length <= 500 ) );
	assert.ok( Buffer.byteLength( parts.meta ) <= 16 << 10 );
	const members = readZip( parts.diagnostics );
	assert.deepEqual( [ ...members.keys() ], [ ...DIAGNOSTIC_MEMBERS ] );
	for ( const data of members.values() ) JSON.parse( data.toString( "utf8" ) );
});

test("A stored zip round-trips names and bytes", () => {
	const zip = zipStore( [ { name: "a.json", data: Buffer.from( "{}" ) }, {
		name: "b.json",
		data: Buffer.from( "[1,2]" )
	} ] );
	const members = readZip( zip );
	assert.equal( members.get( "a.json" )!.toString(), "{}" );
	assert.equal( members.get( "b.json" )!.toString(), "[1,2]" );
	assert.ok( zip.subarray( 0, 4 ).equals( Buffer.from( "PK\x03\x04", "binary" ) ) );
});

test("Telemetry carries numbers only and is on until the player turns it off", () => {
	const payload = telemetryPayload( RECORD, { sro_move: 2 }, { mcp: "0.4.0", kit: "0.4.0-x", lang: "vi" } );
	assert.equal( payload.character, "KitTest01" );
	assert.deepEqual( payload.toolFailures, { sro_move: 2 } );
	assert.ok( !("account" in payload) && !("password" in payload) );
	// Owner, 2026-11-30: what the session spent, why it idled, which app and model played.
	assert.deepEqual(
		[ payload.silk, payload.mallBuys, payload.gachaDraws, payload.model, payload.idleReasons ],
		[ -1, 0, 0, "", {} ],
		"an older record: unknown silk, nothing spent"
	);
	const spent = telemetryPayload(
		{
			...RECORD,
			silk: 120,
			mallBuys: 2,
			mallSilk: 40,
			speedItems: 3,
			gachaDraws: 11,
			idleReasons: { "no plan": 1.5 }
		},
		{},
		{ mcp: "0.7.2", kit: "k", lang: "vi", client: "claude-code 2.1", model: "claude-opus-5-5" }
	);
	assert.deepEqual(
		[ spent.silk, spent.mallSilk, spent.speedItems, spent.gachaDraws, spent.client, spent.model ],
		[ 120, 40, 3, 11, "claude-code 2.1", "claude-opus-5-5" ]
	);
	assert.deepEqual( spent.idleReasons, { "no plan": 1.5 } );
	const dir = mkdtempSync( path.join( tmpdir(), "sro-telemetry-" ) );
	try {
		const t = new Telemetry( dir, "https://example.test", {}, { mcp: "0.4.0", kit: "k", lang: "en" } );
		assert.equal( t.enabled(), true );
		assert.equal( t.endpoint(), "https://example.test/ai/telemetry" );
		t.setEnabled( false );
		assert.equal( t.enabled(), false );
		t.setEnabled( true );
		assert.equal( t.enabled(), true );
		const locked = new Telemetry( dir, "https://example.test", { SRO_TELEMETRY: "0" }, {
			mcp: "0",
			kit: "k",
			lang: "en"
		} );
		assert.equal( locked.enabled(), false );
		assert.equal( locked.lockedOff(), true );
	} finally {
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("An idle sample says what the runtime was doing; spending is counted per client", () => {
	const c = { isDead: () => false } as unknown as HeadlessClient;
	const rt = { recovery: null, holds: new Set(), task: null, hunt: null };
	const why = ( over: object ) => idleReason( c, { ...rt, ...over } as unknown as Runtime );
	assert.equal( why( {} ), "no plan" );
	assert.equal( why( { task: { name: "bag full: sell and repair" } } ), "task: bag full: sell and repair" );
	assert.equal( why( { hunt: { resting: false } } ), "hunt: nothing to fight" );
	assert.equal( why( { holds: new Set( [ "player" ] ), hunt: { resting: false } } ), "held" );
	tally( c, "mallSilk", 20 );
	tally( c, "gachaDraws" );
	assert.deepEqual( talliesOf( c ), { mallBuys: 0, mallSilk: 20, speedItems: 0, gachaDraws: 1 } );
	assert.equal( talliesOf( {} as HeadlessClient ).mallSilk, 0, "each client its own" );
});
