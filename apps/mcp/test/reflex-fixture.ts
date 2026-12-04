/*
===========================================================================

reflex-fixture.ts - the scripted character the runtime tests drive

Shared by reflex.test.ts and reflex-hunt.test.ts.

===========================================================================
*/
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadNames } from "../src/names";
import type { HeadlessClient } from "../src/client";
import { fromWorld } from "../src/geo";
import { ChatGuard } from "../src/policy";
import { Runtime, type HuntPlan, type RuntimeDeps } from "../src/runtime";

export const TICK_MS = 300;
export const PLAN = {
	center: { x: 6543, y: 1513, dungeon: false },
	radius: 60,
	targets: [],
	skills: [],
	buffs: [],
	loot: false
} as unknown as HuntPlan;

/*
================
scriptedCharacter

A client that is dead or alive as the test says, records its commands
and notes, and travels to town when told.
================
*/
// Ten good minutes in the field at center, so that a death there is a mishap (runtime-farm.ts heldField).
export function holdField( runtime: Runtime, center: { x: number; y: number; } ) {
	runtime.spots = [ ...runtime.spots, {
		x: center.x,
		y: center.y,
		radius: 60,
		level: 20,
		minutes: 10,
		kills: 100,
		deaths: 0,
		exp: 1000000,
		levelSum: 2000,
		levelKills: 100,
		seenAt: new Date().toISOString()
	} ];
}

export function scriptedCharacter( store: object | null = null ) {
	const state = { dead: false, revision: 1, settled: true, at: { x: 6540, y: 1510 } };
	const commands: { kind: string; choice?: number; slot?: number; }[] = [];
	const notes: { kind: string; words: string; }[] = [];
	const events: { seq: number; kind: string; text: string; }[] = [];
	const client = {
		events,
		gameplay: { inventory: [] as unknown[], skills: [], skillCatalog: [] },
		kills: 0,
		petFilters: [] as object[],
		petPickupFilter( filter: object ) {
			client.petFilters.push( filter );
		},
		expGained: 0,
		killLevelSum: 0,
		killsLevelled: 0,
		entities: new Map(),
		inWorld: () => true,
		isDead: () => state.dead,
		eventsSince: ( seq: number ) => events.filter( e => e.seq > seq ),
		lastEventSeq: () => events.length,
		localGid: () => 1,
		berserk: 0,
		berserkGauge: () => client.berserk,
		localVitals: () => undefined,
		tracked: () => [],
		localPosition: () => ({
			point: { ...state.at, dungeon: false },
			regionId: 0,
			height: 0,
			wire: fromWorld( state.at.x, state.at.y, 0 )
		}),
		travelState: () => ({ revision: state.revision, settled: state.settled }),
		command( command: { kind: string; choice?: number; slot?: number; } ) {
			commands.push( command );
			return commands.length;
		},
		note( kind: string, words: string ) {
			notes.push( { kind, words } );
		},
		sleepUntil: async ( predicate: () => boolean, timeoutMs: number ) => {
			const until = Date.now() + timeoutMs;
			while ( Date.now() < until ) {
				if ( predicate() ) return true;
				await new Promise( r => setTimeout( r, 20 ) );
			}
			return predicate();
		}
	};
	const runtime = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: store as RuntimeDeps["store"],
		character: "Tester"
	} );
	// A world without an Item Mall: supplies are bought with gold, as the
	// gold-path tests expect (the mall's own choice is tested apart).
	(runtime as unknown as { mallRefusedUntil: number; }).mallRefusedUntil = Infinity;
	// The revival: alive again after a travel. The scripted revive point
	// lies inside the hunting area, so the way back starts the hunt at once
	// instead of a walk (a walk's own tests are in walk.test.ts).
	const reviveInTown = () => {
		state.dead = false;
		state.revision++;
		state.at = { x: 6545, y: 1515 };
	};
	return { client, runtime, state, commands, notes, reviveInTown };
}

// A refused event as the client journals it (client.ts).
export function refuse( client: { events: { seq: number; kind: string; text: string; }[]; }, text: string ) {
	client.events.push( { seq: client.events.length + 1, kind: "refused", text: `Game refused an action: ${text}` } );
}

export type Refusing = {
	lastCastSkill: number;
	lastCastAt: number;
	tick(): void;
	useItem( slot: number ): boolean;
	hunt: { target: number; skipped: Set<number>; } | null;
};

// A bag row for the full-bag tests: a stone (sold on a full bag's trip)
// or an HP herb (kept). The shop pays for the stone: its itemdata row
// (CodeName in column 2, price in column 26) is loaded for these tests.
export const STONE = "ITEM_ETC_ARCHEMY_MAGICSTONE_STR_01";
export function loadStonePrice() {
	const dir = mkdtempSync( join( tmpdir(), "sro-mcp-names-" ) );
	const columns = Array.from( { length: 34 }, () => "0" );
	columns[1] = "9001";
	columns[2] = STONE;
	columns[26] = "120";
	writeFileSync(
		join( dir, "itemdata_5000.txt" ),
		`${columns.join( "	" )}
`
	);
	loadNames( dir, "en" );
}

export function bagRow( slot: number, codename: string, typeFlags: number ) {
	return { slot, codename, refObjId: 2000 + slot, typeFlags, quantity: 1, plus: 0, magic: [] };
}
