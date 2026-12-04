/*
===========================================================================

deadly-field.test.ts - a field that killed is not gone back to, nor its like

Play, 2026-12-04: a level-79 bow left 2.4 million EXP a minute for the mages of
Niya, was sent from one field of theirs to the next at 28% HP and died; twelve
seconds into the field it had died in before, it was on its way back there.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { beatenWindow, calmAt, noteKillers } from "../src/field-danger";
import { areaCaution } from "../src/runtime-escape";
import { easierArea, paidMore } from "../src/runtime-farm";
import { areaOutgrown } from "../src/outgrown";
import { paysStill } from "../src/runtime-field";
import type { HuntPlan, Runtime } from "../src/runtime";
import type { HuntState } from "../src/runtime-shared";
import type { TrackedEntity } from "../src/client";
import { fromWorld, toWorld } from "../src/geo";
import type { AtlasEntry } from "../src/guide";
import { holdField, PLAN, scriptedCharacter } from "./reflex-fixture";

const REGION = 25000;
const AT = ( x: number ) => toWorld( REGION, x, 0 );
const nest = ( refObjId: number, level: number, x: number ) =>
	({
		refObjId,
		name: `M${refObjId}`,
		nameKey: "",
		level,
		points: Array.from( { length: 8 }, ( _, i ) => ({ regionId: REGION, x: x + i * 100, z: 0 }) )
	}) as unknown as AtlasEntry;

function atLevel( level: number ) {
	const scripted = scriptedCharacter();
	Object.assign( scripted.client.gameplay, { progression: { level, masteries: [] } } );
	return scripted;
}

test("The only field a character knows is the best it knows: it is kept while it pays", () => {
	const { runtime } = atLevel( 79 );
	holdField( runtime, { x: 0, y: 0 } );
	const here = { x: 0, y: 0, dungeon: false };
	assert.equal( paysStill.call( runtime, here, 79, 4 ), true );
	assert.equal( paysStill.call( runtime, here, 79, 6 ), false, "six levels under, the kills pay half" );
	assert.equal( paysStill.call( runtime, { ...here, x: 900 }, 79, 4 ), false, "never measured" );
});

test("A death in a field just reached is not walked back to; in one held before it is", () => {
	type Dying = { deathReflex( plan: HuntPlan ): void; recovery: { easier?: boolean; } | null; };
	const { runtime, notes } = atLevel( 79 );
	(runtime as unknown as Dying).deathReflex( PLAN );
	assert.equal( (runtime as unknown as Dying).recovery?.easier, true );
	assert.ok( notes.some( n => /not held before/.test( n.words ) ) );
	const second = atLevel( 79 );
	holdField( second.runtime, PLAN.center );
	(second.runtime as unknown as Dying).deathReflex( PLAN );
	assert.ok( !(second.runtime as unknown as Dying).recovery?.easier );
});

test("The ordinary monsters that killed are shunned for an hour, or until three levels more", () => {
	const { runtime, client } = atLevel( 79 );
	const foe = ( refObjId: number, rank = "" ) =>
		({ kind: "monster", rank, raw: { refObjId } }) as unknown as TrackedEntity;
	noteKillers( runtime, { x: 10, y: 20 }, [ foe( 7 ), foe( 7 ), foe( 8 ), foe( 9, "giant" ) ] );
	const shun = () => [ ...areaCaution.call( runtime as Runtime ).shun ].sort();
	assert.deepEqual( shun(), [ 7, 8 ], "a giant is the deadly species' rule" );
	Object.assign( client.gameplay, { progression: { level: 82, masteries: [] } } );
	assert.deepEqual( shun(), [] );
	Object.assign( client.gameplay, { progression: { level: 79, masteries: [] } } );
	for ( const d of runtime.dangers ) d.at -= 61 * 60000;
	assert.deepEqual( shun(), [] );
});

test("A field too dear is left for another species and lower, before any of its like", async () => {
	const walks = { length: async () => 300 };
	const q = { level: 79, origin: AT( 0 ), current: AT( -2950 ), supply: [], shun: new Set<number>() };
	// The mages hunted, their like beside them, and the hunters a level or two under.
	const here = nest( 1, 77, -2950 ),
		like = nest( 1, 77, 3000 ),
		hunters = nest( 2, 76, 9000 ),
		far = nest( 3, 72, 15000 );
	const left = async ( ...atlas: AtlasEntry[] ) =>
		(await easierArea( [ here, ...atlas ], q, 77, 60, walks ))?.area.species[0]?.refObjId;
	assert.equal( await left( like, hunters, far ), 3, "clearly weaker first" );
	assert.equal( await left( like, hunters ), 2, "a little weaker, another species" );
	assert.equal( await left( like ), 1, "only its like within reach: better than standing" );
});

test("From a dear field not measured yet any safe field of its own is better", () => {
	const { runtime } = atLevel( 22 );
	holdField( runtime, { x: 800, y: 0 } );
	const here = { x: 0, y: 0 };
	assert.equal( paidMore( runtime, here, 22, 0, { most: 30, safe: true } ), runtime.spots[0] );
	runtime.spots = [ { ...runtime.spots[0]!, deaths: 1 } ];
	assert.equal( paidMore( runtime, here, 22, 0, { most: 30, safe: true } ), undefined, "it died there" );
});

test("Driven off a moment ago, no stronger field is looked for; five calm minutes later it is", async () => {
	const MINUTE = 60000;
	// Antlerope of level 83 where it hunts, 85 to 87 up the hills: play, 2026-12-04.
	const rows = [ nest( 1, 83, 0 ), nest( 2, 86, 6000 ), nest( 3, 90, 9000 ) ];
	const atlas = { format: "sro-hunting-guide", version: 1, rows };
	const url = `data:application/json,${encodeURIComponent( JSON.stringify( atlas ) )}`;
	const check = async ( level: number, scares: number[] ) => {
		const { runtime, client, notes } = atLevel( level );
		const moved: HuntPlan[] = [], center = AT( 350 );
		const hunt = { plan: { ...PLAN, center, radius: 60 }, reach: 60 } as unknown as HuntState;
		client.localPosition = () => ({
			point: center,
			regionId: 0,
			height: 0,
			wire: fromWorld( center.x, center.y, 0 )
		});
		Object.assign( client, { session: { huntingGuide: { url } } } );
		Object.assign( runtime, {
			hunt,
			scares,
			journeys: { lengthFor: () => ({ length: async () => 300 }), plan: async () => undefined },
			startHunt: ( plan: HuntPlan ) => moved.push( plan )
		} );
		await runtime.leaveArea( hunt, level );
		return { moved: moved.length, notes, again: (runtime as unknown as { areaCheckAt: number; }).areaCheckAt };
	};
	const now = Date.now();
	const calm = await check( 86, [ now - 6 * MINUTE ] );
	assert.equal( calm.moved, 1, JSON.stringify( calm.notes ) );
	const driven = await check( 86, [ now - 12000 ] );
	assert.equal( driven.moved, 0 );
	assert.ok( driven.again > now + 4 * MINUTE, "asked again once it is calm" );
	assert.equal( (await check( 90, [ now - 12000 ] )).moved, 1, "seven levels over the field it goes" );
	assert.equal( calmAt( { scares: [], deathTimes: [ now - MINUTE ] }, now ), now + 4 * MINUTE, "a death counts too" );
	assert.equal( calmAt( { scares: [], deathTimes: [] }, now ), 0 );
});

test("Beaten twice by ordinary monsters, it farms two levels under them and stays there", () => {
	// Play, 2026-12-04: level 90, dead of levels 85-87, then 88, and sent on to "its level".
	const MINUTE = 60000, HOUR = 60 * MINUTE, now = Date.now();
	const { runtime, client } = atLevel( 90 );
	const foes = ( ...levels: number[] ) =>
		levels.map( level =>
			({ kind: "monster", rank: "", level, raw: { refObjId: level } }) as unknown as TrackedEntity
		);
	const level = ( at: number ) => Object.assign( client.gameplay, { progression: { level: at, masteries: [] } } );
	const window = ( at = 90 ) => runtime.farmWindowNow( at );
	noteKillers( runtime, { x: 10, y: 20 }, foes( 85, 87 ) );
	assert.ok( !window().beaten, "once is a mishap" );
	noteKillers( runtime, { x: 10, y: 20 }, foes( 85, 87 ) );
	assert.ok( !window().beaten, "driven off and dead of it a moment later: one fight" );
	for ( const d of runtime.dangers ) d.at -= 50 * MINUTE;
	noteKillers( runtime, { x: -5000, y: 20 }, foes( 88 ) );
	assert.equal( 90 + window().above, 84 );
	assert.equal( areaOutgrown( 90, 88, window() ), true, "too strong: left" );
	for ( const mean of [ 84, 83, 81 ] ) {
		assert.equal( areaOutgrown( 90, mean, window() ), false, `level ${mean} is kept, the level gap or not` );
	}
	// A field of its own that paid more is no reason to go back up.
	holdField( runtime, { x: 800, y: 0 } );
	const spot = runtime.spots[0]!;
	const monsters = ( at: number ) => runtime.spots = [ { ...spot, level: 90, levelSum: at * 100 } ];
	monsters( 88 );
	assert.equal( paidMore( runtime, { x: 0, y: 0 }, 90, 0 ), undefined );
	monsters( 84 );
	assert.ok( paidMore( runtime, { x: 0, y: 0 }, 90, 0 ) );
	level( 93 );
	assert.ok( !window( 93 ).beaten, "three levels on it tries again" );
	assert.equal( beatenWindow( runtime.dangers, 90, now + 6 * HOUR + MINUTE ), undefined, "or six hours on" );
	const weak = [ { at: now, foes: 70 }, { at: now - HOUR, foes: 70 } ].map( d => ({ ...d, x: 0, y: 0, level: 90 }) );
	assert.equal( beatenWindow( weak, 90, now )?.above, -7, "kills further under pay next to nothing" );
	const apart = [ now, now - 3 * HOUR ].map( at => ({ at, foes: 88, x: 0, y: 0, level: 90 }) );
	assert.equal( beatenWindow( apart, 90, now ), undefined, "hours apart" );
});

test("Dead on the way out of a field, the character has died of that field", () => {
	type Inner = {
		task: unknown;
		tick(): void;
		deathReflex( plan: HuntPlan ): void;
	};
	const { runtime, client } = atLevel( 79 );
	const inner = runtime as unknown as Inner, died: HuntPlan[] = [];
	inner.deathReflex = plan => void died.push( plan );
	inner.task = { name: "get away from Giant", startedAt: Date.now(), plan: null, fled: PLAN };
	client.isDead = () => true;
	inner.tick();
	assert.deepEqual( died, [ PLAN ] );
});
