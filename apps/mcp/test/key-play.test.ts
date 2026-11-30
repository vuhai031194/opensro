/*
===========================================================================

key-play.test.ts - a control key's session waits for the owner and reports

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Ctx } from "../src/context";
import { KeyPlay, statusLine } from "../src/key-play";

/*
================
harness

The parts of the client and the runtime the owner of the sharing touches.
================
*/
function harness() {
	const calls: string[] = [], sent: string[] = [];
	const client = {
		heldByPlayer: false,
		session: { keySession: "control", phase: "world", mirror: { paused: false } } as Record<string, unknown>,
		note: ( _kind: string, text: string ) => calls.push( text ),
		eventsSince: () => [],
		lastEventSeq: () => 0,
		sessionCommand: ( command: { kind: string; text?: string; } ) => sent.push( command.text ?? command.kind )
	};
	const runtime = {
		held: () => client.heldByPlayer,
		hold: ( why: string ) => calls.push( `hold ${why}` ),
		release: ( why: string ) => calls.push( `release ${why}` ),
		huntSummary: () => "hunting"
	};
	const ctx = { session: { client, runtime } } as unknown as Ctx;
	return { calls, sent, client, keyPlay: new KeyPlay( ctx ) };
}

test("The AI waits while the owner holds the controls and plays again after", () => {
	const { keyPlay, client, calls } = harness();
	keyPlay.tick( 10_000 );
	assert.equal( calls.length, 0 );
	client.session.mirror = { paused: true };
	keyPlay.tick( 11_000 );
	keyPlay.tick( 12_000 );
	assert.equal( client.heldByPlayer, true );
	assert.equal( calls.filter( line => line === "hold player" ).length, 1 );
	client.session.mirror = { paused: false };
	keyPlay.tick( 13_000 );
	assert.equal( client.heldByPlayer, false );
	assert.ok( calls.includes( "release player" ) );
});

test("The status line goes out when it changes, spaced, and again for new viewers", () => {
	const { keyPlay, sent } = harness();
	keyPlay.tick( 10_000 );
	keyPlay.tick( 12_000 );
	keyPlay.tick( 20_000 );
	assert.deepEqual( sent, [ "Hunting" ] );
	keyPlay.tick( 26_000 );
	assert.deepEqual( sent, [ "Hunting", "Hunting" ] );
});

test("A tip is shown only while the owner plays, one at a time", () => {
	const { keyPlay, client, sent } = harness();
	assert.match( keyPlay.showTip( "Spend your stat points", false, 1000 ) ?? "", /taken the controls/ );
	client.session.mirror = { paused: true };
	keyPlay.tick( 10_000 );
	assert.equal( keyPlay.showTip( "Spend your stat points", true, 10_500 ), undefined );
	assert.match( keyPlay.showTip( "Another", true, 11_000 ) ?? "", /every 2 minutes/ );
	keyPlay.tick( 20_000 );
	assert.equal( sent.at( -1 ), "AI tip: Spend your stat points" );
});

test("An account session is left alone", () => {
	const { keyPlay, client, sent, calls } = harness();
	client.session.keySession = undefined;
	client.session.mirror = { paused: true };
	keyPlay.tick( 10_000 );
	assert.deepEqual( [ sent, calls ], [ [], [] ] );
});

test("The status line says what the AI does and the latest news", () => {
	const events = [
		{ seq: 1, at: 0, kind: "kill", text: "Mangnyang was killed" },
		{ seq: 2, at: 0, kind: "player-near", text: "Player X appeared nearby" }
	];
	assert.equal( statusLine( "hunting (1 min)", events ), "Hunting (1 min) · Mangnyang was killed" );
	assert.equal( statusLine( "idle", [] ), "Idle" );
	assert.ok( statusLine( "x".repeat( 400 ), [] ).length <= 200 );
});
