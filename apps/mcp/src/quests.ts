/*
===========================================================================

quests.ts - the quests this shard really runs, and which a character may take

The catalogue is the server's own quest definitions (sro-questdump, run
at build time into dist/quests.json): the client's quest text shows
another version's counts and rewards, and many rows never load. The gates
here mirror the server's offer rules (quest/chains.go, repeat.go): the
character's country, the admission level (MinLevel when set, else the
quest level), prerequisites, not already active, and repeats.

===========================================================================
*/
import { existsSync, readFileSync } from "node:fs";

export interface QuestItem {
	readonly codename: string;
	readonly count: number;
}

export interface QuestObjective {
	readonly kind: number; // 0 talk, 1 collect, 2 kill, 3 parallel, 4 delivery
	readonly kill?: readonly string[];
	readonly killCount?: number;
	readonly killRanks?: readonly number[];
	readonly collect?: string;
	readonly collectCount?: number;
	readonly drop?: {
		readonly item: string;
		readonly monsters?: readonly string[];
		readonly any?: boolean;
		readonly chance: number;
	};
	readonly start?: string;
	readonly end?: string;
	readonly handOver?: string;
	// An item the stage needs worn when its NPC is spoken to (sro-questdump).
	readonly wear?: string;
}

export interface QuestDef {
	readonly id: number;
	readonly codename: string;
	readonly level: number;
	readonly minLevel?: number;
	readonly country: number; // 0 Chinese, 1 European, 3 both
	readonly kind: number;
	readonly start: string;
	readonly end: string;
	readonly delivery?: string;
	readonly handOver?: string;
	readonly objectives: readonly QuestObjective[];
	readonly staged?: boolean;
	readonly exp: number;
	readonly sp: number;
	readonly gold: number;
	readonly items?: readonly QuestItem[];
	readonly choices?: readonly (readonly QuestItem[])[];
	readonly selectionCount?: number;
	readonly requires?: readonly string[];
	readonly requiresAny?: readonly string[];
	readonly requiresActive?: readonly string[];
	readonly unavailable?: string;
	readonly repeatable?: boolean;
	readonly maxCompletions?: number;
}

export class QuestCatalog {
	readonly byCode = new Map<string, QuestDef>();
	readonly byId = new Map<number, QuestDef>();

	constructor( readonly all: readonly QuestDef[] ) {
		for ( const q of all ) {
			this.byCode.set( q.codename, q );
			this.byId.set( q.id, q );
		}
	}
}

// sro-questdump writes an objective's rank bytes (Go []byte) as base64.
function withRanks( q: QuestDef ): QuestDef {
	return {
		...q,
		objectives: (q.objectives ?? []).map( o => {
			const ranks = o.killRanks as unknown;
			return typeof ranks === "string" ? { ...o, killRanks: [ ...Buffer.from( ranks, "base64" ) ] } : o;
		} )
	};
}

/*
================
loadQuestCatalog

An empty catalogue when the build had no quest dump (no Go, no data).
================
*/
export function loadQuestCatalog( path: string ): QuestCatalog {
	if ( !path || !existsSync( path ) ) return new QuestCatalog( [] );
	try {
		const rows = JSON.parse( readFileSync( path, "utf8" ) );
		return new QuestCatalog( Array.isArray( rows ) ? (rows as QuestDef[]).map( withRanks ) : [] );
	} catch {
		return new QuestCatalog( [] );
	}
}

export function admissionLevel( q: QuestDef ): number {
	return q.minLevel || q.level;
}

export interface QuestCharacter {
	readonly level: number;
	readonly country: number | undefined;
	readonly active: ReadonlySet<number>;
	readonly completed: ReadonlySet<number>;
}

/*
================
questRefusal

Why the server would not offer q to this character now, or undefined.
================
*/
export function questRefusal( cat: QuestCatalog, q: QuestDef, who: QuestCharacter ): string | undefined {
	if ( q.unavailable ) return "not available on this shard";
	if ( who.country !== undefined && q.country !== 3 && q.country !== who.country ) return "for the other race";
	if ( who.level < admissionLevel( q ) ) return `needs level ${admissionLevel( q )}`;
	if ( who.active.has( q.id ) ) return "already active";
	if ( who.completed.has( q.id ) && !q.repeatable ) return "already done";
	const done = ( code: string ) => {
		const id = cat.byCode.get( code )?.id;
		return id !== undefined && who.completed.has( id );
	};
	const missing = (q.requires ?? []).filter( code => !done( code ) );
	if ( missing.length ) return `needs ${missing.join( ", " )} first`;
	if ( q.requiresAny?.length && !q.requiresAny.some( done ) ) {
		return `needs one of ${q.requiresAny.join( ", " )} first`;
	}
	if ( q.requiresActive?.length ) {
		const active = q.requiresActive.filter( code => {
			const id = cat.byCode.get( code )?.id;
			return id !== undefined && who.active.has( id );
		} );
		if ( !active.length ) return `needs ${q.requiresActive.join( " or " )} in progress`;
	}
	return undefined;
}

/*
================
availableQuests

Quests the character may take now, best first: closest to its level
(the server stops marking quests more than six levels below), then the
most EXP and SP.
================
*/
export function availableQuests( cat: QuestCatalog, who: QuestCharacter ): QuestDef[] {
	return cat.all
		.filter( q => !questRefusal( cat, q, who ) )
		.filter( q => q.level >= who.level - 8 )
		.sort( ( a, b ) =>
			Math.abs( a.level - who.level ) - Math.abs( b.level - who.level ) || (b.exp + b.sp) - (a.exp + a.sp)
		);
}

/*
================
questMonsters

Every monster codename a quest asks to kill or drops its items.
================
*/
export function questMonsters( q: QuestDef ): string[] {
	const out = new Set<string>();
	for ( const o of q.objectives ) {
		for ( const m of o.kill ?? [] ) out.add( m );
		for ( const m of o.drop?.monsters ?? [] ) out.add( m );
	}
	return [ ...out ];
}
