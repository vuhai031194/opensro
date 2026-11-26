/*
===========================================================================

units.test.ts - the pure parts: Vietnamese text, house rules, playbook
rules and coordinates. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeTcvn3 } from "../src/tcvn3";
import { ChatGuard, characterName, rawCommandRefusal, rawTargetRefusal, CHAT_MIN_GAP_MS } from "../src/policy";
import { describeRule, ruleMatches, validateRules, type Rule, type RuleView } from "../src/rules";
import { direction, fromWorld, toWorld } from "../src/geo";
import { watchHostAllowed } from "../src/watch";

// ============================================================================
// TCVN3

test("TCVN3 textdata decodes to Unicode Vietnamese", () => {
	// Real rows from the client's textdata (quest, zone, skill names).
	assert.equal( decodeTcvn3( "Nãi chuyÖn víi T«n HuyÒn" ), "Nói chuyện với Tôn Huyền" );
	assert.equal( decodeTcvn3( "Tr­êng An" ), "Trường An" );
	assert.equal( decodeTcvn3( "Phi Thiªn NhÊt Tr¶m" ), "Phi Thiên Nhất Trảm" );
});

test("Text already in Unicode Vietnamese is left alone", () => {
	assert.equal( decodeTcvn3( "Trường An" ), "Trường An" );
	assert.equal( decodeTcvn3( "Jangan" ), "Jangan" );
	assert.equal( decodeTcvn3( "" ), "" );
});

// ============================================================================
// policy

test("Raw commands are allowlisted: anything that could trade, destroy or reach others is refused", () => {
	const refused = [
		"gold-drop",
		"item-drop",
		"gm-command",
		"debug-anything",
		"market",
		"letter-send",
		"shop-sell",
		"chat",
		"made-up-kind"
	];
	for ( const kind of refused ) assert.ok( rawCommandRefusal( kind, undefined ), kind );
	for ( const kind of [ "quest-reward", "quickslot-set", "inventory-move", "cos-follow" ] ) {
		assert.equal( rawCommandRefusal( kind, undefined ), undefined, kind );
	}
	assert.equal( rawCommandRefusal( "gold-drop", "gold-drop" ), undefined );
	assert.equal( rawCommandRefusal( "market", "letter-send, market" ), undefined );
	assert.equal( rawCommandRefusal( "mall-buy", "all" ), undefined );
});

test("Raw commands never point at players, and pets only at monsters", () => {
	const kinds: Record<number, string> = { 1: "player", 2: "monster", 3: "npc" };
	const kindOf = ( gid: number ) => kinds[gid];
	assert.ok( rawCommandRefusal( "action-command", undefined ) );
	assert.ok( rawTargetRefusal( { kind: "select", gid: 1 }, kindOf ) );
	assert.equal( rawTargetRefusal( { kind: "select", gid: 2 }, kindOf ), undefined );
	assert.equal( rawTargetRefusal( { kind: "select", gid: 3 }, kindOf ), undefined );
	assert.ok( rawTargetRefusal( { kind: "cos-attack", gid: 1 }, kindOf ) );
	assert.ok( rawTargetRefusal( { kind: "cos-attack", gid: 3 }, kindOf ) );
	assert.equal( rawTargetRefusal( { kind: "cos-attack", gid: 2 }, kindOf ), undefined );
	assert.ok( rawTargetRefusal( { kind: "select", gid: 99 }, kindOf ) );
	assert.equal( rawTargetRefusal( { kind: "quickslot-set" }, kindOf ), undefined );
});

test("The watch page answers only its own loopback host", () => {
	assert.equal( watchHostAllowed( "127.0.0.1:7788", 7788 ), true );
	assert.equal( watchHostAllowed( "localhost:7788", 7788 ), true );
	assert.equal( watchHostAllowed( "evil.example:7788", 7788 ), false );
	assert.equal( watchHostAllowed( "127.0.0.1:7789", 7788 ), false );
	assert.equal( watchHostAllowed( undefined, 7788 ), false );
});

test("Chat is spaced, bounded and never repeats verbatim", () => {
	const chat = new ChatGuard();
	assert.equal( chat.check( "hello", 0 ), undefined );
	chat.record( "hello", 0 );
	assert.match( chat.check( "again", 1000 )!, /too fast/ );
	assert.match( chat.check( "Hello", CHAT_MIN_GAP_MS + 1 )!, /just said/ );
	assert.equal( chat.check( "something new", CHAT_MIN_GAP_MS + 1 ), undefined );
	assert.match( chat.check( "x".repeat( 500 ), 999999 )!, /limited/ );
});

test("Created character names carry the prefix within the native limit", () => {
	assert.equal( characterName( "Hunter", "AI_" ), "AI_Hunter" );
	assert.equal( characterName( "AI_Hunter", "AI_" ), "AI_Hunter" );
	assert.equal( characterName( "VeryLongHunterName", "AI_" ).length, 12 );
	assert.equal( characterName( "Hunter", undefined ), "Hunter" );
});

// ============================================================================
// playbook rules

function view( patch: Partial<RuleView> = {} ): RuleView {
	return {
		hpPct: 100,
		mpPct: 100,
		dead: false,
		level: 5,
		gold: 1000,
		hpPotions: 10,
		mpPotions: 10,
		freeSlots: 20,
		hunting: true,
		nearby: [],
		events: new Set(),
		itemCount: () => 0,
		...patch
	};
}

test("A rule fires only when every condition holds", () => {
	const when = { hp_potions_below: 3, hunting: true };
	assert.equal( ruleMatches( when, view() ), false );
	assert.equal( ruleMatches( when, view( { hpPotions: 2 } ) ), true );
	assert.equal( ruleMatches( when, view( { hpPotions: 2, hunting: false } ) ), false );
});

test("A rule with no condition never fires", () => {
	assert.equal( ruleMatches( {}, view() ), false );
});

test("Proximity conditions read the nearby list", () => {
	const nearby = [
		{ kind: "player", distance: 12 },
		{ kind: "monster", rank: "giant", distance: 20 },
		{ kind: "monster", distance: 5 },
		{ kind: "monster", distance: 6 }
	];
	assert.equal( ruleMatches( { players_within: 15 }, view( { nearby } ) ), true );
	assert.equal( ruleMatches( { players_within: 10 }, view( { nearby } ) ), false );
	assert.equal( ruleMatches( { strong_within: 25 }, view( { nearby } ) ), true );
	assert.equal( ruleMatches( { strong_within: 15 }, view( { nearby } ) ), false );
	assert.equal( ruleMatches( { monsters_at_least: { count: 3, radius: 30 } }, view( { nearby } ) ), true );
	assert.equal( ruleMatches( { monsters_at_least: { count: 3, radius: 10 } }, view( { nearby } ) ), false );
});

test("Event and item conditions", () => {
	assert.equal( ruleMatches( { event: "death" }, view( { events: new Set( [ "death" ] ) } ) ), true );
	assert.equal( ruleMatches( { event: "death" }, view() ), false );
	const herbs = ( name: string ) => name === "Herb" ? 1 : 0;
	assert.equal( ruleMatches( { item_below: { name: "Herb", count: 2 } }, view( { itemCount: herbs } ) ), true );
});

test("Validation names every problem in a playbook", () => {
	const good: Rule = {
		name: "restock",
		when: { hp_potions_below: 3 },
		do: { action: "restock", npc: "Herbalist", item: "Herb", quantity: 20 }
	};
	assert.deepEqual( validateRules( [ good ] ), [] );
	const problems = validateRules( [
		good,
		{ ...good },
		{ name: "empty", when: {}, do: { action: "stop_hunt" } },
		{ name: "spam", when: { event: "kill" }, do: { action: "chat", text: "gg" }, cooldown_s: 10 }
	] );
	assert.equal( problems.length, 3 );
	assert.ok( problems.some( p => p.includes( "Two rules" ) ) );
	assert.ok( problems.some( p => p.includes( "no condition" ) ) );
	assert.ok( problems.some( p => p.includes( "chat rule" ) ) );
});

test("A rule reads back in one line", () => {
	const line = describeRule( { name: "flee", when: { players_within: 10 }, do: { action: "stop_hunt" } } );
	assert.equal( line, "flee: when players_within=10 -> stop_hunt (every 15s at most)" );
});

// ============================================================================
// coordinates

test("World and wire coordinates round-trip", () => {
	// The China start: region 0x62A8, local (960.4, 458.3) is Jangan north.
	const p = toWorld( 0x62a8, 960.418884, 458.259766 );
	assert.equal( Math.round( p.x ), 6432 );
	assert.equal( Math.round( p.y ), 1198 );
	const wire = fromWorld( p.x, p.y, 20 );
	assert.equal( wire.regionId, 0x62a8 );
	assert.ok( Math.abs( wire.x - 960.418884 ) < 1e-6 );
	assert.ok( Math.abs( wire.z - 458.259766 ) < 1e-6 );
});

test("Compass directions use north as +y", () => {
	const o = { x: 0, y: 0, dungeon: false };
	assert.equal( direction( o, { x: 0, y: 10, dungeon: false } ), "N" );
	assert.equal( direction( o, { x: 10, y: 0, dungeon: false } ), "E" );
	assert.equal( direction( o, { x: -10, y: -10, dungeon: false } ), "SW" );
	assert.equal( direction( o, o ), "here" );
});
