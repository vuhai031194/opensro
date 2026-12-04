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
import { easierWindow, knownRate, paidMore, rememberedRate } from "../src/runtime-farm";
import type { FarmSpot } from "../src/spots";
import { scriptedCharacter } from "./reflex-fixture";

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

test("A field too dear in potions is left for monsters clearly weaker, not for its like", async () => {
	// Play, 2026-12-03: from level 70 at 11 HP potions a minute "to an easier area" of level 68-70.
	assert.deepEqual( easierWindow( 69, 70 ), { below: 5, above: -1, sweet: -1, capped: true } );
	assert.deepEqual( easierWindow( 69, 66.5 ), { below: 9, above: -5, sweet: -5, capped: true } );
	assert.equal( easierWindow( 69, 75 ).above, 0, "never above the character" );
	const found = await betterArea( [ nest( 1, 70, 3000 ), nest( 2, 66, 8000 ) ], {
		level: 69,
		origin: AT( 0 ),
		current: AT( -2950 ),
		supply: [],
		window: easierWindow( 69, 70 )
	}, { length: async () => 300 } );
	assert.equal( found!.area.maxLevel, 66 );
});

test("A field of its own that paid a quarter more is found again, with monsters three levels under too", () => {
	const { runtime } = scriptedCharacter();
	const best = { ...spot( 65.7, 2_300_000 ), x: 1000, seenAt: new Date().toISOString() };
	const here = { x: 0, y: 0 };
	runtime.spots = [ best ];
	// On foot it is gone back to from 900 units, not from 1,000.
	assert.equal( paidMore( runtime, here, 69, 1_550_000 ), undefined );
	const near = runtime.spots[0] = { ...best, x: 800 };
	assert.equal( paidMore( runtime, here, 69, 1_550_000 ), near );
	assert.equal( paidMore( runtime, here, 69, 2_000_000 ), undefined, "not a quarter more" );
	assert.equal( paidMore( runtime, here, 69, undefined ), undefined, "here not measured yet" );
	assert.equal( paidMore( runtime, here, 72, 1_550_000 ), undefined, "its monsters six levels under by now" );
	assert.equal( paidMore( runtime, here, 69, 1_550_000, { most: 65 } ), undefined, "asked for weaker monsters" );
	runtime.stuckCentres.push( { x: 800, y: 0, dungeon: false } );
	assert.equal( paidMore( runtime, here, 69, 1_550_000 ), undefined, "a place it could not stay at" );
});

test("An outgrown field goes to a known one of stronger monsters, and its own rate is remembered", () => {
	// Play, 2026-12-04: back on its best field half a minute, a bow left it unmeasured for one of two nests.
	const { runtime } = scriptedCharacter();
	const seenAt = new Date().toISOString();
	const here = { x: 0, y: 0 };
	const own = { ...spot( 66, 2_050_000 ), seenAt }, next = { ...spot( 71, 1_960_000 ), x: 800, seenAt };
	runtime.spots = [ own, next ];
	const rate = rememberedRate( runtime, here );
	assert.equal( rate, 2_050_000 );
	assert.equal( rememberedRate( runtime, { x: 300, y: 0 } ), undefined );
	assert.equal( paidMore( runtime, here, 71, rate ), undefined, "not worth leaving for" );
	assert.equal( paidMore( runtime, here, 72, rate, { least: 67, share: 0.9 } ), next, "left anyway: there first" );
	assert.equal( paidMore( runtime, here, 72, rate, { least: 72, share: 0.9 } ), undefined );
	runtime.spots = [ { ...own, premium: true } ];
	assert.equal( rememberedRate( runtime, here ), undefined, "doubled by a premium ticket that has ended" );
});

test("A few slow minutes do not make a good field poorer than one measured over a quarter hour", () => {
	// Play, 2026-12-04: a giant held a level-75 bow up for two of five minutes, and it left 2.2 million EXP a
	// minute for a field of 1.94.
	const { runtime } = scriptedCharacter();
	const seenAt = new Date().toISOString(), here = { x: 0, y: 0, dungeon: false };
	const samples = Array.from( { length: 5 }, () => ({ minutes: 1, exp: 1_470_000 }) );
	runtime.areaRate = { x: 0, y: 0, samples, best: 2_300_000 };
	runtime.spots = [ { ...spot( 72, 2_190_000 ), seenAt }, { ...spot( 71, 1_940_000 ), x: 800, seenAt } ];
	assert.equal( Math.round( knownRate( runtime, here )! ), 2_190_000 );
	assert.equal( paidMore( runtime, here, 75, knownRate( runtime, here ) ), undefined );
	// A field that stayed thin for the quarter hour is left.
	runtime.spots[0] = { ...runtime.spots[0]!, ...spot( 72, 1_470_000 ), seenAt };
	assert.equal( paidMore( runtime, here, 75, knownRate( runtime, here ) ), runtime.spots[1] );
});
