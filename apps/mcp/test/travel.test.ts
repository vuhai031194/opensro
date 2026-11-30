/*
===========================================================================

travel.test.ts - journeys over a ferry

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Walk } from "../src/areas";
import { distance, type WorldPoint, fromWorld, toWorld } from "../src/geo";
import type { TeleportData, TeleportLink, TeleportPoint } from "../src/teleports";
import { nearestPlace, placePoints } from "../src/actions";
import { places } from "../src/names";
import { Journeys, planWay, takeLink } from "../src/travel";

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

test("A teleport that lands counts, even when the travel revision reads unchanged", async () => {
	// Play, 2026-11-28: in the player's window the link re-joined across the gate, the character stood at the
	// far end, and the walk failed with "the teleport was refused (no answer: the link may not be live)".
	const [, from] = point( 1, 600, 400 ), [, to] = point( 2, 600, 700 );
	let here = at( 600, 400 );
	const gate = { gid: 7, kind: "gate", name: "Ferry", raw: { refObjId: from.ref } };
	const gameplay = {
		target: 0,
		targetPending: false,
		targetCapabilities: undefined as number | undefined,
		notices: []
	};
	const client = {
		gameplay,
		tracked: () => [ gate ],
		localPosition: () => ({ point: here, height: 0 }),
		localGid: () => 1,
		inWorld: () => true,
		travelState: () => ({ revision: 3, settled: true }),
		command( command: { kind: string; } ) {
			if ( command.kind === "select" ) Object.assign( gameplay, { target: 7, targetCapabilities: 0x80 } );
			if ( command.kind === "travel-gate" ) here = to.arrival;
		},
		sleepUntil: async ( predicate: () => boolean ) => predicate()
	};
	const taken = await takeLink( client as never, null, { link: link( 1, 2 ), from, to }, 1000 );
	assert.deepEqual( taken, { arrived: true } );
});

test("A teleport out of sight from beside it is looked for a few steps around", async () => {
	// Play, 2026-11-29: from the arrival spot at Donwhang the gate was not tracked until a step north.
	const [, from] = point( 1, 600, 400 ), [, to] = point( 2, 600, 700 );
	let here = at( 600, 400 ), stepped = false;
	const gate = { gid: 7, kind: "gate", name: "Gate", raw: { refObjId: from.ref } };
	const gameplay = {
		target: 0,
		targetPending: false,
		targetCapabilities: undefined as number | undefined,
		notices: []
	};
	const client = {
		gameplay,
		tracked: () => stepped ? [ gate ] : [],
		localPosition: () => ({ point: here, height: 0, wire: fromWorld( here.x, here.y, 0 ) }),
		localGid: () => 1,
		inWorld: () => true,
		isDead: () => false,
		travelState: () => ({ revision: 3, settled: true }),
		command( command: { kind: string; } ) {
			if ( command.kind === "select" ) Object.assign( gameplay, { target: 7, targetCapabilities: 0x80 } );
			else if ( command.kind === "travel-gate" ) here = to.arrival;
			else stepped = true;
			return 1;
		},
		sleepUntil: async ( predicate: () => boolean ) => predicate()
	};
	const taken = await takeLink( client as never, null, { link: link( 1, 2 ), from, to }, 1000 );
	assert.deepEqual( taken, { arrived: true } );
	assert.equal( stepped, true );
});

test("A teleport with more to walk than the straight line is not asked about first", async () => {
	// Play, 2026-11-29: a walk from a farm to its own town's smith asked first how to reach far gates.
	const asked: string[] = [];
	const journeys = new Journeys( {
		length: async ( a, b ) => (asked.push( `${a.x},${a.y}>${b.x},${b.y}` ), 700)
	}, () => ({
		points: new Map( [ point( 1, 5000, 0 ), point( 2, 600, 50 ) ] ),
		links: [ link( 1, 2 ) ]
	}) );
	assert.deepEqual( await journeys.plan( at( 0, 0 ), at( 600, 0 ), RICH ), { walk: 700 } );
	assert.deepEqual( asked, [ "0,0>600,0" ] );
});

test("Every town's potion seller and smith answer to the role's name", () => {
	// Play, 2026-11-29: Hotan's seller is "Potion Merchant Manina", and the errand paid a gate to Donwhang.
	const town = ( codename: string, name: string, regionId: number ) => ({
		codename,
		name,
		search: `${name} ${codename}`.toLowerCase(),
		regionId,
		x: 960,
		z: 960
	});
	const before = places.length;
	places.push(
		town( "NPC_WC_POTION", "Herbalist Bori", 26265 ),
		town( "NPC_KT_POTION", "Potion Merchant Manina", 23687 ),
		town( "NPC_CA_SMITH", "Weapon Trader Tricia", 27499 )
	);
	try {
		const hotan = toWorld( 23687, 960, 960 );
		const client = { localPosition: () => ({ point: hotan, height: 0 }) } as never;
		assert.equal( nearestPlace( client, "Herbalist" )?.name, "Potion Merchant Manina" );
		assert.equal( nearestPlace( client, "Blacksmith" )?.name, "Weapon Trader Tricia" );
		assert.equal( placePoints( "Herbalist" ).length, 2 );
	} finally {
		places.length = before;
	}
});

test("A slow journey plan gives way at once to a stop, and a quick one is answered", async () => {
	// Playtest, 2026-11-30: walk tasks stood 140 and 300 s silent planning across the map, deaf to sro_hunt_stop.
	const notes: string[] = [];
	const fake = ( plan: () => Promise<unknown> ) =>
		({
			journeys: { plan },
			gameplay: null,
			note: ( _: string, words: string ) => notes.push( words ),
			sleepUntil: async ( predicate: () => boolean, ms: number ) => {
				for ( let waited = 0; waited < ms; waited += 5 ) {
					if ( predicate() ) return true;
					await new Promise( resolve => setTimeout( resolve, 5 ) );
				}
				return predicate();
			}
		}) as unknown as Parameters<typeof planWay>[0];
	const from = { x: 0, y: 0, dungeon: false }, to = { x: 5000, y: 0, dungeon: false };
	const started = Date.now();
	let stop = false;
	setTimeout( () => stop = true, 30 );
	assert.equal( await planWay( fake( () => new Promise( () => {} ) ), from, to, () => stop ), undefined );
	assert.ok( Date.now() - started < 2000, "given up at the stop" );
	assert.deepEqual( await planWay( fake( async () => ({ walk: 120 }) ), from, to ), { walk: 120 } );
	assert.equal( notes.length, 0, "nothing slow to tell" );
});

test("A teleport is asked for by its #id, its name with or without marks, or a town's English name", async () => {
	// Playtest, 2026-11-30: to=2 went to a gate whose codename held a 2; "Donwhang" found nothing.
	const { goesTo } = await import( "../src/tools-travel" );
	const donwhang = { id: 2, name: "Đôn Hoàng", codename: "GATE_WC" };
	const dock = { id: 12, name: "Cửa Đông", codename: "GATE_NPC_CH_FERRY2" };
	assert.equal( goesTo( "#2", donwhang ), true );
	assert.equal( goesTo( "2", dock ), false, "a number is never part of a codename" );
	assert.equal( goesTo( "Don Hoang", donwhang ), true );
	assert.equal( goesTo( "Donwhang", donwhang ), true );
	assert.equal( goesTo( "Jangan", dock ), true );
	assert.equal( goesTo( "Hotan", donwhang ), false );
});
