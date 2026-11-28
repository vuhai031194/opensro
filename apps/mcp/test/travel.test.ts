/*
===========================================================================

travel.test.ts - journeys over a ferry

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Walk } from "../src/areas";
import { distance, type WorldPoint } from "../src/geo";
import type { TeleportData, TeleportLink, TeleportPoint } from "../src/teleports";
import { Journeys } from "../src/travel";

const at = ( x: number, y: number ): WorldPoint => ({ x, y, dungeon: false });

function point( id: number, x: number, y: number ): [number, TeleportPoint] {
	return [ id, { id, codename: `P${id}`, ref: 100 + id, zoneSymbol: `P${id}`, arrival: at( x, y ) } ];
}

function link( source: number, target: number, fee = 500, minLevel?: number ): TeleportLink {
	return { source, target, fee, minLevel, noTransport: false };
}

// A river along y = 500: the town south of it, a ferry (1) to the north
// bank (2), a dear gate (3) to a far town (4).
const DATA: TeleportData = {
	points: new Map( [ point( 1, 600, 400 ), point( 2, 600, 700 ), point( 3, 0, 0 ), point( 4, -5000, 0 ) ] ),
	links: [ link( 1, 2 ), link( 2, 1 ), link( 3, 4, 5000, 40 ) ]
};
const bank = ( p: WorldPoint ) => p.x < -4000 ? "far" : p.y > 500 ? "north" : "south";

function walker() {
	const asked: string[] = [];
	return {
		asked,
		length: async ( from: WorldPoint, to: WorldPoint ): Promise<Walk> => {
			asked.push( `${from.x},${from.y}>${to.x},${to.y}` );
			return bank( from ) === bank( to ) ? distance( from, to ) : null;
		}
	};
}

const RICH = { level: 20, gold: 100000 };

test("A goal across the river is reached by the ferry, asked before any walk across", async () => {
	const walks = walker(), journeys = new Journeys( walks, () => DATA );
	const found = await journeys.plan( at( 0, 0 ), at( 600, 800 ), RICH );
	assert.equal( found?.via?.link.target, 2 );
	assert.equal( Math.round( found!.walk ), Math.round( distance( at( 0, 0 ), at( 600, 400 ) ) + 100 ) );
	assert.ok( !walks.asked.includes( "0,0>600,800" ), "no walk across was asked" );
	assert.equal(
		Math.round( (await journeys.lengthFor( () => RICH ).length( at( 0, 0 ), at( 600, 800 ) ))! ),
		Math.round( found!.walk + 150 )
	);
});

test("A goal on this bank is walked; nothing reaches a goal the fee or level bars", async () => {
	const journeys = new Journeys( walker(), () => DATA );
	assert.deepEqual( await journeys.plan( at( 0, 0 ), at( 900, 0 ), RICH ), { walk: 900 } );
	const poor = { level: 20, gold: 5200 };
	assert.equal( await journeys.plan( at( 0, 0 ), at( 600, 800 ), poor ), null, "fee plus the gold kept" );
	assert.equal( await journeys.plan( at( 0, 0 ), at( -5000, 100 ), RICH ), null, "the gate asks level 40" );
	assert.ok( (await journeys.plan( at( 0, 0 ), at( -5000, 100 ), { level: 40, gold: 100000 } ))?.via );
});

test("Without a route service the journey is unknown", async () => {
	const journeys = new Journeys( { length: async () => undefined }, () => DATA );
	assert.equal( await journeys.plan( at( 0, 0 ), at( 300, 0 ), RICH ), undefined );
});
