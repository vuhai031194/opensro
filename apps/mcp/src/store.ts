/*
===========================================================================

store.ts - what outlives a session: playbooks and the goal scoreboard

A player's customisation (rules, the last hunt plan, the potion rule) is
saved per character, so the AI picks up where it left off after a
restart. Finished goals are appended to a scoreboard. Plain JSON files
under one data folder; a damaged file is set aside, never trusted.

===========================================================================
*/
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Rule } from "./rules";
import type { FarmSpot } from "./spots";
import type { SharedBoard } from "./shared-board";

const TROUBLE_FILE = "trouble-spots.jsonl";
const TROUBLE_KEPT_MS = 6 * 60 * 60000;
// A pack is gone sooner: monsters respawn and roam.
const PACK_KEPT_MS = 90 * 60000;
// A hunt seat this old is a character no longer there.
const SEAT_KEPT_MS = 20 * 60000;

// A place one character found deadly or impassable (troubleSpots).
// A place this character fled from or died at, and the species that did it; with
// a level, an ordinary species that killed it at that level.
export interface Danger {
	x: number;
	y: number;
	at: number;
	species?: number;
	level?: number;
	// The mean level of the ordinary monsters that did it (field-danger.ts).
	foes?: number;
}

export interface TroubleSpot {
	readonly x: number;
	readonly y: number;
	readonly at: number;
	// death, pack, stuck (a patrol or a walk), deadly (a ranked species that
	// killed: species), and who found it.
	readonly kind: string;
	readonly who: string;
	readonly species?: number;
	// The opaque account tag of a spot from the shared board
	// (shared-board.ts); absent for this machine's own.
	readonly by?: string;
}

export interface SavedHunt {
	readonly targets: readonly string[];
	readonly avoid: readonly string[];
	readonly radius: number;
	readonly center: { readonly x: number; readonly y: number; };
	readonly skills: readonly number[];
	readonly buffs: readonly number[];
	readonly loot: boolean;
	readonly lootRadius: number;
	readonly maxLevelAbove: number;
	readonly ranks: readonly string[];
	readonly avoidContested: boolean;
	readonly stay?: boolean;
}

export interface Playbook {
	rules: Rule[];
	hunt?: SavedHunt;
	potion?: { enabled: boolean; hpBelow: number; mpBelow: number; };
	// Where the character farmed and how it went (spots.ts).
	spots?: FarmSpot[];
	// Where it last stood in town: walks to hunting areas are measured from there.
	home?: { readonly x: number; readonly y: number; };
	// Where the last return scroll was read, and where the character last died
	// (reverse.ts).
	recall?: { readonly x: number; readonly y: number; };
	death?: { readonly x: number; readonly y: number; readonly at: number; };
	// A full storage's elixirs may enhance the worn gear (runtime-enhance.ts).
	enhance?: boolean;
	// Where the character fled from, and when (runtime-escape.ts).
	dangers?: Danger[];
	// The Sun pieces last seen in the account storage (wardrobe.ts).
	stored?: string[];
	// A hunt is wanted: it starts again by itself (runtime-watchdog.ts).
	hunting?: boolean;
	// The town the return point was set in (recall.ts).
	appointed?: { readonly x: number; readonly y: number; };
}

export type RecordKind = "builds" | "notes" | "sessions" | "catalog" | "window" | "quests" | "hunts" | "deaths" | "pet";

// Where a character hunts now, for the others (otherHunts).
export interface HuntSeat {
	readonly x: number;
	readonly y: number;
	readonly radius: number;
	readonly at: number;
}

export interface ScoreRow {
	readonly character: string;
	readonly goal: string;
	readonly seconds: number;
	readonly finishedAt: string;
}

/*
================
Store
================
*/
export class Store {
	// Every player's AI on the shard (shared-board.ts), once attached.
	private shared: SharedBoard | null = null;

	constructor( private readonly dir: string ) {
		mkdirSync( join( dir, "playbooks" ), { recursive: true } );
	}

	attachShared( board: SharedBoard ) {
		this.shared = board;
	}

	private playbookPath( character: string ): string {
		return join( this.dir, "playbooks", `${character.replace( /[^A-Za-z0-9_-]/g, "_" )}.json` );
	}

	loadPlaybook( character: string ): Playbook {
		const path = this.playbookPath( character );
		if ( !existsSync( path ) ) return { rules: [] };
		try {
			const value = JSON.parse( readFileSync( path, "utf8" ) ) as Playbook;
			return { ...value, rules: Array.isArray( value.rules ) ? value.rules : [] };
		} catch {
			renameSync( path, `${path}.damaged-${Date.now()}` );
			return { rules: [] };
		}
	}

	savePlaybook( character: string, playbook: Playbook ) {
		const path = this.playbookPath( character );
		writeFileSync( `${path}.tmp`, JSON.stringify( playbook, null, 2 ) );
		renameSync( `${path}.tmp`, path );
	}

	scoreboard(): ScoreRow[] {
		const path = join( this.dir, "scoreboard.json" );
		if ( !existsSync( path ) ) return [];
		try {
			const rows = JSON.parse( readFileSync( path, "utf8" ) );
			return Array.isArray( rows ) ? rows as ScoreRow[] : [];
		} catch {
			return [];
		}
	}

	/*
	================
	loadRecord / saveRecord

	Per-character records beside the playbooks, one folder per kind
	(builds/, notes/, sessions/). The runtime rewrites the playbook file
	from its own fields, so anything else a character keeps lives here.
	A damaged file is set aside and reads as missing.
	================
	*/
	loadRecord<T>( kind: RecordKind, character: string ): T | undefined {
		const path = this.recordPath( kind, character );
		if ( !existsSync( path ) ) return undefined;
		try {
			return JSON.parse( readFileSync( path, "utf8" ) ) as T;
		} catch {
			renameSync( path, `${path}.damaged-${Date.now()}` );
			return undefined;
		}
	}

	saveRecord( kind: RecordKind, character: string, value: unknown ) {
		const path = this.recordPath( kind, character );
		mkdirSync( join( this.dir, kind ), { recursive: true } );
		writeFileSync( `${path}.tmp`, JSON.stringify( value, null, 2 ) );
		renameSync( `${path}.tmp`, path );
	}

	private recordPath( kind: RecordKind, character: string ): string {
		return join( this.dir, kind, `${character.replace( /[^A-Za-z0-9_-]/g, "_" )}.json` );
	}

	/*
	================
	troubleSpots / addTroubleSpot

	Places any character this store serves found deadly or impassable: a
	death on the way, a pack across a route, a patrol or a walk that stuck.
	Shared, so one character's bad run warns the others: two archers died
	on one walk six minutes apart (playtest, 2026-11-30). Kept
	TROUBLE_KEPT_MS only (a pack PACK_KEPT_MS), so one bad run does not shut
	a place for good.
	Lines are appended, as several MCP processes write at once.
	================
	*/
	troubleSpots( now = Date.now() ): TroubleSpot[] {
		// The shared board's first, each with its reporter's tag (by).
		const spots: TroubleSpot[] = (this.shared?.trouble() ?? []).filter( s =>
			now - s.at < (s.kind === "pack" ? PACK_KEPT_MS : TROUBLE_KEPT_MS)
		);
		const path = join( this.dir, TROUBLE_FILE );
		if ( !existsSync( path ) ) return spots;
		for ( const line of readFileSync( path, "utf8" ).split( "\n" ) ) {
			try {
				const s = JSON.parse( line ) as TroubleSpot;
				const kept = s.kind === "pack" ? PACK_KEPT_MS : TROUBLE_KEPT_MS;
				// A line of this machine's own never carries a tag.
				if ( Number.isFinite( s.x ) && Number.isFinite( s.y ) && now - s.at < kept ) {
					spots.push( { ...s, by: undefined } );
				}
			} catch {
				// A line cut short by a write in progress.
			}
		}
		return spots;
	}

	// outdoors: a spot in a dungeon is not shared beyond this machine.
	addTroubleSpot( spot: TroubleSpot, outdoors = true ) {
		appendFileSync( join( this.dir, TROUBLE_FILE ), `${JSON.stringify( spot )}\n` );
		this.shared?.postSpot( spot, outdoors );
	}

	shareSeat( seat: HuntSeat, outdoors: boolean ) {
		this.shared?.postSeat( seat, outdoors );
	}

	sharedSummary(): string | undefined {
		return this.shared?.summary();
	}

	/*
	================
	otherHunts

	The fields the other characters this store serves hunt now (their
	hunts/ records, written at each hunt's start, younger than
	SEAT_KEPT_MS): three AIs shared one field and thinned it to under
	five kills a minute (playtest, 2026-11-30).
	================
	*/
	otherHunts( character: string, now = Date.now() ): (HuntSeat & { readonly who: string; })[] {
		const dir = join( this.dir, "hunts" );
		const seats: (HuntSeat & { readonly who: string; })[] = [];
		for ( const file of existsSync( dir ) ? readdirSync( dir ) : [] ) {
			const who = file.replace( /\.json$/, "" );
			if ( !file.endsWith( ".json" ) || who === character.replace( /[^A-Za-z0-9_-]/g, "_" ) ) continue;
			const seat = this.loadRecord<HuntSeat>( "hunts", who );
			if ( seat && Number.isFinite( seat.x ) && now - seat.at < SEAT_KEPT_MS ) seats.push( { ...seat, who } );
		}
		// Every other player's AI on the shard: crowd only.
		const own = character.replace( /[^A-Za-z0-9_-]/g, "_" ), known = new Set( seats.map( s => s.who ) );
		for ( const seat of this.shared?.others() ?? [] ) {
			const who = seat.who.replace( /[^A-Za-z0-9_-]/g, "_" );
			if ( who === own || known.has( who ) || now - seat.at >= SEAT_KEPT_MS ) continue;
			seats.push( { x: seat.x, y: seat.y, radius: seat.radius, at: seat.at, who } );
		}
		return seats;
	}

	addScore( row: ScoreRow ) {
		const rows = [ ...this.scoreboard(), row ];
		const path = join( this.dir, "scoreboard.json" );
		writeFileSync( `${path}.tmp`, JSON.stringify( rows, null, 2 ) );
		renameSync( `${path}.tmp`, path );
	}
}
