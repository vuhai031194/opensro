/*
===========================================================================

uniques.test.ts - unique spawns and kills, and sro_uniques (client.ts,
tools-uniques.ts)

The server's unique status feed turns a row's flip into a unique-spawn
or unique-killed event with its region; the tool lists the alive ones
nearest first, the recent kills, and a unique in sight another player is
fighting. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { GameplayState } from "@/engine/contracts/gameplay";
import { HeadlessClient } from "../src/client";
import { detectGameplayEvents, inviterName, noteInvitation } from "../src/client-events";
import { uniquesText } from "../src/tools-uniques";

const TIGER = { refObjId: 1954, name: "Tiger Girl", level: 20, regionId: 0x5d5c, killer: "" };
const CERBERUS = { refObjId: 2002, name: "Cerberus", level: 24, regionId: 0x5d60, killer: "" };

function feed( revision: number, rows: object[] ) {
	return { uniqueStatus: { serverNowMs: 10_000_000, revision, rows } };
}

test("A unique's flip in the status feed is a unique-spawn or unique-killed event with its region", () => {
	const c = Object.create( HeadlessClient.prototype ) as HeadlessClient;
	// No constructor runs: the event methods detectGameplayEvents calls too.
	Object.assign( c, { journal: [], eventSeq: 0, noticeSeen: 0, noteInvitation, inviterName } );
	const detect = ( before: object | null, after: object ) =>
		detectGameplayEvents.call( c, before as GameplayState | null, after as GameplayState );
	const first = feed( 1, [ { ...TIGER, alive: false, diedAtMs: 0 }, { ...CERBERUS, alive: true, diedAtMs: 0 } ] );
	detect( null, first );
	assert.equal( c.eventsSince( 0 ).length, 0, "the first feed is no news: Cerberus may have been up for hours" );
	const second = feed( 2, [
		{ ...TIGER, alive: true, diedAtMs: 0 },
		{ ...CERBERUS, alive: false, diedAtMs: 9_000_000, killer: "Raider" }
	] );
	detect( first, second );
	const events = c.eventsSince( 0 ).map( e => [ e.kind, e.text ] );
	assert.deepEqual( events, [
		[ "unique-spawn", `Tiger Girl (level 20) spawned in region ${0x5d5c}` ],
		[ "unique-killed", `Cerberus (level 24) was killed by Raider in region ${0x5d60}` ]
	] );
});

test("sro_uniques lists the alive nearest first, the recent kills, and a unique another player is on", () => {
	const here = { x: 0, y: 0, dungeon: false };
	const unique = {
		gid: 7,
		kind: "monster",
		rank: "unique",
		name: "Tiger Girl",
		level: 20,
		hp: 900,
		maxHp: 1000,
		pos: here
	};
	const rider = { gid: 8, kind: "player", name: "Raider", pos: { x: 5, y: 0, dungeon: false } };
	const c = {
		gameplay: {
			progression: { level: 12 },
			...feed( 3, [
				{ ...CERBERUS, alive: true, diedAtMs: 0 },
				{ ...TIGER, alive: true, diedAtMs: 0, regionId: 0x5d5c },
				{
					refObjId: 3,
					name: "Urichi",
					level: 40,
					regionId: 0x5d5c,
					alive: false,
					diedAtMs: 9_400_000,
					killer: "Guild"
				}
			] )
		},
		localPosition: () => ({ point: here }),
		tracked: () => [ unique, rider ]
	} as unknown as HeadlessClient;
	const text = uniquesText( c, 5 );
	assert.match( text, /^Alive \(you are level 12\):/ );
	assert.match( text, /Cerberus, level 24, in region \d+, about \d+ units away/ );
	assert.match( text, /Recent kills:\n {2}Urichi \(level 40\) in region \d+, killed by Guild/ );
	assert.match(
		text,
		/In sight: Tiger Girl, level 20, 0 units away \(gid 7\): another player is fighting it, leave it/
	);
	const none = uniquesText( { ...c, gameplay: { progression: { level: 12 } } } as unknown as HeadlessClient, 5 );
	assert.match( none, /publishes no unique status/ );
});
