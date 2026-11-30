/*
===========================================================================

store.ts - what outlives a session: playbooks and the goal scoreboard

A player's customisation (rules, the last hunt plan, the potion rule) is
saved per character, so the AI picks up where it left off after a
restart. Finished goals are appended to a scoreboard. Plain JSON files
under one data folder; a damaged file is set aside, never trusted.

===========================================================================
*/
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Rule } from "./rules";
import type { FarmSpot } from "./spots";

const PAIRING_CODE_BYTES = 16;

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
	// Where the last return scroll was read (reverse.ts).
	recall?: { readonly x: number; readonly y: number; };
	// A full storage's elixirs may enhance the worn gear (runtime-enhance.ts).
	enhance?: boolean;
	// Where the character fled from, and when (runtime-escape.ts).
	dangers?: { x: number; y: number; at: number; species?: number; }[];
	// The Sun pieces last seen in the account storage (wardrobe.ts).
	stored?: string[];
	// A hunt is wanted: it starts again by itself (runtime-watchdog.ts).
	hunting?: boolean;
	// The town the return point was set in (recall.ts).
	appointed?: { readonly x: number; readonly y: number; };
}

export type RecordKind = "builds" | "notes" | "sessions" | "catalog" | "window" | "quests";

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
	private readonly codes = new Map<string, string>();

	constructor( private readonly dir: string ) {
		mkdirSync( join( dir, "playbooks" ), { recursive: true } );
	}

	/*
	================
	copilotCode

	The character's co-pilot pairing code: 16 random bytes in hex, made on
	first use and kept beside the playbooks (copilot/<character>.code), so
	a paired browser stays paired across restarts. renew replaces it.
	================
	*/
	copilotCode( character: string, renew = false ): string {
		const name = character.toLowerCase();
		const cached = this.codes.get( name );
		if ( cached && !renew ) return cached;
		const dir = join( this.dir, "copilot" );
		const path = join( dir, `${name.replace( /[^a-z0-9_-]/g, "_" )}.code` );
		let code = "";
		if ( !renew && existsSync( path ) ) code = readFileSync( path, "utf8" ).trim();
		if ( !/^[0-9a-f]{32}$/.test( code ) ) {
			code = randomBytes( PAIRING_CODE_BYTES ).toString( "hex" );
			mkdirSync( dir, { recursive: true } );
			writeFileSync( `${path}.tmp`, code, { mode: 0o600 } );
			renameSync( `${path}.tmp`, path );
		}
		this.codes.set( name, code );
		return code;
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

	addScore( row: ScoreRow ) {
		const rows = [ ...this.scoreboard(), row ];
		const path = join( this.dir, "scoreboard.json" );
		writeFileSync( `${path}.tmp`, JSON.stringify( rows, null, 2 ) );
		renameSync( `${path}.tmp`, path );
	}
}
