/*
===========================================================================

quest-duty.test.ts - what the hunt's quest errands choose

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { QuestRecord } from "@/engine/contracts/gameplay";
import { distance, toWorld } from "../src/geo";
import {
	nextStage,
	questArea,
	questHunt,
	questPlan,
	type QuestFacts,
	type QuestWorld,
	reachablePlan,
	rewardPicks
} from "../src/quest-duty";
import { loadQuestCatalog, type QuestDef, QuestCatalog } from "../src/quests";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REGION = 25000;
const AT = ( x: number, z: number ) => toWorld( REGION, x, z );
const HERE = AT( 0, 0 );

// Monsters: 1 tigers level 10 near, 2 ghosts level 30, 3 bandits level 10 farther.
const FACTS: QuestFacts = {
	atlas: [
		{ refObjId: 1, name: "tiger", nameKey: "t", level: 10, points: [ { regionId: REGION, x: 100, z: 0 } ] },
		{ refObjId: 2, name: "ghost", nameKey: "g", level: 30, points: [ { regionId: REGION, x: 50, z: 0 } ] },
		{ refObjId: 3, name: "bandit", nameKey: "b", level: 10, points: [ { regionId: REGION, x: 900, z: 0 } ] }
	],
	refForCodename: code => ({ TIGER: 1, GHOST: 2, BANDIT: 3 })[code as "TIGER"],
	codenameForRef: ref => ref === 77 ? "NPC" : ref === 78 ? "ACROSS" : undefined,
	towns: [ AT( 0, 0 ) ],
	counting: r => r.contents.some( x => x.description.includes( "%d" ) ),
	npcAt: code => code === "FAR_NPC" ? AT( 90000, 0 ) : AT( 10, 10 )
};

function quest( id: number, over: Partial<QuestDef> ): QuestDef {
	return {
		id,
		codename: `Q${id}`,
		level: 10,
		country: 3,
		kind: 1,
		start: "NPC",
		end: "NPC",
		objectives: [ { kind: 2, kill: [ "TIGER" ], killCount: 10 } ],
		exp: 1000,
		sp: 0,
		gold: 0,
		...over
	};
}

const QUESTS = [
	quest( 1, {} ),
	quest( 2, { objectives: [ { kind: 2, kill: [ "GHOST" ], killCount: 5 } ] } ),
	quest( 3, { objectives: [ { kind: 2, kill: [ "BANDIT" ], killCount: 5, killRanks: [ 1 ] } ] } ),
	quest( 4, {
		objectives: [ {
			kind: 1,
			collect: "X",
			collectCount: 8,
			drop: { item: "X", monsters: [ "BANDIT" ], chance: 3 }
		} ]
	} ),
	quest( 5, { start: "NPC", end: "NPC", objectives: [ { kind: 0, end: "NPC" } ], exp: 500 } ),
	quest( 6, { end: "FAR_NPC", objectives: [ { kind: 4, handOver: "FAR_NPC" } ] } )
];

function world( over: Partial<QuestWorld> = {} ): QuestWorld {
	return {
		cat: new QuestCatalog( QUESTS ),
		facts: FACTS,
		who: { level: 10, country: 0, active: new Set(), completed: new Set() },
		records: [],
		from: HERE,
		center: AT( 5000, 0 ),
		skip: new Set(),
		inTown: true,
		...over
	};
}

function record( refId: number, kind: number, targetIds: number[] = [] ): QuestRecord {
	return {
		refId,
		u08: 0,
		u09: 0,
		flags: 0,
		contents: [ { tag: 1, kind, description: "d", objectiveSentinel: false, objectiveValues: [ 0 ] } ],
		targetIds
	};
}

test("New quests: reachable monsters and NPCs; champions and rare drops only in the hunting area", () => {
	const plan = questPlan( world(), true );
	assert.deepEqual( plan.take.map( q => q.id ).sort(), [ 1, 5 ], "the ghost is too strong, the far delivery out" );
	assert.equal( plan.area?.quest, "Q1" );
	// Hunting among the bandits: the champion and rare-drop quests join, without moving.
	const there = questPlan( world( { center: AT( 900, 0 ) } ), true );
	assert.ok( [ 3, 4 ].every( id => there.take.some( q => q.id === id ) ) );
	assert.equal( there.champion, true );
	assert.equal( there.area, undefined, "the hunt already covers a quest's monsters" );
});

test("Finished quests are handed in, a talk stage is visited, a running hunt quest moves the hunt", () => {
	const plan = questPlan(
		world( {
			records: [ record( 2, 2 ), record( 5, 1, [ 77 ] ), record( 1, 1 ) ],
			who: { level: 10, country: 0, active: new Set( [ 1, 2, 5 ] ), completed: new Set() }
		} ),
		false
	);
	assert.deepEqual( plan.handIn.map( r => r.refId ), [ 2 ] );
	assert.deepEqual( plan.visit.map( r => r.refId ), [ 5 ] );
	assert.deepEqual( plan.take, [] );
	assert.equal( plan.area?.quest, "Q1" );
	// A refused quest is left alone.
	const skipped = questPlan( world( { records: [ record( 2, 2 ) ], skip: new Set( [ 2 ] ) } ), false );
	assert.deepEqual( skipped.handIn, [] );
});

test("From the field no trip for an unpaid stage or a stage still counting", () => {
	const quests = [ quest( 5, { exp: 0, gold: 0, objectives: [ { kind: 0, end: "NPC" } ] } ), quest( 1, {} ) ];
	const w = world( { cat: new QuestCatalog( quests ), records: [ record( 5, 1, [ 77 ] ) ] } );
	assert.deepEqual( questPlan( w, false ).visit.map( r => r.refId ), [ 5 ] );
	assert.deepEqual( questPlan( { ...w, inTown: false }, false ).visit, [] );
	const counting = { ...record( 5, 1, [ 77 ] ) };
	counting.contents = [ { ...counting.contents[0]!, description: "Hunt 30 (%d)" } ];
	assert.deepEqual( questPlan( { ...w, records: [ counting ] }, false ).visit, [] );
});

test("An unpaid quest never moves the hunt", () => {
	const q = quest( 8, { exp: 0, gold: 0 } );
	const w = world( { cat: new QuestCatalog( [ q ] ), records: [ record( 8, 1 ) ] } );
	assert.equal( questPlan( w, false ).area, undefined );
	assert.equal( questPlan( { ...w, cat: new QuestCatalog( [ quest( 8, {} ) ] ) }, false ).area?.quest, "Q8" );
});

test("A collect quest filled by any monster is hunted, not visited", () => {
	const q = quest( 7, {
		objectives: [ { kind: 1, collect: "H", collectCount: 10, drop: { item: "H", any: true, chance: 5 } } ]
	} );
	const w = world( { cat: new QuestCatalog( [ q ] ) } );
	assert.deepEqual( questPlan( w, true ).take.map( t => t.id ), [ 7 ] );
	const running = questPlan( { ...w, records: [ record( 7, 1, [ 77 ] ) ] }, false );
	assert.deepEqual( running.visit, [] );
	assert.equal( running.area, undefined );
});

test("A lone NPC far from town is not visited for a new quest", () => {
	const facts: QuestFacts = { ...FACTS, npcAt: code => code === "ACROSS" ? AT( 20000, 0 ) : AT( 10, 10 ) };
	const quests = [ quest( 5, { start: "ACROSS", end: "ACROSS", objectives: [ { kind: 0, end: "ACROSS" } ] } ) ];
	assert.deepEqual( questPlan( world( { cat: new QuestCatalog( quests ), facts } ), true ).take, [] );
});

test("A running quest whose NPC no walk reaches is left out", async () => {
	// The NPC across the river is far from town and not walkable.
	const facts: QuestFacts = { ...FACTS, npcAt: code => code === "ACROSS" ? AT( -20000, 0 ) : AT( 10, 10 ) };
	const quests = [ quest( 5, { objectives: [ { kind: 0, end: "ACROSS" } ] } ), quest( 1, {} ) ];
	const { plan, unreached } = await reachablePlan(
		world( {
			cat: new QuestCatalog( quests ),
			facts,
			records: [ record( 5, 1, [ 78 ] ) ],
			who: { level: 10, country: 0, active: new Set( [ 5 ] ), completed: new Set() }
		} ),
		true,
		async () => false
	);
	assert.deepEqual( unreached, [ 5 ] );
	assert.deepEqual( plan.visit, [] );
	assert.deepEqual( plan.take.map( q => q.id ), [ 1 ], "town NPCs need no route check" );
});

test("A talk stage naming another town NPC is followed at once", () => {
	const quests = [ quest( 5, { objectives: [ { kind: 0, end: "NPC" } ] } ) ];
	const w = world( { cat: new QuestCatalog( quests ) } );
	const was = record( 5, 1, [ 99 ] ), now = record( 5, 1, [ 77 ] );
	assert.equal( nextStage( w, was, [ now ] ), now );
	assert.equal( nextStage( w, now, [ now ] ), undefined, "unchanged" );
	assert.equal( nextStage( w, was, [] ), undefined, "finished" );
	const filled = record( 5, 2, [ 77 ] );
	assert.equal( nextStage( w, now, [ filled ] ), filled, "the talk made the reward ready" );
	assert.equal( nextStage( w, filled, [ filled ] ), undefined, "asked once" );
});

test("A quest hunt moves the centre and takes champions only when asked", () => {
	const plan = { center: HERE, radius: 30, targets: [] as string[], ranks: [ "normal" ] };
	assert.deepEqual( questHunt( plan, AT( 5, 5 ), true ), {
		center: AT( 5, 5 ),
		radius: 80,
		targets: [],
		ranks: [ "normal", "champion" ]
	} );
	assert.deepEqual( questHunt( plan, undefined, false ), plan );
	for ( const chosen of [ { ...plan, targets: [ "Tiger" ] }, { ...plan, stay: true } ] ) {
		assert.deepEqual( questHunt( chosen, AT( 5, 5 ), false ), chosen, "a chosen hunt stays where it is" );
	}
});

test("The reward that fits comes first, then the most valuable", () => {
	const q = quest( 9, {
		selectionCount: 1,
		choices: [ [ { codename: "RICH", count: 1 }, { codename: "FITS", count: 1 } ] ]
	} );
	assert.equal( rewardPicks( quest( 8, {} ), () => true, () => 1 ), undefined );
	assert.deepEqual(
		rewardPicks( q, c => c === "FITS", c => c === "RICH" ? 999 : 1 ),
		[],
		"no reference ids without names loaded"
	);
});

test("The quest dump's base64 rank bytes are read as numbers", () => {
	const path = join( mkdtempSync( join( tmpdir(), "sro-quests-" ) ), "quests.json" );
	writeFileSync(
		path,
		JSON.stringify( [ quest( 3, { objectives: [ { kind: 2, kill: [ "TIGER" ], killRanks: "AQ==" as never } ] } ) ] )
	);
	assert.deepEqual( loadQuestCatalog( path ).byId.get( 3 )!.objectives[0]!.killRanks, [ 1 ] );
});

test("A quest's thin field gives way to the next of its monsters' fields, one not thin", () => {
	const atlas = [ {
		refObjId: 1,
		name: "tiger",
		nameKey: "t",
		level: 10,
		points: [ 100, 1500, 1900, 9000 ].map( x => ({ regionId: REGION, x, z: 0 }) )
	} ];
	const facts = { ...FACTS, atlas }, q = QUESTS[0]!;
	const near = questArea( facts, q, 10, HERE )!;
	assert.ok( distance( near, AT( 100, 0 ) ) < 1 );
	// 80 units of field and 80 of span round the thin one: the next two go together.
	const next = questArea( facts, q, 10, near, 0, [ near ] )!;
	assert.ok( distance( next, AT( 1900, 0 ) ) < 1, `${next.x}` );
	assert.equal( questArea( facts, q, 10, near, 0, [ near, next, AT( 9000, 0 ) ] ), undefined );
});
