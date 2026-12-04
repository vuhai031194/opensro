/*
===========================================================================

watchdog.test.ts - a wanted hunt does not leave the character standing

The runtime runs against a scripted character; startHunt, moveOn and the
stuck exit are replaced to see what the watchdog asks for.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { HeadlessClient, TrackedEntity } from "../src/client";
import { ChatGuard } from "../src/policy";
import { type HuntPlan, Runtime } from "../src/runtime";
import { recentDangers } from "../src/runtime-escape";
import type { HuntState } from "../src/runtime-shared";
import { idleSummary, moveOn } from "../src/runtime-watchdog";
import { leaveStuckArea } from "../src/runtime-field";

const PLAN = { center: { x: 100, y: 100, dungeon: false }, radius: 50, targets: [] } as unknown as HuntPlan;
const MINUTE = 60000;

/*
================
fixture
================
*/
function fixture() {
	const at = { x: 0, y: 0, dungeon: false };
	const client = {
		kills: 0,
		expGained: 0,
		gameplay: { progression: { gold: 0, level: 20 }, inventory: [] as { quantity: number; slot: number; }[] },
		localPosition: () => ({ point: at }),
		lastEventSeq: () => 0,
		localGid: () => 1,
		inWorld: () => true,
		isDead: () => false,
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
	spy.startHunt = () => calls.push( "start" );
	spy.moveOn = () => (calls.push( "move" ), Promise.resolve());
	spy.leaveStuckArea = () => (calls.push( "leave" ), Promise.resolve());
	rt.lastPlan = PLAN;
	rt.watch.wanted = true;
	return { rt, client, at, calls };
}

test("an idle character with a wanted hunt hunts again after a minute", () => {
	const { rt, calls } = fixture();
	assert.equal( rt.watchdogTick( 1000 ), false );
	assert.equal( rt.watchdogTick( 1000 + MINUTE - 1 ), false );
	assert.equal( rt.watchdogTick( 1000 + MINUTE ), true );
	assert.deepEqual( calls, [ "start" ] );
});

test("an errand begun after long standing has its own three minutes", async () => {
	// Play, 2026-12-03: a walk was given up the second it began.
	const { rt } = fixture();
	rt.stopHunt( "asked to stop" );
	rt.watchdogTick( 1000 );
	rt.runTask( "walk to the hunting area", () => new Promise( () => {} ), false );
	rt.watch.wanted = true;
	assert.equal( rt.watchdogTick( 1000 + 10 * MINUTE ), false );
	assert.equal( rt.watchdogTick( 1000 + 12 * MINUTE ), false );
	assert.equal( rt.watchdogTick( 1000 + 13 * MINUTE ), true );
});

test("a character that moves is not idle", () => {
	const { rt, at, calls } = fixture();
	rt.watchdogTick( 1000 );
	at.x = 40;
	assert.equal( rt.watchdogTick( 1000 + MINUTE ), false );
	assert.equal( calls.length, 0 );
});

test("a deliberate stop rests; the model's own walk is given five minutes", () => {
	const { rt, calls } = fixture();
	rt.stopHunt( "asked to stop" );
	rt.watchdogTick( 1000 );
	assert.equal( rt.watchdogTick( 1000 + 60 * MINUTE ), false );
	rt.watch.wanted = true;
	rt.stopHunt( "asked to walk" );
	rt.watchdogTick( 1000 );
	assert.equal( rt.watchdogTick( 1000 + 2 * MINUTE ), false );
	assert.equal( rt.watchdogTick( 1000 + 5 * MINUTE ), true );
	assert.deepEqual( calls, [ "start" ] );
});

test("a hunt thrown out of its area moves, and restarts back off", () => {
	const { rt, calls } = fixture();
	rt.stopHunt( "the patrol keeps getting stuck" );
	rt.watchdogTick( 1000 );
	assert.equal( rt.watchdogTick( 1000 + MINUTE ), true );
	// Then after two minutes, then after four.
	assert.equal( rt.watchdogTick( 1000 + 2 * MINUTE ), false );
	assert.equal( rt.watchdogTick( 1000 + 3 * MINUTE ), true );
	assert.equal( rt.watchdogTick( 1000 + 6 * MINUTE ), false );
	assert.equal( rt.watchdogTick( 1000 + 7 * MINUTE ), true );
	assert.deepEqual( calls, [ "move", "move", "move" ] );
});

test("an errand that changes nothing is given up", () => {
	const { rt } = fixture();
	rt.task = { name: "repair", startedAt: 0 };
	rt.watchdogTick( 1000 );
	assert.equal( rt.watchdogTick( 1000 + 2 * MINUTE ), false );
	assert.equal( rt.watchdogTick( 1000 + 3 * MINUTE ), true );
	assert.equal( rt.taskAborted, true );
});

test("a hunt with no kill for four minutes leaves its area, unless pinned", () => {
	const { rt, calls } = fixture();
	rt.hunt = { plan: PLAN, resting: false } as unknown as HuntState;
	rt.watchdogTick( 1000 );
	assert.equal( rt.watchdogTick( 1000 + 4 * MINUTE ), true );
	rt.hunt = { plan: { ...PLAN, stay: true }, resting: false } as unknown as HuntState;
	assert.equal( rt.watchdogTick( 1000 + 20 * MINUTE ), false );
	assert.deepEqual( calls, [ "leave" ] );
});

test("a hunt whose shots keep hitting walls leaves the area", () => {
	const { rt, calls } = fixture();
	const hunt = { plan: PLAN, skipped: new Set<number>(), target: 0 } as unknown as HuntState;
	for ( let gid = 1; gid <= 7; gid++ ) rt.wallSkipped( hunt, gid );
	assert.deepEqual( calls, [] );
	rt.wallSkipped( hunt, 8 );
	assert.deepEqual( calls, [ "leave" ] );
});

test("after an escape the next area is chosen within seconds", () => {
	const { rt, calls } = fixture();
	rt.stopHunt( "escaping giant Red-Eye Ghost at low HP" );
	rt.watchdogTick( 1000 );
	assert.equal( rt.watchdogTick( 4000 ), false );
	assert.equal( rt.watchdogTick( 6000 ), true );
	assert.deepEqual( calls, [ "move" ] );
});

test("stuck twice at one spot, or no route from it, is trapped", () => {
	const { rt } = fixture();
	const spot = { x: 2420, y: 663, dungeon: false };
	assert.equal( rt.trappedAt( spot, "kept getting stuck" ), false );
	assert.equal( rt.trappedAt( { ...spot, x: 2425 }, "kept getting stuck" ), true );
	assert.equal( rt.trappedAt( { ...spot, x: 3000 }, "kept getting stuck" ), false );
	assert.equal( rt.trappedAt( spot, "no route (blocked)" ), true );
	assert.equal( rt.trappedAt( spot, "cancelled" ), false );
});

test("a walk that jitters in place is given up; one that gets somewhere is not", () => {
	const { rt, at } = fixture();
	rt.task = { name: "walk to the hunting area", startedAt: 0 };
	rt.watchdogTick( 1000 );
	at.x = 20;
	rt.watchdogTick( 1000 + MINUTE );
	at.x = 80;
	rt.watchdogTick( 1000 + 2 * MINUTE );
	assert.equal( rt.watchdogTick( 1000 + 4 * MINUTE ), false );
	at.x = 95;
	assert.equal( rt.watchdogTick( 1000 + 5 * MINUTE ), true );
});

test("a walk that goes nowhere leads to another area next", () => {
	const { rt, calls } = fixture();
	rt.task = { name: "walk to the hunting area", startedAt: 0, plan: PLAN };
	rt.watchdogTick( 1000 );
	assert.equal( rt.watchdogTick( 1000 + 3 * MINUTE ), true );
	rt.task = null;
	assert.equal( rt.watchdogTick( 1000 + 4 * MINUTE + 1 ), true );
	assert.deepEqual( calls, [ "move" ] );
});

test("fled places count for six hours", () => {
	const hour = 60 * MINUTE;
	assert.deepEqual( recentDangers( [ { at: 0 }, { at: 5 * hour } ], 7 * hour ), [ { at: 5 * hour } ] );
});

test("a pinned hunt stuck in its patrol shifts its centre and comes round", () => {
	const { rt } = fixture();
	const centres: { x: number; y: number; }[] = [];
	(rt as unknown as Record<string, unknown>).startHunt = ( plan: HuntPlan ) => centres.push( plan.center );
	let plan = { ...PLAN, stay: true, radius: 100 } as HuntPlan;
	for ( let i = 0; i < 4; i++ ) {
		rt.shiftCentre( { plan } as unknown as HuntState, "the patrol keeps getting stuck" );
		plan = { ...plan, center: centres.at( -1 ) as HuntPlan["center"] };
	}
	assert.equal( Math.round( centres[0]!.x ), 135 );
	assert.deepEqual( [ Math.round( plan.center.x ), Math.round( plan.center.y ) ], [ 100, 100 ] );
});

test("a shot that hurts nothing steps up once, then leaves the target", () => {
	const { rt, calls } = fixture();
	(rt as unknown as Record<string, unknown>).stepAround = () => (calls.push( "step" ), Promise.resolve());
	const hunt = { skipped: new Set<number>(), target: 7, stall: null } as unknown as HuntState;
	const target = { gid: 7, hp: 100, name: "Black Robber" } as unknown as TrackedEntity;
	const here = { x: 0, y: 0, dungeon: false };
	assert.equal( rt.stallTick( hunt, target, here, 1000 ), false );
	assert.equal( rt.stallTick( hunt, target, here, 3600 ), true );
	assert.deepEqual( calls, [ "step" ] );
	assert.equal( rt.stallTick( hunt, target, here, 3900 ), false, "the step is given its time" );
	// Moved up, still unhurt: left at the next short stall.
	const there = { x: 10, y: 0, dungeon: false };
	rt.stallTick( hunt, target, there, 4000 );
	assert.equal( rt.stallTick( hunt, target, there, 6600 ), true );
	assert.equal( hunt.skipped.has( 7 ), true );
});

test("a thin field is asked about again after a move too fresh to repeat", () => {
	const { rt } = fixture();
	const asked: string[] = [];
	(rt as unknown as Record<string, unknown>).leaveArea = () => (asked.push( "leave" ), Promise.resolve());
	const hunt = {
		plan: PLAN,
		startedAt: Date.now() - MINUTE,
		expAtStart: 0,
		killsAtStart: 0,
		reach: 100
	} as unknown as HuntState;
	rt.areaMovedAt = Date.now() - MINUTE;
	rt.thinArea( hunt, 20 );
	assert.deepEqual( [ asked.length, !!hunt.thinTold ], [ 0, false ] );
	rt.areaMovedAt = Date.now() - 6 * MINUTE;
	rt.thinArea( hunt, 20 );
	rt.thinArea( hunt, 20 );
	assert.deepEqual( [ asked.length, hunt.thinTold ], [ 1, true ] );
});

test("a full bag with only goods for a full storage is no reason for a trip", () => {
	const { rt, client } = fixture();
	const elixir = ( slot: number ) => ({
		slot,
		quantity: 1,
		refObjId: slot,
		typeFlags: 0,
		codename: "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_WEAPON_B"
	});
	Object.assign( client.gameplay, { inventory: [ 13, 14, 15, 16 ].map( elixir ), inventorySlotCount: 17 } );
	const trips: string[] = [];
	(rt as unknown as Record<string, unknown>).runTask = ( name: string ) => (trips.push( name ), true);
	const hunt = { plan: PLAN } as unknown as HuntState;
	rt.storageFullAt = Date.now();
	assert.equal( rt.bagTick( hunt, Date.now() ), false );
	assert.equal( trips.length, 0 );
	rt.storageFullAt = 0;
	rt.bagTripBlockedUntil = 0;
	assert.equal( rt.bagTick( hunt, Date.now() + MINUTE ), true );
});

test("a shop left open does not keep an errand that changes nothing", () => {
	const { rt, client } = fixture();
	Object.assign( client.gameplay, { shop: { npc: 9, offers: [] } } );
	const cancelled: string[] = [];
	(rt as unknown as Record<string, unknown>).cancelTask = ( why: string ) => cancelled.push( why );
	rt.task = { name: "walk to the hunting area", startedAt: 0, plan: PLAN };
	rt.watchdogTick( 1000 );
	rt.watchdogTick( 1000 + 4 * MINUTE );
	assert.deepEqual( cancelled, [ "no progress" ] );
});

test("a shop left long ago does not hold back the hunt after an escape", () => {
	// Play, 2026-12-04: three characters stood over a minute in town, the goods of their last sale still listed.
	const { rt, client, calls } = fixture();
	Object.assign( client.gameplay, { shop: { npc: 9, offers: [] }, npcConversation: { phase: "menu" }, target: 9 } );
	rt.stopHunt( "escaping Antlerope: nothing here shakes it off" );
	rt.watchdogTick( 1000 );
	assert.equal( rt.watchdogTick( 1000 + MINUTE ), false, "somebody is trading" );
	Object.assign( client.gameplay, { npcConversation: { phase: "closed" }, target: 0 } );
	assert.equal( rt.watchdogTick( 1000 + MINUTE ), true );
	assert.deepEqual( calls, [ "move" ] );
});

test("an area search reads as choosing the next area, not idle", () => {
	// Playtest, 2026-11-30: "idle" during the search sent the model back to the area just left.
	const { rt } = fixture();
	assert.equal( idleSummary( rt ), "idle" );
	rt.watch.moving = true;
	assert.match( idleSummary( rt ), /choosing the next area/ );
});

test("while the next area is looked for, the character hunts where it stands", async () => {
	// Play, 2026-12-03: two minutes among monsters beating its pet, "choosing the next area".
	const { rt, client, at } = fixture();
	const spy = rt as unknown as Record<string, unknown>, plans: HuntPlan[] = [];
	Object.assign( client, { isDead: () => false, note: () => 0 } );
	Object.assign( at, { x: 5000, y: 5000 } );
	spy.areaCaution = () => {
		throw new Error( "no atlas here" );
	};
	spy.startHunt = ( plan: HuntPlan ) => {
		plans.push( plan );
		rt.hunt = { plan } as HuntState;
		rt.lastPlan = plan;
	};
	spy.save = () => undefined;
	const far = { ...PLAN, center: { x: 9000, y: 9000, dungeon: false } };
	rt.hunt = null;
	rt.watch.moving = true;
	const done = moveOn.call( rt, far );
	assert.equal( rt.watch.moving, true );
	assert.equal( rt.watchdogTick( 1000 ), true );
	assert.deepEqual( [ plans[0]!.center.x, plans[0]!.stay ], [ 5000, true ], "here, meanwhile" );
	assert.equal( rt.lastPlan, PLAN, "the plan to resume stays" );
	await done;
	assert.equal( plans.at( -1 )!.center.x, 9000, "then the area the search gave" );
});

test("an unpinned patrol stuck tries its centre nearby first, and leaves only when stuck there again", async () => {
	// sro-62, 2026-11-30: a glaive stuck in a valley of its own level was sent 1,600 units off, again and again.
	const { rt, client } = fixture();
	const notes: string[] = [];
	(client as Record<string, unknown>).note = ( _: string, words: string ) => notes.push( words );
	const h = { plan: { ...PLAN, radius: 60 } } as unknown as HuntState;
	rt.hunt = h;
	await leaveStuckArea.call( rt, h );
	assert.equal( notes.filter( n => /trying nearby first/.test( n ) ).length, 1 );
	await leaveStuckArea.call( rt, h ).catch( () => undefined );
	assert.equal(
		notes.filter( n => /trying nearby first/.test( n ) ).length,
		1,
		"stuck there again: no second try nearby"
	);
});

test("a target whose HP the server never sent is not stalled while hits land on it", () => {
	// sro-62, 2026-12-01: a sword build "stalled" on a third of its targets of a few species while killing them.
	const { rt, client } = fixture();
	const hits = new Map<number, number>();
	(client as Record<string, unknown>).hitsOn = hits;
	(rt as unknown as Record<string, unknown>).stepAround = () => Promise.resolve();
	const hunt = { skipped: new Set<number>(), target: 7, stall: null } as unknown as HuntState;
	const target = { gid: 7, name: "Ong bo ve", pos: { x: 5, y: 0, dungeon: false } } as unknown as TrackedEntity;
	const here = { x: 0, y: 0, dungeon: false };
	rt.stallTick( hunt, target, here, 1000 );
	for ( let t = 2000; t <= 12000; t += 1000 ) {
		hits.set( 7, t );
		assert.equal( rt.stallTick( hunt, target, here, t ), false, `hit at ${t}` );
	}
	assert.equal( hunt.skipped.has( 7 ), false );
	assert.equal( rt.stallTick( hunt, target, here, 15600 ), true, "no hit for 3.6 s: a stall again" );
});

test("a costly area is left far at once, never nearby first; a death while leaving goes to an easier area", async () => {
	// sro-62, 2026-12-01: a nearby move kept a hybrid in an area costing 9 potions a minute; it died there 5 s later
	// and was sent back.
	const { rt, client } = fixture();
	const notes: string[] = [];
	(client as Record<string, unknown>).note = ( _: string, words: string ) => notes.push( words );
	const h = { plan: { ...PLAN, radius: 60 } } as unknown as HuntState;
	rt.hunt = h;
	await leaveStuckArea.call( rt, h, "this area costs about 9 HP potions a minute" ).catch( () => undefined );
	assert.ok( !notes.some( n => /trying nearby first/.test( n ) ) );
	const dying = fixture();
	Object.assign( dying.client, { tracked: () => [], localGid: () => 1 } );
	(dying.rt as unknown as { unsticking: unknown; }).unsticking = {};
	const inner = dying.rt as unknown as {
		deathReflex( plan: HuntPlan ): void;
		recovery: { easier?: boolean; } | null;
	};
	inner.deathReflex( PLAN );
	assert.equal( inner.recovery?.easier, true, "not back to the area it was leaving" );
});
