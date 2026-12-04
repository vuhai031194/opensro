/*
===========================================================================

escape.test.ts - kiting a monster that is winning

===========================================================================
*/
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { HeadlessClient, TrackedEntity } from "../src/client";
import { fromWorld } from "../src/geo";
import { loadNames } from "../src/names";
import { ChatGuard } from "../src/policy";
import { Runtime } from "../src/runtime";
import { waysAway } from "../src/runtime-escape";
import type { HuntState } from "../src/runtime-shared";
import { holdField, PLAN } from "./reflex-fixture";

const NOVA = 1192;
const SHIELD = 8102;
const DASH = 114;
const SKILLS = [
	{ id: NOVA, name: "SKILL_CH_COLD_BINGPAN_B_04", targetRequired: false },
	{ id: SHIELD, name: "SKILL_CH_COLD_SHIELD_B_05", targetRequired: false },
	{ id: DASH, name: "SKILL_CH_LIGHTNING_GYEONGGONG_B_01", targetRequired: false, groundTarget: true }
];
const NOW = 100000;
const FREEZE = 0x667a;

// The freeze as the MCP reads it: a skilldata row whose effect tag holds
// with no damage.
const textdata = mkdtempSync( join( tmpdir(), "sro-escape-" ) );
const row = new Array<string>( 90 ).fill( "0" );
[row[0], row[1], row[69]] = [ "1", String( NOVA ), String( FREEZE ) ];
writeFileSync( join( textdata, "skilldata_5000.txt" ), row.join( "	" ) );
loadNames( textdata, "en" );

interface Sent {
	kind: string;
	skillId?: number;
	gid?: number;
	query?: { ray: { delta: number[]; }; };
}

/*
================
fixture

A level 60 character at the origin with a giant 5 units east of it,
striking, and the skills it is said to know.
================
*/
function fixture( learned: number[] ) {
	const vitals = { gid: 1, hp: 1200, maxHp: 3000, mp: 9000 };
	const commands: Sent[] = [];
	const state = { at: { x: 6000, y: 1500 } };
	const gameplay = {
		inventory: [],
		skills: learned,
		skillCatalog: SKILLS.map( s => ({ ...s, level: 1, trainable: true, passive: false, mp: 100 }) ),
		skillCooldowns: [] as never[],
		buffSlots: [] as { state: string; effect: { skill: number; }; }[],
		casts: [ { caster: 5, target: 1 } ] as { caster: number; target: number; }[],
		vitals: [ vitals ]
	};
	const client = {
		gameplay,
		simTimeMs: 0,
		kills: 0,
		expGained: 0,
		berserkGauge: () => 0,
		isDead: () => false,
		localGid: () => 1,
		localVitals: () => vitals,
		localPosition: () => ({
			point: { ...state.at, dungeon: false },
			regionId: fromWorld( state.at.x, state.at.y, 0 ).regionId,
			height: 0,
			wire: fromWorld( state.at.x, state.at.y, 0 )
		}),
		lastEventSeq: () => 0,
		eventsSince: () => [],
		command: ( c: Sent ) => commands.push( c ),
		note: () => 0
	};
	const rt = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: null,
		character: "Tester"
	} );
	const calls: string[] = [];
	const spy = rt as unknown as Record<string, unknown>;
	spy.save = () => undefined;
	spy.stopHunt = () => calls.push( "stop" );
	spy.runTask = ( name: string ) => (calls.push( name ), true);
	const h = {
		// A hunt that chose giants: it kites one and fights it again.
		plan: { ...PLAN, ranks: [ "champion", "giant" ] },
		skipped: new Set<number>(),
		target: 5,
		targetSince: 0,
		lastAttackAt: 0,
		lastCastAt: 0,
		patrolling: false
	} as unknown as HuntState;
	rt.hunt = h;
	const giant = {
		gid: 5,
		name: "Giant",
		kind: "monster",
		rank: "giant",
		level: 62,
		hp: 100,
		pos: { x: 6005, y: 1500, dungeon: false }
	} as unknown as TrackedEntity;
	const tick = ( now: number ) => rt.kiteTick( h, [ giant ], client.localPosition(), 60, now );
	return { rt, h, giant, vitals, gameplay, client, commands, calls, state, tick };
}

test("a giant winning the fight is kited: shield, freeze, then walk away", () => {
	const f = fixture( [ NOVA, SHIELD ] );
	assert.equal( f.rt.escapeFrom( f.giant, 60 ), true );
	assert.deepEqual( f.calls, [], "the hunt goes on" );
	assert.equal( f.h.target, 0 );
	f.tick( NOW );
	assert.equal( f.commands.at( -1 )!.skillId, SHIELD );
	f.gameplay.buffSlots.push( { state: "active", effect: { skill: SHIELD } } );
	f.tick( NOW + 2000 );
	assert.equal( f.commands.at( -1 )!.skillId, NOVA );
	f.tick( NOW + 4000 );
	assert.equal( f.commands.at( -1 )!.kind, "move" );
});

test("the dash goes first at very low HP, aimed away from the giant", () => {
	const f = fixture( [ NOVA, DASH ] );
	f.vitals.hp = 600;
	f.rt.escapeFrom( f.giant, 60 );
	f.tick( NOW );
	const dash = f.commands.at( -1 )!;
	assert.equal( dash.skillId, DASH );
	assert.ok( dash.query!.ray.delta[0]! < 0, "the giant is east: dash west" );
});

test("a dash that goes nowhere gives way to the walk", () => {
	const f = fixture( [ DASH ] );
	f.rt.escapeFrom( f.giant, 60 );
	for ( let i = 0; i < 3; i++ ) {
		(f.rt as unknown as { pressHeldUntil: Map<number, number>; }).pressHeldUntil.clear();
		f.tick( NOW + i * 2000 );
	}
	assert.equal( f.commands.at( -1 )!.kind, "move" );
});

test("ticks between walk orders do not count as blocked ways", () => {
	const f = fixture( [] );
	f.rt.escapeFrom( f.giant, 60 );
	for ( let i = 0; i < 4; i++ ) f.tick( NOW + i * 300 );
	assert.equal( f.commands.length, 1 );
	assert.equal( f.h.kite!.turned, 0 );
});

test("clear of it, the character rests and fights it again with HP back", () => {
	const f = fixture( [ NOVA ] );
	f.rt.escapeFrom( f.giant, 60 );
	// The kite began on the ticks' clock.
	f.h.kite = { ...f.h.kite!, since: NOW };
	f.gameplay.casts = [];
	f.state.at = { x: 5970, y: 1500 };
	assert.equal( f.tick( NOW ), true );
	assert.equal( f.commands.length, 0, "rests" );
	f.vitals.hp = 2900;
	f.tick( NOW + 5000 );
	assert.equal( f.h.kite, undefined );
	assert.equal( f.h.target, 5 );
	assert.equal( f.commands.at( -1 )!.kind, "attack" );
});

test("A kite of a giant lasts three seconds at least before HP back ends it", () => {
	// sro-62, 2026-12-01: a level-58 nuker's kites of a giant ended in "HP back" 0 to 1 s after each began, and it died.
	const f = fixture( [ NOVA ] );
	f.rt.escapeFrom( f.giant, 60 );
	f.h.kite = { ...f.h.kite!, since: NOW };
	f.vitals.hp = 2900;
	f.tick( NOW + 1000 );
	assert.ok( f.h.kite, "one second in: still getting clear" );
	assert.ok( !f.commands.some( c => c.kind === "attack" ) );
	f.tick( NOW + 3500 );
	assert.equal( f.h.kite, undefined, "settled, HP back: fought again" );
});

test("a giant that brought HP under 35% is left for good, not fought again with HP back", () => {
	// sro-94, 2026-11-30: one potion took a level-82 archer from 5% to "HP back", into the stunning giant that killed it.
	const f = fixture( [ NOVA ] );
	f.vitals.hp = 600;
	f.rt.escapeFrom( f.giant, 60 );
	f.tick( NOW );
	assert.equal( f.h.kite!.leaving, true );
	assert.ok( f.h.skipped.has( f.giant.gid ) );
	f.gameplay.casts = [];
	f.state.at = { x: 5970, y: 1500 };
	f.vitals.hp = 2900;
	f.tick( NOW + 5000 );
	assert.notEqual( f.h.target, f.giant.gid, "not fought again" );
});

test("a monster that keeps winning is left behind", () => {
	const f = fixture( [ NOVA ] );
	for ( let round = 0; round < 3; round++ ) {
		f.rt.escapeFrom( f.giant, 60 );
		assert.equal( f.h.kite!.leaving, false );
		f.h.kite = undefined;
	}
	f.rt.escapeFrom( f.giant, 60 );
	assert.equal( f.h.kite!.leaving, true );
	assert.ok( f.h.skipped.has( 5 ) );
	assert.equal( f.rt.dangers.length, 1 );
	f.gameplay.casts = [];
	f.state.at = { x: 5970, y: 1500 };
	assert.equal( f.tick( NOW ), false );
	assert.equal( f.h.kite, undefined );
});

test("a monster losing ground each round is fought to the end", () => {
	const f = fixture( [ NOVA ] );
	for ( let round = 0; round < 6; round++ ) {
		Object.assign( f.giant, { hp: 1000 - round * 100 } );
		f.rt.escapeFrom( f.giant, 60 );
		assert.equal( f.h.kite!.leaving, false );
		f.h.kite = undefined;
	}
});

test("a giant that had HP under a quarter as the kite began is not fought again after a potion", () => {
	// Play, 2026-12-03: 21% HP, a potion, "HP back: fighting it again", dead 23 s later.
	const f = fixture( [ NOVA ] );
	f.vitals.hp = 600;
	f.rt.escapeFrom( f.giant, 60 );
	assert.equal( f.h.kite!.leaving, true );
	const since = f.h.kite!.since;
	f.vitals.hp = 2900;
	f.tick( since + 5000 );
	assert.notEqual( f.h.target, f.giant.gid );
});

test("a blow just landed starts the kite between two casts", () => {
	const f = fixture( [ NOVA ] );
	f.vitals.hp = 2900;
	const threat = ( now: number ) => f.rt.threatTick( f.h, [ f.giant ], f.client.localPosition(), 60, now );
	assert.equal( threat( NOW ), false );
	f.gameplay.casts = [];
	f.vitals.hp = 300;
	assert.equal( threat( NOW + 2000 ), true );
	assert.equal( f.h.kite!.gid, 5 );
});

test("a skill whose cooldown group runs is not pressed", () => {
	const f = fixture( [ SHIELD ] );
	Object.assign( f.gameplay.skillCatalog.find( s => s.id === SHIELD )!, { cooldownGroup: 7 } );
	f.gameplay.skillCooldowns = [ { skill: 999, group: 7, startedAtMs: 0, durationMs: 1000 } ] as never[];
	assert.equal( f.rt.readySkill( [ SHIELD ] ), undefined );
});

test("a foe not shaken off is fought where it stands while HP holds", () => {
	const f = fixture( [ NOVA ] );
	f.rt.escapeFrom( f.giant, 60 );
	const since = f.h.kite!.since;
	assert.equal( f.tick( since + 46000 ), true );
	assert.equal( f.h.kite, undefined );
	assert.equal( f.h.target, 5 );
	assert.deepEqual( f.calls, [], "no trip to town at 40%" );
});

test("the return to town is only the last resort", () => {
	const f = fixture( [] );
	f.vitals.hp = 300;
	f.rt.escapeFrom( f.giant, 60 );
	f.tick( NOW );
	assert.deepEqual( f.calls, [ "stop", "get away from Giant" ] );
});

test("the ways away run from the foe and round other monsters", () => {
	const me = { x: 0, y: 0, dungeon: false }, foe = { x: 5, y: 0, dungeon: false };
	assert.ok( waysAway( me, foe, [], 30 )[0]!.x < -0.99 );
	const behind = { x: -30, y: 0, dungeon: false };
	assert.ok( Math.abs( waysAway( me, foe, [ behind ], 30 )[0]!.y ) > 0.5 );
});

test("HP held low among ordinary monsters gets the character out", () => {
	const f = fixture( [ NOVA ] );
	const mob = { ...f.giant, rank: undefined, level: 58 } as unknown as TrackedEntity;
	const tick = ( now: number ) => f.rt.threatTick( f.h, [ mob ], f.client.localPosition(), 60, now );
	f.vitals.hp = 600;
	assert.equal( tick( NOW ), false, "a short dip is not a retreat" );
	f.vitals.hp = 2000;
	tick( NOW + 2000 );
	f.vitals.hp = 600;
	assert.equal( tick( NOW + 4000 ), false, "healed meanwhile: counted anew" );
	assert.equal( tick( NOW + 9000 ), false );
	assert.equal( tick( NOW + 10500 ), true );
	assert.equal( f.h.kite!.swarm, true );
	assert.equal( f.rt.scares.length, 1 );
	assert.deepEqual( f.calls, [], "the hunt goes on" );
});

test("A crowd winning fast is left by the instant scroll; without one, or HP holding, it is kited on", () => {
	// Play, 2026-12-04: four stone soldiers, 77% to 25% in two seconds, dead six later with five such scrolls.
	const SCROLL = { slot: 20, quantity: 5, codename: "ITEM_MALL_RETURN_SCROLL_HIGH_SPEED" };
	const crowd = ( scroll: boolean, hp: readonly number[], many = 4 ) => {
		const f = fixture( [] );
		if ( scroll ) Object.assign( f.gameplay, { inventory: [ SCROLL ] } );
		const mobs = [ 5, 6, 7, 8 ].slice( 0, many ).map( gid =>
			({ ...f.giant, gid, rank: undefined, level: 60, raw: { refObjId: 100 + gid } }) as unknown as TrackedEntity
		);
		f.gameplay.casts = mobs.map( m => ({ caster: m.gid, target: 1 }) );
		hp.forEach( ( share, i ) => {
			if ( f.calls.length ) return;
			f.vitals.hp = f.vitals.maxHp * share / 100;
			f.rt.threatTick( f.h, mobs, f.client.localPosition(), 60, NOW + i * 1000 );
		} );
		return f.calls;
	};
	assert.deepEqual( crowd( true, [ 77, 52, 25 ] ), [ "stop", "get away from Giant" ] );
	assert.deepEqual( crowd( false, [ 77, 52, 25 ] ), [] );
	// Dead a second after "getting clear" at 33%, the scroll unread (play, 2026-12-04, 21:07).
	assert.deepEqual( crowd( true, [ 90, 60 ] ), [ "stop", "get away from Giant" ], "at once, no kite first" );
	assert.deepEqual( crowd( true, [ 99, 72 ] ), [], "over two thirds of its HP it gets clear by itself" );
	assert.deepEqual( crowd( true, [ 77, 52, 45 ], 2 ), [], "two are kited down to a third" );
	assert.deepEqual( crowd( true, [ 77, 52, 30 ], 2 ), [ "stop", "get away from Giant" ] );
});

test("Struck, a getaway reads the instant scroll at once and runs first with a slow one", async () => {
	const flee = async ( codename: string ) => {
		const f = fixture( [] ), kinds: string[] = [];
		Object.assign( f.gameplay, { inventory: [ { slot: 20, quantity: 5, codename } ], target: 0 } );
		Object.assign( f.client, {
			command: ( c: Sent ) => kinds.push( c.kind ),
			travelState: () => ({ revision: kinds.includes( "item-use" ) ? 2 : 1, settled: true }),
			sleepUntil: async ( p: () => boolean ) => p()
		} );
		f.rt.taskAborted = false;
		void f.rt.getAway();
		await new Promise( r => setTimeout( r, 50 ) );
		f.rt.taskAborted = true;
		return kinds;
	};
	assert.ok( (await flee( "ITEM_MALL_RETURN_SCROLL_HIGH_SPEED" )).includes( "item-use" ) );
	assert.ok( !(await flee( "ITEM_ETC_SCROLL_RETURN_02" )).includes( "item-use" ) );
});

test("Stunned by a giant in a field not held before, it is left; in one held it is fought on", () => {
	// Play, 2026-12-04: five seconds of it at full strength, shot on, stunned again and dead.
	const daze = ( f: ReturnType<typeof fixture> ) => {
		f.vitals.hp = 2400;
		(f.vitals as { abnormal?: number; }).abnormal = 0x4000;
		f.rt.threatTick( f.h, [ f.giant as unknown as TrackedEntity ], f.client.localPosition(), 60, NOW );
		return f.h.kite;
	};
	const stranger = fixture( [] );
	assert.equal( daze( stranger )?.leaving, true );
	const held = fixture( [] );
	holdField( held.rt, PLAN.center );
	assert.equal( daze( held ), undefined, "80% HP in a field it knows" );
});

test("The third retreat from a crowd in two minutes leaves a field not held before", () => {
	// Play, 2026-12-04: four retreats in 45 s among the mages of Niya, then the death.
	const retreat = ( f: ReturnType<typeof fixture>, from: number ) => {
		const mob = { ...f.giant, rank: undefined, level: 58 } as unknown as TrackedEntity;
		f.h.kite = undefined;
		f.vitals.hp = 600;
		for ( const at of [ from, from + 5000, from + 6500 ] ) {
			f.rt.threatTick( f.h, [ mob ], f.client.localPosition(), 60, at );
		}
	};
	const stranger = fixture( [] );
	retreat( stranger, NOW );
	retreat( stranger, NOW + 20000 );
	assert.deepEqual( stranger.calls, [] );
	retreat( stranger, NOW + 40000 );
	assert.deepEqual( stranger.calls, [ "stop", "get away from Giant" ] );
	const slow = fixture( [] );
	for ( const at of [ 0, 70000, 140000 ] ) retreat( slow, NOW + at );
	assert.deepEqual( slow.calls, [], "over two minutes" );
	const held = fixture( [] );
	holdField( held.rt, PLAN.center );
	for ( const at of [ 0, 20000, 40000 ] ) retreat( held, NOW + at );
	assert.deepEqual( held.calls, [], "a field that paid for ten minutes" );
	const pinned = fixture( [] );
	(pinned.h as unknown as { plan: unknown; }).plan = { ...PLAN, stay: true };
	for ( const at of [ 0, 20000, 40000 ] ) retreat( pinned, NOW + at );
	assert.deepEqual( pinned.calls, [], "its player's choice" );
});

test("a giant the hunt did not choose is got away from once and left", () => {
	const f = fixture( [ NOVA ] );
	(f.h as unknown as { plan: unknown; }).plan = { ...PLAN, ranks: [ "champion" ] };
	assert.equal( f.rt.escapeFrom( f.giant, 60 ), true );
	assert.equal( f.h.kite!.leaving, true );
	assert.ok( f.h.skipped.has( 5 ) );
	// A fight on the way adds the ranks itself: the plan asked decides.
	f.h.kite = undefined;
	f.h.skipped.clear();
	Object.assign( f.h, { plan: { ...PLAN, ranks: [ "giant" ] }, returnTo: { ...PLAN, ranks: [ "champion" ] } } );
	f.rt.escapeFrom( { ...f.giant, gid: 8 } as TrackedEntity, 60 );
	assert.equal( f.h.kite!.leaving, true );
	// Named as a target, it is fought.
	f.h.kite = undefined;
	f.h.skipped.clear();
	Object.assign( f.h, { plan: { ...PLAN, ranks: [], targets: [ "giant" ] }, returnTo: null } );
	f.rt.escapeFrom( { ...f.giant, gid: 6 } as TrackedEntity, 60 );
	assert.equal( f.h.kite!.leaving, false );
});

test("A build with STR fights a giant until the fight is being lost, and does not leave it at once", () => {
	const f = fixture( [ NOVA ] );
	(f.rt as unknown as { deps: { store: unknown; }; }).deps.store = {
		loadRecord: () => ({ key: "custom", masteries: [ 259 ], stats: "hybrid", ratio: [ 2, 1 ] })
	};
	(f.h as unknown as { plan: unknown; }).plan = { ...PLAN, ranks: [ "champion" ] };
	f.vitals.hp = 1200;
	assert.equal( f.rt.escapeFrom( f.giant, 60 ), false, "40% HP: fought on" );
	f.vitals.hp = 900;
	assert.equal( f.rt.escapeFrom( f.giant, 60 ), true );
	assert.equal( f.h.kite!.leaving, false );
});

test("A kite held under 35% for ten seconds goes to town before it is a death", () => {
	const f = fixture( [ NOVA ] );
	f.rt.escapeFrom( f.giant, 60 );
	f.vitals.hp = 900;
	for ( let at = 0; at <= 8000; at += 4000 ) f.tick( NOW + at );
	assert.deepEqual( f.calls, [] );
	f.vitals.hp = 1500;
	f.tick( NOW + 9000 );
	f.vitals.hp = 900;
	for ( let at = 10000; at <= 19000; at += 3000 ) f.tick( NOW + at );
	assert.deepEqual( f.calls, [], "healed in between: counted anew" );
	f.tick( NOW + 20500 );
	assert.equal( f.calls[0], "stop" );
});

test("A giant that follows after being left is fought, not left again", () => {
	const f = fixture( [ NOVA ] );
	(f.h as unknown as { plan: unknown; }).plan = { ...PLAN, ranks: [ "champion" ] };
	f.rt.escapeFrom( f.giant, 60 );
	assert.equal( f.h.kite!.leaving, true );
	f.h.kite = undefined;
	// Still attacking once the character got clear: with HP up it is only unskipped...
	f.vitals.hp = 2900;
	assert.equal( f.rt.escapeFrom( f.giant, 60 ), false );
	assert.equal( f.h.skipped.has( 5 ), false, "it may be targeted again" );
	// ...and low it is kited to be fought again, never left.
	f.vitals.hp = 1200;
	for ( let round = 0; round < 6; round++ ) {
		assert.equal( f.rt.escapeFrom( f.giant, 60 ), true );
		assert.equal( f.h.kite!.leaving, false );
		f.h.kite = undefined;
	}
});

test("A saved full-INT build fights a giant it did not choose, kiting it as before when low", () => {
	const f = fixture( [ NOVA ] );
	(f.rt as unknown as { deps: { store: unknown; }; }).deps.store = {
		loadRecord: () => ({ key: "custom", masteries: [ 259 ], stats: "int" })
	};
	(f.h as unknown as { plan: unknown; }).plan = { ...PLAN, ranks: [ "champion" ] };
	assert.equal( f.rt.escapeFrom( f.giant, 60 ), true );
	assert.equal( f.h.kite!.leaving, false );
});

test("A crowd still striking is not fought again with HP back; one never shaken off is left by return scroll", () => {
	// sro-94, 2026-12-01: five Royal Guards took an archer from "HP back" to 12% in two seconds, twice, to the death.
	const f = fixture( [ NOVA ] );
	const mobs = [ 5, 6, 7 ].map( gid =>
		({ ...f.giant, gid, rank: undefined, level: 58 }) as unknown as TrackedEntity
	);
	f.gameplay.casts = mobs.map( m => ({ caster: m.gid, target: 1 }) );
	f.h.kite = {
		gid: 5,
		since: NOW,
		leaving: false,
		actAt: 0,
		orderAt: 0,
		from: { x: 6000, y: 1500 },
		turned: 0,
		swarm: true
	} as never;
	f.vitals.hp = 2900;
	f.rt.kiteTick( f.h, mobs, f.client.localPosition(), 60, NOW + 1000 );
	assert.ok( f.h.kite, "still getting clear" );
	assert.ok( !f.commands.some( c => c.kind === "attack" ), "not fought again" );
	f.rt.kiteTick( f.h, mobs, f.client.localPosition(), 60, NOW + 46000 );
	assert.ok( f.calls.some( c => /get away from/.test( c ) ), "not shaken off in 45 s: away to town" );
});

test("A crowd between its swings is still a crowd: no HP back while it struck a moment ago", () => {
	// sro-62, 2026-12-01: three bees on a nuker had no cast open; "HP back" three seconds into getting clear, then
	// four struck and it died.
	const f = fixture( [ NOVA ] );
	const mobs = [ 5, 6, 7 ].map( gid =>
		({ ...f.giant, gid, rank: undefined, level: 43 }) as unknown as TrackedEntity
	);
	f.gameplay.casts = [];
	const h = f.h as unknown as { struck: Map<number, number>; };
	h.struck = new Map( mobs.map( m => [ m.gid, NOW + 500 ] ) );
	f.h.kite = {
		gid: 5,
		since: NOW,
		leaving: false,
		actAt: 0,
		orderAt: 0,
		from: { x: 6000, y: 1500 },
		turned: 0,
		swarm: true
	} as never;
	f.vitals.hp = 2900;
	f.rt.kiteTick( f.h, mobs, f.client.localPosition(), 46, NOW + 1000 );
	assert.ok( f.h.kite, "still getting clear" );
	assert.ok( !f.commands.some( c => c.kind === "attack" ), "not fought again" );
});
