/*
===========================================================================

rest.test.ts - a resting character struck fights back, then rests on

Play, 2026-12-04: a hunt stopped beside a giant left a level-90 bow standing
until it died, its return scroll refused seven times. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { answerRefusal } from "../src/runtime-combat";
import { defenceHunt } from "../src/runtime-walk";
import { restDefence } from "../src/runtime-rest";
import type { Runtime } from "../src/runtime";
import { PLAN, scriptedCharacter } from "./reflex-fixture";

const MOB = { gid: 9, kind: "monster", name: "Antlerope", hp: 80, pos: { x: 6545, y: 1512, dungeon: false }, raw: {} };
const SECOND = 1000;

/*
================
resting

A character whose hunt was stopped on purpose, in the field, with a monster on
it or not.
================
*/
function resting( hp: number, stop = "asked to stop" ) {
	const s = scriptedCharacter(), rt = s.runtime as Runtime;
	const state = { hp, striking: true };
	Object.assign( s.client, {
		localVitals: () => ({ hp: state.hp, maxHp: 100 }),
		tracked: () => state.striking ? [ MOB ] : [],
		kills: 0
	} );
	(rt as unknown as { attackers(): Set<number>; }).attackers = () => new Set( state.striking ? [ MOB.gid ] : [] );
	rt.lastPlan = PLAN;
	rt.watch.wanted = true;
	rt.stopHunt( stop );
	return { ...s, rt, state };
}

test("Struck where it rests, it fights what is around it, and rests again after", () => {
	const { rt, state, notes } = resting( 90 ), now = Date.now();
	assert.equal( restDefence( rt, now ), false, "a blow in passing" );
	assert.equal( restDefence( rt, now + 2 * SECOND ), false );
	assert.equal( restDefence( rt, now + 3 * SECOND ), true );
	assert.equal( rt.hunt?.returnTo, PLAN );
	assert.equal( rt.hunt?.plan.radius, defenceHunt( PLAN, PLAN.center ).radius );
	assert.equal( rt.watch.wanted, false, "the stop stays a stop" );
	assert.equal( rt.lastPlan, PLAN, "resume goes to the hunt it had" );
	assert.ok( notes.some( n => /fighting back, then resting again/.test( n.words ) ) );
	state.striking = false;
	rt.hunt!.idleSince = now - 10 * SECOND;
	rt.patrolTick( rt.hunt!, { x: 6540, y: 1510, dungeon: false }, 0, now );
	assert.equal( rt.hunt, null );
	assert.deepEqual( [ rt.watch.wanted, rt.watch.reason, !!rt.task ], [ false, "asked to stop", false ] );
});

test("Hurt it fights sooner, badly hurt it leaves by scroll, and goes nowhere after", async () => {
	const hurt = resting( 50 ), now = Date.now();
	restDefence( hurt.rt, now );
	assert.equal( restDefence( hurt.rt, now + 1600 ), true );
	assert.ok( hurt.rt.hunt );
	const bad = resting( 30 );
	bad.client.gameplay.inventory = [ { slot: 20, quantity: 3, codename: "ITEM_MALL_RETURN_SCROLL_HIGH_SPEED" } ];
	restDefence( bad.rt, now );
	assert.equal( restDefence( bad.rt, now + 1600 ), true );
	assert.equal( bad.rt.hunt, null );
	assert.equal( bad.rt.task?.name, "back to town: struck while resting" );
	assert.equal( bad.rt.task?.plan, null );
	await new Promise( r => setTimeout( r, 50 ) );
	assert.ok( bad.commands.some( c => c.kind === "item-use" && c.slot === 20 ) );
	bad.state.hp = 0;
	bad.client.isDead = () => true;
});

test("A fight a reflex ends, or a death in it, leaves the character resting", () => {
	const { rt } = resting( 90 ), now = Date.now();
	restDefence( rt, now );
	restDefence( rt, now + 3 * SECOND );
	rt.stopHunt( "escaping giant Antlerope: nothing here shakes it off" );
	restDefence( rt, now + 4 * SECOND );
	assert.deepEqual( [ rt.watch.wanted, rt.watch.reason ], [ false, "asked to stop" ] );
	const dying = resting( 90 );
	restDefence( dying.rt, now );
	restDefence( dying.rt, now + 3 * SECOND );
	dying.rt.stopHunt( "character died" );
	dying.rt.deathReflex( PLAN );
	assert.equal( dying.rt.recovery?.plan, null, "revived, not sent back to the hunt" );
	assert.equal( dying.rt.watch.reason, "asked to stop" );
});

test("A hunt ordered in the middle of the fight is wanted, though it begins with a walk", () => {
	const { rt } = resting( 90 ), now = Date.now();
	restDefence( rt, now );
	restDefence( rt, now + 3 * SECOND );
	(rt as unknown as { runTask: () => boolean; }).runTask = () => {
		rt.hunt = null;
		return true;
	};
	rt.startHunt( { ...PLAN, center: { x: 9000, y: 1500, dungeon: false } } );
	assert.equal( rt.hunt, null, "a walk first" );
	restDefence( rt, now + 4 * SECOND );
	assert.equal( rt.watch.wanted, true );
});

test("Walking, held by its player or only its pet struck, it is left alone", () => {
	const now = Date.now();
	const walking = resting( 40 );
	Object.assign( walking.client.gameplay, { moving: true } );
	restDefence( walking.rt, now );
	assert.equal( restDefence( walking.rt, now + 4 * SECOND ), false );
	const held = resting( 40 );
	(held.rt as unknown as { held(): boolean; }).held = () => true;
	restDefence( held.rt, now );
	assert.equal( restDefence( held.rt, now + 4 * SECOND ), false );
	const quiet = resting( 40 );
	quiet.state.striking = false;
	restDefence( quiet.rt, now );
	assert.equal( restDefence( quiet.rt, now + 4 * SECOND ), false );
});

test("A refused scroll is not held against the pill drunk a moment before", () => {
	const refused: string[] = [], now = Date.now();
	const runtime = {
		client: { usedSlot: 22 as number | undefined },
		lastItemUse: { codename: "ITEM_ETC_HP_SPOTION_01", at: now - 500, slot: 43 },
		lastCastAt: 0,
		itemRefused: ( codename: string ) => void refused.push( codename )
	};
	const answer = () => answerRefusal.call( runtime as never, { family: "inventory", code: 2 }, now );
	assert.equal( answer(), false );
	assert.deepEqual( refused, [] );
	runtime.client.usedSlot = 43;
	assert.equal( answer(), true );
	assert.deepEqual( refused, [ "ITEM_ETC_HP_SPOTION_01" ] );
});
