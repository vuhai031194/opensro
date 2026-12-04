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
import { noteKillers } from "../src/field-danger";
import { areaCaution } from "../src/runtime-escape";
import { easierArea, paidMore } from "../src/runtime-farm";
import { paysStill } from "../src/runtime-field";
import type { HuntPlan, Runtime } from "../src/runtime";
import type { TrackedEntity } from "../src/client";
import { toWorld } from "../src/geo";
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
