/*
===========================================================================

hard-farm.test.ts - a field whose monsters take too many casts is left for
an easier one (hard-farm.ts, outgrown.ts, areas.ts). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { betterArea } from "../src/areas";
import { PLAIN_WINDOW, SUN_WINDOW } from "../src/farm";
import { toWorld } from "../src/geo";
import type { AtlasEntry } from "../src/guide";
import { EASY_WINDOW, hardPays, judgeHard, newHardFarm, tooHard } from "../src/hard-farm";
import type { KillHits } from "../src/int-farm";
import { areaOutgrown } from "../src/outgrown";
import type { FarmSpot } from "../src/spots";

const BOW = "ITEM_CH_BOW_08_A", BETTER_BOW = "ITEM_CH_BOW_09_A";
const REGION = 25000;
const AT = ( x: number ) => toWorld( REGION, x, 0 );

const kills = ( n: number, level: number, hits: number ): KillHits[] =>
	Array.from( { length: n }, () => ({ level, hits }) );

const spot = ( monsters: number, rate: number ): FarmSpot => ({
	x: 0,
	y: 0,
	radius: 60,
	level: 68,
	minutes: 10,
	kills: 100,
	deaths: 0,
	exp: rate * 10,
	levelSum: monsters * 100,
	levelKills: 100,
	seenAt: "2026-12-03T15:00:00.000Z"
});

function nest( refObjId: number, level: number, x: number ): AtlasEntry {
	return {
		refObjId,
		name: `m${refObjId}`,
		nameKey: `m${refObjId}`,
		level,
		points: [ { regionId: REGION, x, z: 0 }, { regionId: REGION, x: x + 100, z: 0 } ]
	};
}

test("Four casts a kill near the level: easier fields, until a new weapon or five levels", () => {
	const farm = newHardFarm();
	assert.equal( judgeHard( farm, kills( 35, 69, 4 ), 35, 68, BOW ), undefined, "too few to judge" );
	assert.match( judgeHard( farm, kills( 36, 69, 4 ), 36, 68, BOW )!, /take 4\.0 casts each/ );
	assert.equal( farm.easy, true );
	// The easier field's quick kills do not send it up again.
	assert.equal( judgeHard( farm, kills( 40, 66, 2 ), 76, 70, BOW ), undefined );
	assert.equal( farm.easy, true );
	assert.match( judgeHard( farm, kills( 40, 66, 2 ), 76, 70, BETTER_BOW )!, /^A new weapon/ );
	assert.equal( farm.easy, false );
	// The kills before it are not judged again.
	assert.equal( judgeHard( farm, kills( 40, 70, 6 ), 76, 70, BETTER_BOW ), undefined );
	assert.match( judgeHard( farm, kills( 36, 70, 6 ), 112, 70, BETTER_BOW )!, /6\.0 casts/ );
	assert.match( judgeHard( farm, [], 112, 75, BETTER_BOW )!, /^5 levels up/ );
});

test("Three casts a kill, or monsters far under the level, change nothing", () => {
	const farm = newHardFarm();
	assert.equal( judgeHard( farm, kills( 36, 68, 3 ), 36, 68, BOW ), undefined );
	assert.equal( judgeHard( farm, kills( 40, 60, 5 ), 76, 68, BOW ), undefined );
	assert.equal( farm.easy, false );
});

test("The easier window leaves a field above the level and keeps one up to four levels under", () => {
	assert.equal( tooHard( EASY_WINDOW, 68, 69.1 ), true );
	assert.equal( tooHard( PLAIN_WINDOW, 68, 69.1 ), false );
	assert.equal( areaOutgrown( 68, 69.1, EASY_WINDOW ), true );
	assert.equal( areaOutgrown( 68, 65.7, EASY_WINDOW ), false );
	assert.equal( areaOutgrown( 69, 65.1, EASY_WINDOW ), false );
	assert.equal( areaOutgrown( 70, 65, EASY_WINDOW ), true );
	// The other windows as before.
	assert.equal( areaOutgrown( 68, 65.1, PLAIN_WINDOW ), false );
	assert.equal( areaOutgrown( 68, 65, PLAIN_WINDOW ), true );
	assert.equal( areaOutgrown( 68, 68.5, SUN_WINDOW ), true );
});

test("A hard field is kept only when it pays more than every easier one measured", () => {
	assert.equal( hardPays( [], 2_000_000, 68 ), false, "nothing easier measured: try one" );
	assert.equal( hardPays( [ spot( 65.7, 2_400_000 ) ], 1_700_000, 68 ), false );
	assert.equal( hardPays( [ spot( 65.7, 1_500_000 ) ], 1_700_000, 68 ), true );
	assert.equal( hardPays( [ spot( 65.7, 1_500_000 ) ], undefined, 68 ), false, "not measured yet" );
	assert.equal( hardPays( [ spot( 70, 1_500_000 ) ], 1_700_000, 68 ), false, "a harder one says nothing" );
});

test("The search for an easier field finds the one under the level, and never one as hard", async () => {
	const walks = { length: async () => 300 };
	const q = { level: 68, origin: AT( 0 ), current: AT( -2950 ), supply: [], maxWalk: 400 };
	const hard = nest( 1, 69, 3000 ), easy = nest( 2, 66, 8000 );
	const window = { ...EASY_WINDOW, capped: true };
	const found = await betterArea( [ hard, easy ], { ...q, window }, walks );
	assert.equal( found!.area.maxLevel, 66 );
	assert.equal( await betterArea( [ hard ], { ...q, window }, walks ), undefined );
	// Choosing for another reason (a thin field), a hard one is better than none.
	assert.equal( (await betterArea( [ hard ], { ...q, window: EASY_WINDOW }, walks ))!.area.maxLevel, 69 );
});
