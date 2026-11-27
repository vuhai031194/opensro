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
	huntAreas,
	MASTERY,
	parseAtlas,
	planBuild,
	statSplit,
	type AtlasEntry,
	type HuntSkips,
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

test("An area with a monster just above the window beside it is left out", () => {
	const atlas: AtlasEntry[] = [
		species( 1, 5, ring( 6100, 1000, 8 ) ),
		species( 9, 10, ring( 6100, 1000, 2 ) )
	];
	assert.equal( huntAreas( atlas, { level: 5, from: { x: 6000, y: 1000, dungeon: false } } ).length, 0 );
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
	// at 5 (20 SP) and the buff at 6 (30 SP). 100 - 10 - 20 - 10 - 30 = 30 SP for Fire: 0 -> 1 free, then
	// 1 -> 4 at 10 each.
	assert.deepEqual( masteries.map( s => s.kind === "mastery" ? `${s.id}:${s.toLevel}` : "" ), [
		`${MASTERY.bicheon}:5`,
		`${MASTERY.bicheon}:6`,
		`${MASTERY.fire}:1`,
		`${MASTERY.fire}:2`,
		`${MASTERY.fire}:3`,
		`${MASTERY.fire}:4`
	] );
	const order = steps.slice( 1 ).map( s =>
		s.kind === "skill" ? `skill:${s.id}` : s.kind === "mastery" ? `${s.id}:${s.toLevel}` : ""
	);
	assert.deepEqual( order.slice( 0, 4 ), [ `${MASTERY.bicheon}:5`, "skill:10", `${MASTERY.bicheon}:6`, "skill:11" ] );
	// The Pacheon skill (outside the build) and the one needing Bicheon 9 never appear.
	assert.ok( !order.includes( "skill:12" ) && !order.includes( "skill:13" ) );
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
	// 6 - 4 = 2 SP left for levels: Force 4 -> 5, then Cold 1 -> 2.
	assert.deepEqual( steps.slice( 2 ).map( s => s.kind === "mastery" ? `${s.id}:${s.toLevel}` : s.kind ), [
		`${MASTERY.force}:5`,
		`${MASTERY.cold}:2`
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
		[
			`${MASTERY.heuksal}:7`,
			"skill:21",
			`${MASTERY.lightning}:6`,
			`${MASTERY.lightning}:7`
		]
	);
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
		{ level: 9, skillPoints: 1000, statPoints: 0, masteries: [ { id: MASTERY.force, level: 3 } ] },
		[],
		( _id, now ) => now >= 5 ? { cost: 1, reason: "total mastery cap" } : { cost: 1 }
	);
	assert.deepEqual( capped.map( s => s.kind === "mastery" ? s.toLevel : 0 ), [ 4, 5 ] );
});
