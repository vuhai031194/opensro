/*
===========================================================================

spots.test.ts - the farm spots a character remembers (spots.ts)

Samples of one area add up; a death weighs as minutes lost; a spot counts
for a level near the one it was farmed at, once proven. No game server
needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { recordSpot, spotRate, spotsFor, spotText } from "../src/spots";

const AT = "2026-11-27T18:00:00.000Z";

test("Samples within a spot add up; a far one is a new spot, newest first", () => {
	let spots = recordSpot( [], { x: 5176, y: 788, radius: 60, level: 12, minutes: 1, kills: 4, deaths: 0 }, AT );
	spots = recordSpot( spots, { x: 5190, y: 800, radius: 90, level: 13, minutes: 2, kills: 6, deaths: 1 }, AT );
	assert.equal( spots.length, 1 );
	assert.deepEqual( spots[0], {
		x: 5176,
		y: 788,
		radius: 90,
		level: 13,
		minutes: 3,
		kills: 10,
		deaths: 1,
		seenAt: AT
	} );
	spots = recordSpot( spots, { x: 4749, y: 619, radius: 60, level: 13, minutes: 1, kills: 2, deaths: 0 }, AT );
	assert.equal( spots.length, 2 );
	assert.equal( spots[0].x, 4749 );
});

test("A death costs ten minutes of kills; spots count once proven and near the level", () => {
	const base = { radius: 60, deaths: 0, seenAt: AT };
	const good = { ...base, x: 0, y: 0, level: 12, minutes: 10, kills: 50 };
	const deadly = { ...base, x: 500, y: 0, level: 12, minutes: 10, kills: 60, deaths: 2 };
	const young = { ...base, x: 1000, y: 0, level: 12, minutes: 2, kills: 30 };
	const low = { ...base, x: 1500, y: 0, level: 5, minutes: 20, kills: 200 };
	assert.equal( spotRate( good ), 5 );
	assert.equal( spotRate( deadly ), 2 );
	assert.deepEqual( spotsFor( [ deadly, young, low, good ], 14 ), [ good, deadly ] );
	assert.equal( spotText( good ), "(0, 0) radius 60: 5.0 kills/min over 10 min at level 12" );
});
