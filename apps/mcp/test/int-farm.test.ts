/*
===========================================================================

int-farm.test.ts - the full-INT farming rule, shop gear off and the gacha's
pieces. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { fightsGiants, sturdy, type SavedBuild } from "../src/builds";
import { defaultPieces } from "../src/gacha";
import { intWindow, judgeKills, type KillHits, lowPay, newIntFarm } from "../src/int-farm";
import { areaOutgrown } from "../src/runtime-field";

const kills = ( n: number, level: number, hits: number ): KillHits[] =>
	Array.from( { length: n }, () => ({ level, hits }) );

test("The ceiling starts at the character's level and drops when normals take a second cast", () => {
	const farm = newIntFarm();
	assert.equal( judgeKills( farm, kills( 11, 30, 2 ), 11, 30 ), undefined, "too few to judge" );
	assert.match( judgeKills( farm, kills( 12, 30, 2 ), 12, 30 )!, /up to Lv 28/ );
	assert.equal( farm.step, 2 );
	// The same kills are not judged again.
	assert.equal( judgeKills( farm, kills( 12, 30, 2 ), 12, 30 ), undefined );
	// One cast each near the new ceiling: it stays.
	assert.equal( judgeKills( farm, kills( 12, 28, 1 ), 24, 30 ), undefined );
	assert.equal( farm.step, 2 );
});

test("Weak monsters say nothing, and level-ups bring the ceiling back up", () => {
	const farm = newIntFarm();
	assert.equal( judgeKills( farm, kills( 20, 24, 3 ), 20, 30 ), undefined, "all far under the ceiling" );
	farm.step = 4;
	farm.level = 30;
	assert.match( judgeKills( farm, [], 20, 33 )!, /up to Lv 30/ );
	assert.equal( farm.step, 3 );
});

test("A capped window leaves a field above its ceiling and one far under it", () => {
	const window = intWindow( 2 );
	assert.equal( window.above, -2 );
	assert.equal( areaOutgrown( 30, 30, window ), true, "above the ceiling of 28" );
	assert.equal( areaOutgrown( 30, 28, window ), false );
	assert.equal( areaOutgrown( 30, 25, window ), false );
	assert.equal( areaOutgrown( 30, 24, window ), true, "far under it" );
	assert.equal( Object.is( intWindow( 0 ).above, 0 ), true );
});

test("A full-INT character never farms more than 6 levels under itself, and likes 3 under best", () => {
	// Playtest, 2026-11-30: a level-38 character went down to level 27, a tenth of the EXP a kill.
	assert.equal( intWindow( 0 ).below, 5 );
	assert.equal( intWindow( 2 ).below, 6 );
	assert.equal( intWindow( 0 ).sweet, -3 );
	assert.equal( intWindow( 2 ).sweet, -3 );
	// Owner, 2026-11-30: one cast a kill is no hard target; the ceiling goes at most 2 down.
	const farm = newIntFarm();
	for ( let round = 1; round <= 5; round++ ) {
		judgeKills( farm, kills( 12 * round, 38 - farm.step, 2 ), 12 * round, 38 );
	}
	assert.equal( farm.step, 2 );
});

test("A field paying under 3% of the level a minute is left; one measured not yet, never", () => {
	// INT runs, 2026-11-30: level 45 on level-37 monsters made 0.6-1.8% of the level a minute, fields 0-5 under 3.5-13%.
	assert.match( lowPay( 100_000, 7_000_000 )!, /only 1\.4% of the level a minute/ );
	assert.equal( lowPay( 500_000, 7_000_000 ), undefined );
	assert.equal( lowPay( undefined, 7_000_000 ), undefined );
	assert.equal( lowPay( 100_000, undefined ), undefined );
});

test("Every saved build fights giants; only one with STR holds on longer", () => {
	const build = ( stats: string ) => ({ stats }) as unknown as SavedBuild;
	assert.equal( fightsGiants( build( "int" ) ), true );
	assert.equal( fightsGiants( undefined ), false );
	assert.equal( sturdy( build( "int" ) ), false );
	assert.equal( sturdy( build( "hybrid" ) ), true );
});

test("The gacha draws the degree-1 set, then weapons", () => {
	assert.equal( defaultPieces( 1 ), "set" );
	assert.equal( defaultPieces( 2 ), "weapon" );
	assert.equal( defaultPieces( 8 ), "weapon" );
});
