/*
===========================================================================

spots.test.ts - the farm spots a character remembers (spots.ts)

Samples of one area add up within the remembered window; a spot ranks by
EXP a minute, a death weighing as minutes lost; a spot counts for a level
near the one it was farmed at, once proven, and not when its monsters
are far below the character. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { knownBetter, recordSpot, spotRate, spotsFor, spotText } from "../src/spots";

const AT = "2026-11-27T18:00:00.000Z";
const SAMPLE = { radius: 60, deaths: 0, levelSum: 0, levelKills: 0 };

test("Samples within a spot add up; a far one is a new spot, newest first", () => {
	let spots = recordSpot( [], { ...SAMPLE, x: 5176, y: 788, level: 12, minutes: 1, kills: 4, exp: 400 }, AT );
	spots = recordSpot( spots, {
		...SAMPLE,
		x: 5190,
		y: 800,
		radius: 90,
		level: 13,
		minutes: 2,
		kills: 6,
		deaths: 1,
		exp: 700,
		levelSum: 72,
		levelKills: 6
	}, AT );
	assert.equal( spots.length, 1 );
	assert.deepEqual( spots[0], {
		x: 5176,
		y: 788,
		radius: 90,
		level: 13,
		minutes: 3,
		kills: 10,
		deaths: 1,
		exp: 1100,
		levelSum: 72,
		levelKills: 6,
		seenAt: AT
	} );
	spots = recordSpot( spots, { ...SAMPLE, x: 4749, y: 619, level: 13, minutes: 1, kills: 2, exp: 200 }, AT );
	assert.equal( spots.length, 2 );
	assert.equal( spots[0].x, 4749 );
});

test("The newest quarter hour weighs most: an area that thinned shows its rate now", () => {
	// An hour at 6 kills a minute, then a sample at 1.7.
	const busy = { ...SAMPLE, x: 4755, y: 659, level: 18, minutes: 60, kills: 360, exp: 360 * 275 };
	let spots = recordSpot( [], busy, AT );
	assert.equal( spots[0].minutes, 60, "a first sample is kept whole" );
	for ( let i = 0; i < 30; i++ ) {
		spots = recordSpot( spots, { ...busy, minutes: 1, kills: 1.7, exp: 1.7 * 275 }, AT );
	}
	assert.ok( Math.abs( spots[0].minutes - 15 ) < 0.5, "a quarter hour remembered" );
	assert.ok( spots[0].kills / spots[0].minutes < 2.5, `rate now ${spots[0].kills / spots[0].minutes}` );
});

test("A spot saved before EXP was counted starts again, and is not offered until proven", () => {
	const legacy = { x: 0, y: 0, radius: 60, level: 12, minutes: 40, kills: 240, deaths: 0, seenAt: AT };
	assert.deepEqual( spotsFor( [ legacy ], 12 ), [] );
	const spots = recordSpot( [ legacy ], { ...SAMPLE, x: 5, y: 5, level: 12, minutes: 1, kills: 3, exp: 300 }, AT );
	assert.equal( spots.length, 1 );
	assert.equal( spots[0].minutes, 1 );
	assert.equal( spots[0].kills, 3 );
});

test("Spots rank by EXP a minute; a death costs ten minutes; low monsters drop a spot", () => {
	const base = { radius: 60, deaths: 0, seenAt: AT };
	// Many kills of low monsters: under the faster EXP of fewer, stronger ones.
	const many = { ...base, x: 0, y: 0, level: 18, minutes: 10, kills: 60, exp: 6000, levelSum: 960, levelKills: 60 };
	const strong = {
		...base,
		x: 500,
		y: 0,
		level: 18,
		minutes: 10,
		kills: 30,
		exp: 9000,
		levelSum: 570,
		levelKills: 30
	};
	const deadly = { ...strong, x: 900, deaths: 2, exp: 21000 };
	const young = { ...strong, x: 1000, minutes: 2 };
	const old = { ...base, x: 1500, y: 0, level: 13, minutes: 20, kills: 200, exp: 9000 };
	assert.equal( spotRate( strong ), 900 );
	assert.equal( spotRate( deadly ), 700 );
	assert.deepEqual( spotsFor( [ many, deadly, young, old, strong ], 18 ), [ strong, deadly, many ] );
	// Play, 2026-12-03: the best field left the list at three levels under. It stays to five.
	assert.deepEqual( spotsFor( [ many, strong ], 21 ), [ strong, many ] );
	assert.deepEqual( spotsFor( [ many, strong ], 22 ), [ strong ] );
	assert.equal(
		spotText( strong ),
		"(500, 0) radius 60: 900 EXP/min, 3.0 kills/min, monsters Lv 19 over the last 10 min at level 18"
	);
});

test("A spot measured with a premium ticket is not compared with one without", () => {
	const there = { ...SAMPLE, x: 900, y: 0, level: 60, minutes: 10, kills: 100, exp: 40_000, premium: true };
	let spots = recordSpot( [], there, AT );
	const q = { level: 60, now: Date.parse( AT ), here: { x: 0, y: 0 }, rate: 2000, avoid: [] };
	assert.equal( knownBetter( spots, q ), undefined, "doubled by the ticket" );
	assert.equal( knownBetter( spots, { ...q, premium: true } )?.x, 900 );
	// Hunted again without it, its rate starts again.
	spots = recordSpot( spots, { ...there, minutes: 5, exp: 15_000, premium: false }, AT );
	assert.equal( spotRate( spots[0]! ), 3000 );
	assert.equal( knownBetter( spots, q )?.x, 900 );
});

test("A spot not farmed for two hours is no longer offered", () => {
	// Playtest, 2026-11-30: a spot listed at 669,000 EXP a minute gave no kill in 2.5 minutes.
	const now = Date.parse( "2026-11-30T18:00:00Z" );
	const spot = ( seenAt: string ) => ({
		x: 0,
		y: 0,
		radius: 60,
		level: 18,
		minutes: 20,
		kills: 200,
		deaths: 0,
		exp: 90000,
		seenAt
	});
	const fresh = spot( "2026-11-30T17:00:00Z" ), stale = spot( "2026-11-30T15:00:00Z" );
	assert.deepEqual( spotsFor( [ fresh, stale ], 18, now ), [ fresh ] );
	assert.equal( spotsFor( [ stale ], 18 ).length, 1, "no clock given: every spot" );
});

test("A spot of its own that paid a quarter more is worth going back to; a near or avoided one is not", () => {
	// sro-62, 2026-11-30: an INT stayed on a field fallen to 568k EXP a minute with its own spot of 812k a walk away.
	const spot = ( x: number, exp: number ) => ({
		x,
		y: 0,
		radius: 60,
		level: 55,
		minutes: 10,
		kills: 50,
		deaths: 0,
		exp: exp * 10,
		levelSum: 50 * 51,
		levelKills: 50,
		seenAt: new Date( 1_000_000 ).toISOString()
	});
	const spots = [ spot( 100, 812_000 ), spot( 3000, 600_000 ), spot( 5000, 900_000 ) ];
	const q = { level: 55, now: 1_000_000, here: { x: 0, y: 0 }, rate: 568_000, avoid: [ { x: 5000, y: 0 } ] };
	assert.equal( knownBetter( spots, q )?.x, undefined, "the best is avoided, the next too near or too little" );
	assert.equal( knownBetter( spots, { ...q, here: { x: -1000, y: 0 } } )?.x, 100 );
	assert.equal(
		knownBetter( spots, { ...q, here: { x: -1000, y: 0 }, rate: 700_000 } ),
		undefined,
		"not a quarter more"
	);
	// sro-62, 2026-12-01: an INT at level 57 had its best spots farmed 5-8 levels under.
	assert.equal(
		knownBetter( spots, { ...q, level: 62, here: { x: -1000, y: 0 } } )?.x,
		100,
		"farmed 7 levels under"
	);
	assert.equal(
		knownBetter( spots, { ...q, level: 64, here: { x: -1000, y: 0 } } ),
		undefined,
		"9 under: too long ago"
	);
});
