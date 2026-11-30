/*
===========================================================================

notices.test.ts - the game's notices after the client's list is full

===========================================================================
*/
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import type { GameplayState } from "@/engine/contracts/gameplay";
import { HeadlessClient } from "../src/client";
import { detectGameplayEvents, inviterName, noteDeath, noteInvitation } from "../src/client-events";
import { EXP_GAIN_NOTICE } from "../src/client-shared";
import { noticeMark, noticesSince } from "../src/notices";

// The client keeps this many notices (gameplay.ts notices.slice( -99 )).
const KEPT = 100;

// The kept list after `total` notices, every one an EXP gain of its number.
function gains( total: number ) {
	const rows = Array.from( { length: total }, ( _, i ) => ({
		key: EXP_GAIN_NOTICE,
		value: i + 1,
		sequence: i + 1
	}) );
	return { notices: rows.slice( -KEPT ) };
}

test("EXP gains still count once the client's notice list is full", () => {
	// Play, 2026-11-28: after the hundredth notice the count stopped rising, EXP read 0 a minute and the
	// hunt left a good area.
	const c = Object.create( HeadlessClient.prototype ) as HeadlessClient;
	Object.assign( c, { journal: [], eventSeq: 0, noticeSeen: 0, expGained: 0, noteInvitation, inviterName } );
	const detect = ( before: object, after: object ) =>
		detectGameplayEvents.call( c, before as GameplayState, after as GameplayState );
	detect( {}, gains( KEPT ) );
	const full = c.expGained;
	detect( gains( KEPT ), gains( KEPT + 2 ) );
	assert.equal( c.expGained - full, KEPT + 1 + KEPT + 2 );
	// A new world session numbers from the start again.
	detect( gains( KEPT + 2 ), gains( 1 ) );
	assert.equal( c.expGained - full, KEPT + 1 + KEPT + 2 + 1 );
});

test("A refusal is told from the older notices when the list is full", () => {
	const c = { gameplay: gains( KEPT ) } as unknown as HeadlessClient;
	const mark = noticeMark( c );
	Object.assign( c, { gameplay: gains( KEPT + 1 ) } );
	assert.ok( noticeMark( c ) > mark );
	assert.deepEqual( noticesSince( c, mark ).map( n => n.sequence ), [ KEPT + 1 ] );
});

test("A notice repeated at once is told once; the pet's full-bag refusal is marked every time", () => {
	const c = Object.create( HeadlessClient.prototype ) as HeadlessClient;
	Object.assign( c, { journal: [], eventSeq: 0, noticeSeen: 0, petBagRefusedAt: 0, noteInvitation, inviterName } );
	const told: string[] = [];
	Object.assign( c, { note: ( kind: string, words: string ) => told.push( `${kind}:${words}` ) } );
	const key = "UIIT_MSG_COSPETERR_CANT_PICKITEM1";
	const rows = ( n: number ) => ({
		notices: Array.from( { length: n }, ( _, i ) => ({ key, value: 0, sequence: i + 1 }) )
	});
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const detect = ( before: number, after: number ) =>
			detectGameplayEvents.call(
				c,
				rows( before ) as unknown as GameplayState,
				rows( after ) as unknown as GameplayState
			);
		detect( 0, 1 );
		mock.timers.tick( 5000 );
		c.petBagRefusedAt = 0;
		detect( 1, 2 );
		assert.equal( told.length, 1 );
		assert.equal( c.petBagRefusedAt, 1_005_000 );
		mock.timers.tick( 61000 );
		detect( 2, 3 );
		assert.equal( told.length, 2 );
	} finally {
		mock.timers.reset();
	}
});

test("A partner's party invitation is accepted at once; anyone else's is told", () => {
	// Playtest, 2026-11-30: two AIs asked to party never did, each model looking every minute.
	const c = Object.create( HeadlessClient.prototype ) as HeadlessClient;
	const told: string[] = [], sent: object[] = [];
	Object.assign( c, {
		inviterName,
		partners: new Set( [ "ai_swdstr" ] ),
		entities: new Map( [
			[ 5, { gid: 5, kind: "player", name: "AI_SwdStr" } ],
			[ 6, { gid: 6, kind: "player", name: "Stranger" } ]
		] ),
		note: ( kind: string, words: string ) => told.push( `${kind}:${words}` ),
		command: ( command: object ) => sent.push( command )
	} );
	const invite = ( gid: number ) =>
		noteInvitation.call( c, { social: {} } as unknown as GameplayState, {
			social: { invitation: { type: 2, gid } }
		} as unknown as GameplayState );
	invite( 5 );
	assert.deepEqual( sent, [ { kind: "social-consent", accept: true } ] );
	assert.ok( told.some( t => /^party:Accepted AI_SwdStr's party invitation/.test( t ) ) );
	invite( 6 );
	assert.equal( sent.length, 1, "a stranger's invitation is the model's to answer" );
	assert.ok( told.some( t => /^invite:Stranger sent a party invitation/.test( t ) ) );
});

test("A death no fatal hit told is told from the body, once, and again after a revival", () => {
	// Playtest, 2026-11-30: a death from a burn was never told; the session report counted none.
	const c = Object.create( HeadlessClient.prototype ) as HeadlessClient;
	const told: string[] = [];
	Object.assign( c, {
		journal: [],
		eventSeq: 0,
		noticeSeen: 0,
		dead: new Set(),
		entities: new Map(),
		noteInvitation,
		inviterName,
		noteDeath,
		localGid: () => 7,
		note: ( kind: string, words: string ) => told.push( `${kind}:${words}` )
	} );
	const state = ( hp: number ) => ({ vitals: [ { gid: 7, hp, maxHp: 100 } ] }) as unknown as GameplayState;
	const step = ( before: number, after: number ) => {
		Object.assign( c, { gameplay: state( after ) } );
		detectGameplayEvents.call( c, state( before ), state( after ) );
	};
	step( 20, 0 );
	step( 0, 0 );
	assert.equal( told.filter( t => t === "death:You died." ).length, 1 );
	step( 0, 100 );
	step( 100, 0 );
	assert.equal( told.filter( t => t === "death:You died." ).length, 2 );
});
