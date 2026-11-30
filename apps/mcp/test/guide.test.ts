/*
===========================================================================

guide.test.ts - the knowledge tools' pure parts: the spawn atlas, hunting
areas and the build planner. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { fromWorld } from "../src/geo";
import {
	buildWait,
	forecastBuild,
	masteryCap,
	masteryLimit,
	huntAreas,
	levelSkillPoints,
	lineGeneration,
	MASTERY,
	parseAtlas,
	planBuild,
	speedLine,
	statSplit,
	type AtlasEntry,
	type CatalogueRow,
	type HuntSkips,
	type LevelEconomy,
	type SkillRowView
} from "../src/guide";

function at( x: number, y: number ) {
	const w = fromWorld( x, y, 0 );
	return { regionId: w.regionId, x: w.x, z: w.z };
}

function species( refObjId: number, level: number, points: { x: number; y: number; }[] ) {
	return { refObjId, name: `mob${refObjId}`, nameKey: "", level, points: points.map( p => at( p.x, p.y ) ) };
}

// ============================================================================
// atlas

test("The atlas parser takes the published format and drops dungeon and broken points", () => {
	const atlas = parseAtlas( {
		format: "sro-hunting-guide",
		version: 1,
		rows: [
			species( 1, 5, [ { x: 6000, y: 1000 } ] ),
			{ refObjId: 2, level: 7, points: [ { regionId: 0x8000 | 12, x: 10, z: 10 } ] },
			{ refObjId: "x", level: 3, points: [] },
			{ refObjId: 3, level: 4, points: [ { regionId: 100, x: "a", z: 2 } ] }
		]
	} );
	assert.equal( atlas.length, 1 );
	assert.equal( atlas[0].refObjId, 1 );
	assert.throws( () => parseAtlas( { format: "other", version: 1, rows: [] } ) );
	assert.throws( () => parseAtlas( null ) );
});

// ============================================================================
// hunting areas

const ring = ( cx: number, cy: number, n: number ) =>
	Array.from( { length: n }, ( _, i ) => ({ x: cx + 10 * Math.cos( i ), y: cy + 10 * Math.sin( i ) }) );

test("Hunting areas keep the level window, rank dense and near areas first", () => {
	const atlas: AtlasEntry[] = [
		species( 1, 5, ring( 6100, 1000, 8 ) ), // near, dense, in window
		species( 2, 6, ring( 6900, 1000, 12 ) ), // farther, denser
		species( 3, 20, ring( 6400, 1400, 10 ) ), // far too strong alone: no area
		species( 4, 1, ring( 6050, 950, 10 ) ) // below the window
	];
	const areas = huntAreas( atlas, { level: 5, from: { x: 6000, y: 1000, dungeon: false } } );
	assert.equal( areas.length, 2 );
	assert.deepEqual( areas.map( a => a.species[0].refObjId ).sort(), [ 1, 2 ] );
	assert.ok( areas.every( a => a.minLevel >= 2 && a.maxLevel <= 7 ) );
	assert.ok( areas[0].radius >= 30 && areas[0].radius <= 120 );
});

test("Stronger nests drop an area only when they are a fair share of it; a few lower its score", () => {
	// Playtest, 2026-11-30: any one stronger nest beside a field dropped it, and at level 33-43
	// nothing near three towns was left.
	const from = { x: 6000, y: 1000, dungeon: false };
	const field = species( 1, 5, ring( 6100, 1000, 8 ) );
	const alone = huntAreas( [ field ], { level: 5, from } );
	const two = huntAreas( [ field, species( 9, 10, ring( 6100, 1000, 2 ) ) ], { level: 5, from } );
	assert.equal( two.length, 1 );
	assert.ok( two[0]!.score < alone[0]!.score );
	assert.equal( huntAreas( [ field, species( 9, 10, ring( 6100, 1000, 4 ) ) ], { level: 5, from } ).length, 0 );
	// Monsters a level or two past the window are no threat at all.
	const near = huntAreas( [ field, species( 9, 7, ring( 6100, 1000, 6 ) ) ], { level: 5, from } );
	assert.equal( near.length, 1 );
});

test("Spawn points a grid would split still make one area", () => {
	// Nests 60-70 units apart astride a 100-unit square's edge (x = 6200).
	const atlas: AtlasEntry[] = [
		species( 1, 5, [ { x: 6175, y: 1000 }, { x: 6235, y: 1000 }, { x: 6205, y: 1060 } ] )
	];
	const areas = huntAreas( atlas, { level: 5, from: { x: 6000, y: 1000, dungeon: false } } );
	assert.equal( areas.length, 1 );
	assert.equal( areas[0].anchors, 3 );
});

test("A lone spawn point makes no area, and stronger monsters well outside the radius do not drop one", () => {
	const atlas: AtlasEntry[] = [
		species( 1, 5, [ { x: 6100, y: 1000 }, { x: 6150, y: 1000 } ] ),
		species( 2, 5, [ { x: 7000, y: 1000 } ] ),
		species( 9, 10, [ { x: 6400, y: 1000 } ] )
	];
	const skipped: HuntSkips = { stronger: 0, sparse: 0, far: 0 };
	const areas = huntAreas( atlas, { level: 5, from: { x: 6000, y: 1000, dungeon: false } }, skipped );
	assert.equal( areas.length, 1 );
	assert.deepEqual( skipped, { stronger: 0, sparse: 1, far: 0 } );
});

test("The walk to the nearest Herbalist outranks an equally near area far from one", () => {
	// Two equal nests, both 400 units from the character; only one has a Herbalist beside it.
	const atlas: AtlasEntry[] = [
		species( 1, 5, ring( 6400, 1000, 8 ) ),
		species( 2, 5, ring( 5600, 1000, 8 ) )
	];
	const from = { x: 6000, y: 1000, dungeon: false };
	const supply = [ { x: 6450, y: 1000, dungeon: false } ];
	const areas = huntAreas( atlas, { level: 5, from, supply } );
	assert.equal( areas[0].species[0].refObjId, 1 );
	// The ring's centre sits a few units off its nominal point.
	assert.ok( Math.abs( (areas[0].supplyDistance ?? -1) - 50 ) < 10 );
	assert.ok( areas[0].score > areas[1].score );
	// Without supply points neither is preferred for it, and no distance is given.
	assert.equal( huntAreas( atlas, { level: 5, from } )[0].supplyDistance, undefined );
});

test("A distance limit drops far areas", () => {
	const atlas: AtlasEntry[] = [ species( 1, 5, ring( 9000, 1000, 8 ) ) ];
	const from = { x: 6000, y: 1000, dungeon: false };
	assert.equal( huntAreas( atlas, { level: 5, from, maxDistance: 500 } ).length, 0 );
	assert.equal( huntAreas( atlas, { level: 5, from } ).length, 1 );
});

// ============================================================================
// builds

test("Stat styles split points", () => {
	assert.deepEqual( statSplit( "str", 3 ), { str: 3, int: 0 } );
	assert.deepEqual( statSplit( "int", 3 ), { str: 0, int: 3 } );
	assert.deepEqual( statSplit( "hybrid", 3 ), { str: 2, int: 1 } );
	assert.deepEqual( statSplit( "str", 0 ), { str: 0, int: 0 } );
});

function row(
	id: number,
	mastery: number,
	need: number,
	spCost: number,
	kind: "attack" | "buff" | "passive",
	level = 1
): SkillRowView {
	return {
		id,
		name: `S${id}`,
		level,
		spCost,
		trainable: true,
		passive: kind === "passive",
		targetRequired: kind === "attack",
		targetSelf: false,
		masteries: [ { ID: mastery, Level: need } ]
	};
}

test("The build plan spends stats, then the first mastery, then skills of the build only", () => {
	const build = { key: "bicheon", masteries: [ MASTERY.bicheon, MASTERY.fire ], stats: "str" as const };
	const steps = planBuild(
		build,
		{
			level: 6,
			skillPoints: 100,
			statPoints: 3,
			masteries: [ { id: MASTERY.bicheon, level: 4 }, { id: MASTERY.fire, level: 0 }, {
				id: MASTERY.pacheon,
				level: 0
			} ]
		},
		[
			row( 10, MASTERY.bicheon, 5, 20, "attack" ),
			row( 11, MASTERY.bicheon, 6, 30, "buff" ),
			row( 12, MASTERY.pacheon, 1, 5, "attack" ), // outside the build
			row( 13, MASTERY.bicheon, 9, 5, "attack" ) // mastery too low even after the plan
		],
		( _id, levelNow ) => ({ cost: levelNow === 0 ? 0 : 10 })
	);
	assert.deepEqual( steps[0], { kind: "stat", stat: "str", points: 3 } );
	const masteries = steps.filter( s => s.kind === "mastery" );
	// Bicheon 4 -> 6 (the character level) first, learning each line a raise opens on the way: the attack
	// at 5 (20 SP) and the buff at 6 (30 SP). The 30 SP left stay: Fire opens nothing the build would learn,
	// and a secondary mastery raised for nothing buys neither EXP nor SP (the server's gap counts the
	// highest mastery only).
	assert.deepEqual( masteries.map( s => s.kind === "mastery" ? `${s.id}:${s.toLevel}` : "" ), [
		`${MASTERY.bicheon}:5`,
		`${MASTERY.bicheon}:6`
	] );
	const order = steps.slice( 1 ).map( s =>
		s.kind === "skill" ? `skill:${s.id}` : s.kind === "mastery" ? `${s.id}:${s.toLevel}` : ""
	);
	assert.deepEqual( order.slice( 0, 4 ), [ `${MASTERY.bicheon}:5`, "skill:10", `${MASTERY.bicheon}:6`, "skill:11" ] );
	// The Pacheon skill (outside the build) and the one needing Bicheon 9 never appear.
	assert.ok( !order.includes( "skill:12" ) && !order.includes( "skill:13" ) );
});

test("A full-INT build takes Ghost Walk and leaves its last mastery at 88", () => {
	const masteries = [ MASTERY.pacheon, MASTERY.fire, MASTERY.cold ];
	const build = { key: "custom", masteries, stats: "int" as const };
	const walk: SkillRowView = { ...row( 114, MASTERY.lightning, 32, 400, "buff" ), groundTarget: true };
	const state = {
		level: 66,
		skillPoints: 100000,
		statPoints: 0,
		masteries: [ ...masteries.map( id => ({ id, level: 59 }) ), { id: MASTERY.lightning, level: 12 } ]
	};
	const plan = ( b: typeof build | { key: string; masteries: number[]; stats: "str"; } ) =>
		planBuild( b, state, [ walk ], () => ({ cost: 100 }) );
	const steps = plan( build );
	assert.deepEqual( steps.at( -1 ), { kind: "skill", id: 114, cost: 400, what: "buff" } );
	assert.equal( steps.filter( s => s.kind === "mastery" && s.id === MASTERY.lightning ).length, 20 );
	assert.equal( plan( { ...build, stats: "str" } ).length, 0 );
	assert.deepEqual( masteries.map( id => Math.min( 90, masteryLimit( build, id ) ) ), [ 90, 90, 88 ] );
});

test("New skill lines are learned before mastery levels, the first mastery's first", () => {
	// The playtest case: a level-5 Force with 6 SP spent it all on levels and a Cold buff, no heal.
	const build = { key: "force", masteries: [ MASTERY.force, MASTERY.cold ], stats: "int" as const };
	const steps = planBuild(
		build,
		{
			level: 5,
			skillPoints: 6,
			statPoints: 0,
			masteries: [ { id: MASTERY.force, level: 4 }, { id: MASTERY.cold, level: 1 } ]
		},
		[
			row( 143, MASTERY.force, 4, 2, "attack" ), // the heal: a new Force line, open now
			row( 90, MASTERY.cold, 1, 2, "buff" ) // a Cold buff: second mastery, after the levels
		],
		() => ({ cost: 1 })
	);
	assert.deepEqual( steps[0], { kind: "skill", id: 143, cost: 2, what: "attack" } );
	assert.deepEqual( steps[1], { kind: "skill", id: 90, cost: 2, what: "buff" } );
	// 6 - 4 = 2 SP left: Force 4 -> 5 (the first mastery to the level); the last SP is the reserve for
	// Force's next level, and Cold opens nothing, so it stays.
	assert.deepEqual( steps.slice( 2 ).map( s => s.kind === "mastery" ? `${s.id}:${s.toLevel}` : s.kind ), [
		`${MASTERY.force}:5`
	] );
});

test("A skill line opened by the plan's own mastery raise is learned before the next raise", () => {
	// The playtest case: a level-7 Heuksal raised its masteries and could not afford the line a raise opened.
	const build = { key: "heuksal", masteries: [ MASTERY.heuksal, MASTERY.lightning ], stats: "str" as const };
	const steps = planBuild(
		build,
		{
			level: 7,
			skillPoints: 8,
			statPoints: 0,
			masteries: [ { id: MASTERY.heuksal, level: 6 }, { id: MASTERY.lightning, level: 5 } ]
		},
		[ row( 21, MASTERY.heuksal, 7, 5, "attack" ) ], // opens at Heuksal 7
		() => ({ cost: 1 })
	);
	assert.deepEqual(
		steps.map( s => s.kind === "skill" ? `skill:${s.id}` : s.kind === "mastery" ? `${s.id}:${s.toLevel}` : "" ),
		[ `${MASTERY.heuksal}:7`, "skill:21" ]
	);
});

test("A secondary mastery rises only as far as the row it opens, above the reserve", () => {
	const build = { key: "bicheon", masteries: [ MASTERY.bicheon, MASTERY.fire ], stats: "str" as const };
	const steps = planBuild(
		build,
		{
			// Level 14 holds every mastery at 9 (the owner's gap of 5).
			level: 14,
			skillPoints: 50,
			statPoints: 0,
			masteries: [ { id: MASTERY.bicheon, level: 9 }, { id: MASTERY.fire, level: 5 } ]
		},
		[
			row( 31, MASTERY.fire, 7, 5, "buff", 2 ), // the imbue's next tier, at Fire 7
			row( 32, MASTERY.fire, 9, 5, "buff", 2 ), // a tier at Fire 9: dearer by two more levels
			row( 33, MASTERY.fire, 5, 3, "passive" )
		],
		() => ({ cost: 4 })
	);
	// The reserve is Bicheon's next level (4). Fire 5 -> 7 (8) and the tier (5) fit: 50 - 13 = 37. Then
	// the Fire 9 tier (8 + 5) fits too: 24. The passive last: 21, still above the reserve.
	assert.deepEqual(
		steps.map( s => s.kind === "skill" ? `skill:${s.id}` : s.kind === "mastery" ? `${s.id}:${s.toLevel}` : "" ),
		[
			`${MASTERY.fire}:6`,
			`${MASTERY.fire}:7`,
			"skill:31",
			`${MASTERY.fire}:8`,
			`${MASTERY.fire}:9`,
			"skill:32",
			"skill:33"
		]
	);
	// With little SP the reserve holds: an upgrade that would eat into it waits.
	const short = planBuild(
		build,
		{
			level: 14,
			skillPoints: 10,
			statPoints: 0,
			masteries: [ { id: MASTERY.bicheon, level: 9 }, { id: MASTERY.fire, level: 7 } ]
		},
		[ row( 31, MASTERY.fire, 7, 8, "buff", 2 ) ],
		() => ({ cost: 4 })
	);
	assert.equal( short.length, 0 );
});

test("The build plan never raises a mastery past the character level or the caller's rule", () => {
	const build = { key: "custom", masteries: [ MASTERY.force ], stats: "int" as const };
	const steps = planBuild(
		build,
		{ level: 3, skillPoints: 1000, statPoints: 0, masteries: [ { id: MASTERY.force, level: 3 } ] },
		[],
		() => ({ cost: 1 })
	);
	assert.equal( steps.length, 0 );
	const capped = planBuild(
		build,
		{ level: 8, skillPoints: 1000, statPoints: 0, masteries: [ { id: MASTERY.force, level: 3 } ] },
		[],
		( _id, now ) => now >= 5 ? { cost: 1, reason: "total mastery cap" } : { cost: 1 }
	);
	assert.deepEqual( capped.map( s => s.kind === "mastery" ? s.toLevel : 0 ), [ 4, 5 ] );
});

test("Masteries trail by 5 below level 64 and by 7 from there (owner's schedule)", () => {
	assert.equal( masteryCap( 8 ), 8 );
	assert.equal( masteryCap( 9 ), 8 );
	assert.equal( masteryCap( 13 ), 8 );
	assert.equal( masteryCap( 20 ), 15 );
	assert.equal( masteryCap( 63 ), 58 );
	assert.equal( masteryCap( 64 ), 58, "a raise already allowed stays allowed" );
	assert.equal( masteryCap( 66 ), 59 );
	assert.equal( masteryCap( 90 ), 83 );
	assert.equal( masteryCap( 40, 7 ), 33, "a build's own gap holds throughout" );
	assert.equal( masteryCap( 10, 7 ), 8 );
});

test("A pile of spare SP raises the other masteries to the cap", () => {
	const build = { key: "pacheon", masteries: [ MASTERY.pacheon, MASTERY.fire ], stats: "str" as const };
	const state = {
		level: 23,
		skillPoints: 1100,
		statPoints: 0,
		masteries: [ { id: MASTERY.pacheon, level: 19 }, { id: MASTERY.fire, level: 14 } ]
	};
	const rule = () => ({ cost: 40 });
	assert.deepEqual( planBuild( build, state, [], rule ), [
		{ kind: "mastery", id: MASTERY.fire, toLevel: 15, cost: 40 },
		{ kind: "mastery", id: MASTERY.fire, toLevel: 16, cost: 40 }
	] );
	assert.deepEqual( planBuild( build, { ...state, skillPoints: 900 }, [], rule ), [], "not spare" );
});

test("A mastery the gap holds keeps no SP back, and the plan says what the SP waits for", () => {
	// The playtest case: level 19, Pacheon 18 (raised before the gap rule), 41 SP. The reserve held 41 SP for
	// Pacheon 19, which the gap allows only at level 24, so the 41-SP upgrade waited forever.
	const build = { key: "pacheon", masteries: [ MASTERY.pacheon, MASTERY.fire ], stats: "str" as const };
	const state = {
		level: 19,
		skillPoints: 41,
		statPoints: 0,
		masteries: [ { id: MASTERY.pacheon, level: 18 }, { id: MASTERY.fire, level: 5 } ]
	};
	const upgrade = row( 50, MASTERY.pacheon, 18, 41, "attack", 3 );
	const rule = () => ({ cost: 41 });
	assert.deepEqual( planBuild( build, state, [ upgrade ], rule ), [ {
		kind: "skill",
		id: 50,
		cost: 41,
		what: "attack"
	} ] );
	// With 15 SP nothing fits: the wait names the upgrade and Pacheon 19 at level 24.
	const poor = { ...state, skillPoints: 15 };
	assert.deepEqual( planBuild( build, poor, [ upgrade ], rule ), [] );
	assert.deepEqual( buildWait( build, poor, [ upgrade ], rule ), {
		next: { skill: { id: 50, what: "attack" }, cost: 41 },
		held: { id: MASTERY.pacheon, toLevel: 19, fromLevel: 24 }
	} );
	// Under the cap the raises up to it are the wait (level 30: Pacheon 25, 7 x 41 SP), nothing is held.
	const under = { ...poor, level: 30 };
	assert.deepEqual( buildWait( build, under, [], rule ), {
		next: { mastery: { id: MASTERY.pacheon, toLevel: 25 }, cost: 287 }
	} );
});

// ============================================================================
// SP forecast

test("A level's SP follows the server's formula, and a gap trades EXP for SP", () => {
	const e: LevelEconomy = { expRequired: 23500, masteryCost: 9, monsterExpBasis: 235 };
	// 23500 * 100 / 235 / 400 = 25 SP at no gap.
	assert.equal( levelSkillPoints( e, 0 ), 25 );
	// Gap 2: skill EXP x1.2 per kill, EXP x0.8, so 1.5x the SP over the level.
	assert.ok( Math.abs( levelSkillPoints( e, 2 ) - 37.5 ) < 1e-9 );
	assert.equal( levelSkillPoints( e, 0, 2 ), 50 );
});

test("Only the build's own element imbue is learned", () => {
	const build = { key: "pacheon", masteries: [ MASTERY.pacheon, MASTERY.fire, MASTERY.cold ], stats: "str" as const };
	const imbue = ( id: number, mastery: number ): SkillRowView => ({
		id,
		name: mastery === MASTERY.fire ? "SKILL_CH_FIRE_GIGONGTA_A_01" : "SKILL_CH_COLD_GIGONGTA_A_01",
		level: 1,
		spCost: 2,
		trainable: true,
		passive: false,
		targetRequired: false,
		masteries: [ { ID: mastery, Level: 5 } ]
	});
	const steps = planBuild(
		build,
		{
			level: 6,
			skillPoints: 20,
			statPoints: 0,
			masteries: [ { id: MASTERY.pacheon, level: 6 }, { id: MASTERY.fire, level: 5 }, {
				id: MASTERY.cold,
				level: 5
			} ]
		},
		[ imbue( 1, MASTERY.cold ), imbue( 2, MASTERY.fire ) ],
		() => ({ cost: 3 })
	);
	assert.deepEqual( steps.filter( s => s.kind === "skill" ).map( s => s.kind === "skill" ? s.id : 0 ), [ 2 ] );
});

test("The forecast replays the plan level by level and shows what waits", () => {
	const build = { key: "bicheon", masteries: [ MASTERY.bicheon ], stats: "str" as const };
	// A flat economy: every level pays 10 SP and a mastery level costs 5.
	const economy = ( level: number ): LevelEconomy | undefined =>
		level <= 20 ? { expRequired: 4000, masteryCost: 5, monsterExpBasis: 100 } : undefined;
	const tier = ( id: number, level: number, need: number, sp: number ): CatalogueRow => ({
		id,
		name: `T${id}`,
		group: 7,
		level,
		spCost: sp,
		trainable: true,
		passive: false,
		targetRequired: true,
		masteries: [ { ID: MASTERY.bicheon, Level: need } ]
	});
	const catalogue = [ tier( 1, 1, 5, 3 ), tier( 2, 2, 7, 4 ), tier( 3, 3, 8, 30 ) ];
	const f = forecastBuild( {
		build,
		level: 5,
		skillPoints: 8,
		masteries: [ { id: MASTERY.bicheon, level: 4 } ],
		learned: [],
		catalogue,
		economy,
		// Levels 5-8: from level 9 the owner's gap holds the masteries back.
		levels: 4
	} );
	assert.equal( f.steps.length, 4 );
	// Level 5: Bicheon 4 -> 5 (5 SP), then the first tier (3 SP).
	assert.deepEqual( f.steps[0].bought, [ 1 ] );
	assert.equal( f.steps[0].firstMastery, 5 );
	// The tier at 7 needs the tier at 5 learned first; the 30-SP tier at 8 waits for the SP to build up.
	assert.ok( f.steps.some( s => s.bought.includes( 2 ) ) );
	const at8 = f.steps.find( s => s.level === 8 );
	assert.ok( at8 && at8.waitingRows.includes( 3 ) );
	assert.deepEqual( f.gapLevels, [] );
	// Holding a gap of 2 keeps Bicheon two behind and pays more SP a level.
	const held = forecastBuild( {
		build,
		level: 5,
		skillPoints: 8,
		masteries: [ { id: MASTERY.bicheon, level: 4 } ],
		learned: [],
		catalogue,
		economy,
		levels: 4,
		holdGap: 2
	} );
	assert.equal( held.steps[3].firstMastery, held.steps[3].level - 2 );
	assert.ok( held.steps[3].income > f.steps[3].income );
});

test("Skill line generations are read from codenames", () => {
	assert.deepEqual( lineGeneration( "SKILL_CH_BOW_CRITICAL_A_02" ), {
		family: "SKILL_CH_BOW_CRITICAL",
		letter: "A"
	} );
	assert.deepEqual( lineGeneration( "SKILL_CH_SWORD_CHAIN_B_3S_01" ), {
		family: "SKILL_CH_SWORD_CHAIN",
		letter: "B"
	} );
	assert.deepEqual( lineGeneration( "SKILL_CH_SWORD_SMASH_C2_04" ), { family: "SKILL_CH_SWORD_SMASH", letter: "C" } );
	assert.equal( lineGeneration( "SKILL_CH_BOW_PASSIVE_01" ), undefined );
	assert.equal( lineGeneration( "S10" ), undefined );
});

test("An older generation's tiers wait once a newer generation of the line is open", () => {
	const build = { key: "pacheon", masteries: [ MASTERY.pacheon ], stats: "str" as const };
	const tierRow = ( id: number, name: string, level: number, need: number ): SkillRowView => ({
		id,
		name,
		level,
		spCost: 10,
		trainable: true,
		passive: false,
		targetRequired: true,
		masteries: [ { ID: MASTERY.pacheon, Level: need } ]
	});
	const steps = planBuild(
		build,
		{ level: 27, skillPoints: 100, statPoints: 0, masteries: [ { id: MASTERY.pacheon, level: 27 } ] },
		[
			tierRow( 1, "SKILL_CH_BOW_CRITICAL_A_09", 9, 25 ), // the old generation's next tier
			tierRow( 2, "SKILL_CH_BOW_CRITICAL_B_01", 1, 27 ) // the new generation, open at 27
		],
		() => ({ cost: 1 })
	);
	assert.deepEqual( steps.filter( s => s.kind === "skill" ).map( s => s.kind === "skill" ? s.id : 0 ), [ 2 ] );
});

test("The speed line comes before upgrades, and the SP is saved for it", () => {
	// The playtest case: a level-19 archer, Pacheon held at 18, every SP going to upgrades and no speed skill.
	const build = { key: "pacheon", masteries: [ MASTERY.pacheon, MASTERY.fire ], stats: "str" as const };
	const ghostWalk: SkillRowView = {
		id: 113,
		name: "SKILL_CH_LIGHTNING_GYEONGGONG_A_01",
		level: 1,
		spCost: 5,
		trainable: true,
		passive: false,
		targetRequired: false,
		speedBuff: { active: false },
		masteries: [ { ID: MASTERY.lightning, Level: 12 } ]
	};
	const rows = [ row( 50, MASTERY.pacheon, 18, 20, "attack", 3 ), ghostWalk ];
	// Lightning 0 -> 12: the first level free, then 11 x 4 = 44 SP; the row 5 more: 49.
	const rule = ( _id: number, now: number ) => ({ cost: now === 0 ? 0 : 4 });
	const state = ( sp: number ) => ({
		level: 19,
		skillPoints: sp,
		statPoints: 0,
		masteries: [ { id: MASTERY.pacheon, level: 18 }, { id: MASTERY.fire, level: 5 } ]
	});
	const names = ( sp: number ) =>
		planBuild( build, state( sp ), rows, rule ).map( s =>
			s.kind === "skill" ? `skill:${s.id}` : s.kind === "mastery" ? `${s.id}:${s.toLevel}` : ""
		);
	// 60 SP: the speed line (49) first; the upgrade (20) no longer fits.
	const rich = names( 60 );
	assert.equal( rich.at( -1 ), "skill:113" );
	assert.equal( rich.filter( n => n.startsWith( `${MASTERY.lightning}:` ) ).length, 12 );
	assert.ok( !rich.includes( "skill:50" ) );
	// 30 SP: the speed line's price is kept back, so the upgrade waits too, and the wait names it.
	assert.deepEqual( names( 30 ), [] );
	assert.deepEqual( buildWait( build, state( 30 ), rows, rule ).next, {
		mastery: { id: MASTERY.lightning, toLevel: 12 },
		skill: { id: 113, what: "buff" },
		cost: 49
	} );
});

test("A Chinese build without Lightning raises it to the first speed row, and no further", () => {
	const speed = ( id: number, need: number ): SkillRowView => ({
		id,
		name: `SKILL_CH_LIGHTNING_GYEONGGONG_${need === 12 ? "A" : "C"}_01`,
		level: 1,
		spCost: 10,
		trainable: true,
		passive: false,
		targetRequired: false,
		speedBuff: { active: false },
		masteries: [ { ID: MASTERY.lightning, Level: need } ]
	});
	const rows = [ speed( 113, 12 ), speed( 115, 52 ) ];
	const plan = ( masteries: number[], level: number ) =>
		planBuild(
			{ key: "pacheon", masteries, stats: "str" as const },
			{
				level,
				skillPoints: 100000,
				statPoints: 0,
				masteries: masteries.map( ( id, i ) => ({ id, level: i === 0 ? level - 5 : 1 }) )
			},
			rows,
			() => ({ cost: 1 })
		);
	const bow = plan( [ MASTERY.pacheon, MASTERY.fire ], 60 );
	const lightning = bow.flatMap( s => s.kind === "mastery" && s.id === MASTERY.lightning ? [ s.toLevel ] : [] );
	assert.equal( lightning.at( -1 ), 12 );
	assert.deepEqual( bow.filter( s => s.kind === "skill" ).map( s => s.kind === "skill" ? s.id : 0 ), [ 113 ] );
	// The owner's gap holds it back: at level 16 Lightning 12 is out of reach (cap 9).
	assert.equal(
		plan( [ MASTERY.pacheon, MASTERY.fire ], 16 ).some( s => s.kind === "skill" && s.id === 113 ),
		false
	);
	// A Lightning build takes it as its own line; a European build never does.
	assert.equal(
		speedLine( { key: "nuker", masteries: [ MASTERY.heuksal, MASTERY.lightning ] } as never, rows[0] ),
		false
	);
	assert.equal( speedLine( { key: "warrior", masteries: [ MASTERY.warrior ] } as never, rows[0] ), false );
	assert.equal( speedLine( { key: "pacheon", masteries: [ MASTERY.pacheon ] } as never, rows[1] ), false );
});

test("A raise only spare SP would pay for is not what the SP waits for", () => {
	// Play, 2026-11-28: a level-11 build had nothing to buy and the tool said "Saving for: Cold to level 6,
	// SP 75 of 7", a raise the plan only makes from SPARE_SP of spare SP, so the SP never went there.
	const build = { key: "custom", masteries: [ MASTERY.pacheon, MASTERY.fire, MASTERY.cold ], stats: "int" as const };
	const state = {
		level: 11,
		skillPoints: 75,
		statPoints: 0,
		masteries: [ { id: MASTERY.pacheon, level: 8 }, { id: MASTERY.fire, level: 8 }, { id: MASTERY.cold, level: 0 } ]
	};
	const rows = [ row( 60, MASTERY.cold, 9, 4, "buff", 1 ) ];
	const rule = () => ({ cost: 1 });
	assert.deepEqual( planBuild( build, state, rows, rule ), [] );
	assert.deepEqual( buildWait( build, state, rows, rule ), {
		next: undefined,
		held: { id: MASTERY.pacheon, toLevel: 9, fromLevel: 14 }
	} );
});

test("A hybrid's ratio holds over many level-ups, three points at a time", () => {
	for ( const [toStr, toInt] of [ [ 1, 1 ], [ 2, 1 ], [ 1, 2 ] ] as const ) {
		let str = 0, int = 0;
		for ( let level = 1; level < 64; level++ ) {
			const split = statSplit( "hybrid", 3, str + int, [ toStr, toInt ] );
			assert.equal( split.str + split.int, 3 );
			str += split.str;
			int += split.int;
			assert.ok( Math.abs( str - (str + int) * toStr / (toStr + toInt) ) < 1, `${toStr}:${toInt} at ${level}` );
		}
	}
});
