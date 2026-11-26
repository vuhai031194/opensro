/*
===========================================================================

store.ts - what outlives a session: playbooks and the goal scoreboard

A player's customisation (rules, the last hunt plan, the potion rule) is
saved per character, so the AI picks up where it left off after a
restart. Finished goals are appended to a scoreboard. Plain JSON files
under one data folder; a damaged file is set aside, never trusted.

===========================================================================
*/
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Rule } from "./rules";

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
}

export interface Playbook {
	rules: Rule[];
	hunt?: SavedHunt;
	potion?: { enabled: boolean; hpBelow: number; mpBelow: number; };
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
	constructor( private readonly dir: string ) {
		mkdirSync( join( dir, "playbooks" ), { recursive: true } );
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

	addScore( row: ScoreRow ) {
		const rows = [ ...this.scoreboard(), row ];
		const path = join( this.dir, "scoreboard.json" );
		writeFileSync( `${path}.tmp`, JSON.stringify( rows, null, 2 ) );
		renameSync( `${path}.tmp`, path );
	}
}
