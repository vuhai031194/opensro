/*
===========================================================================

control.test.ts - slow and freeze skills are kept for self-defence

The skills are read as the MCP reads them: skilldata rows whose effect
tags freeze or slow with no damage. The hunt runs against a scripted
catalogue and scripted monsters. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HeadlessClient, TrackedEntity } from "../src/client";
import { controlSkillKind, loadNames } from "../src/names";
import { ChatGuard } from "../src/policy";
import { Runtime, type HuntPlan } from "../src/runtime";
import type { HuntState } from "../src/runtime-shared";

const ATTACK = 0x617474, FREEZE = 0x667a, SLOW = 0x6662;
const PALM = 10, ARREST = 96, FIELD = 103, IMBUE_ATTACK = 200;

/*
================
skillRow

A skilldata row: service, id, ..., and the effect tags from column 69.
================
*/
function skillRow( id: number, tags: readonly number[] ): string {
	const row = new Array<string>( 90 ).fill( "0" );
	row[0] = "1";
	row[1] = String( id );
	tags.forEach( ( tag, i ) => row[69 + i * 3] = String( tag ) );
	return row.join( "\t" );
}

const textdata = mkdtempSync( path.join( os.tmpdir(), "sro-control-" ) );
writeFileSync(
	path.join( textdata, "skilldata_5000.txt" ),
	[
		skillRow( PALM, [ ATTACK ] ),
		skillRow( ARREST, [ SLOW ] ),
		skillRow( FIELD, [ FREEZE, SLOW ] ),
		// Damage that also slows is an attack.
		skillRow( IMBUE_ATTACK, [ ATTACK, SLOW ] )
	].join( "\r\n" )
);
loadNames( textdata, "en" );

/*
================
fixture

A character that learned an attack, a targeted slow, a freeze around
itself and an attack that also slows.
================
*/
function fixture() {
	const sent: { skillId?: number; gid?: number; }[] = [];
	const row = ( id: number, extra: Record<string, unknown> = {} ) => ({
		id,
		group: id,
		level: 1,
		name: `SKILL_${id}`,
		trainable: true,
		targetRequired: true,
		spCost: 1,
		cooldownMs: 0,
		...extra
	});
	const gameplay = {
		skills: [ PALM, ARREST, FIELD, IMBUE_ATTACK ],
		skillCatalog: [ row( PALM ), row( ARREST ), row( FIELD, { targetRequired: false } ), row( IMBUE_ATTACK ) ],
		skillCooldowns: [],
		inventory: [],
		casts: [] as { caster: number; target: number; }[],
		vitals: [] as { gid: number; abnormal: number; }[]
	};
	const client = {
		gameplay,
		simTimeMs: 0,
		lastEventSeq: () => 0,
		note: () => 0,
		localGid: () => 1,
		localVitals: () => ({ mp: 100 }),
		command: ( c: { skillId?: number; gid?: number; } ) => (c.skillId && sent.push( c ), 1)
	};
	const rt = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: null,
		character: "Tester"
	} );
	return { rt, gameplay, sent };
}

const monster = ( extra: Partial<TrackedEntity> ) =>
	({ gid: 5, kind: "monster", name: "Mangyang", level: 20, hp: 100, ...extra }) as TrackedEntity;
const hunt = () => ({ lastCastAt: 0, lastAttackAt: 0 }) as unknown as HuntState;

test("a skill that only slows or freezes is a control skill; one that also hurts is not", () => {
	assert.equal( controlSkillKind( ARREST ), "slow" );
	assert.equal( controlSkillKind( FIELD ), "freeze" );
	assert.equal( controlSkillKind( PALM ), undefined );
	assert.equal( controlSkillKind( IMBUE_ATTACK ), undefined );
});

test("training never casts a control skill, named in the plan or not", () => {
	const { rt } = fixture();
	const plan = { skills: [], buffs: [] } as unknown as HuntPlan;
	assert.deepEqual( [ ...rt.attackSkills( plan ) ].sort( ( a, b ) => a - b ), [ PALM, IMBUE_ATTACK ] );
	assert.deepEqual( rt.attackSkills( { ...plan, skills: [ ARREST, PALM ] } ), [ PALM ] );
	assert.deepEqual( rt.usableBuffs( { ...plan, buffs: [ FIELD ] } ), [] );
});

test("a control skill is cast only at a strong opponent that is striking", () => {
	const { rt, gameplay, sent } = fixture();
	const strike = () => gameplay.casts = [ { caster: 5, target: 1 } ];
	// An ordinary monster striking: no.
	strike();
	assert.equal( rt.controlTick( hunt(), monster( {} ), 20, 100000 ), false );
	// A champion that is not striking: no.
	gameplay.casts = [];
	assert.equal( rt.controlTick( hunt(), monster( { rank: "champion" } ), 20, 100000 ), false );
	assert.equal( sent.length, 0 );
	// A champion striking: the freeze first, around the character itself.
	strike();
	const h = hunt();
	assert.equal( rt.controlTick( h, monster( { rank: "champion" } ), 20, 100000 ), true );
	assert.equal( sent[0]!.skillId, FIELD );
	assert.equal( sent[0]!.gid, undefined );
	// Not again at once, while the effect has yet to show.
	assert.equal( rt.controlTick( h, monster( { rank: "champion" } ), 20, 101000 ), false );
	assert.equal( sent.length, 1 );
});

test("a monster far above counts as strong, and one already slowed is left to the attacks", () => {
	const { rt, gameplay, sent } = fixture();
	gameplay.casts = [ { caster: 5, target: 1 } ];
	gameplay.skills = [ PALM, ARREST ];
	const strong = monster( { level: 25 } );
	// Frostbite (bit 1) is on it already.
	gameplay.vitals = [ { gid: 5, abnormal: 2 } ];
	assert.equal( rt.controlTick( hunt(), strong, 20, 100000 ), false );
	gameplay.vitals = [ { gid: 5, abnormal: 0 } ];
	assert.equal( rt.controlTick( hunt(), strong, 20, 100000 ), true );
	assert.deepEqual( sent.map( c => [ c.skillId, c.gid ] ), [ [ ARREST, 5 ] ] );
});
