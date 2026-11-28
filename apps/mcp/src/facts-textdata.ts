/*
===========================================================================

facts-textdata.ts - the textdata reads behind the facts

The client data rows facts.ts asks its questions of: levels, items by
codename and a mastery's skill lines with the levels that open them.

===========================================================================
*/
import type { GameTables } from "./knowledge";
import { nameForSkill, text } from "./names";

// ============================================================================
// textdata readers

// leveldata.txt: level, EXP to the next level, mastery SP at that level.
export function levelRows( t: GameTables ): Map<number, { exp: number; sp: number; }> {
	const out = new Map<number, { exp: number; sp: number; }>();
	for ( const r of t.rows( "leveldata.txt" ) ) {
		const level = Number( r[0] );
		if ( Number.isInteger( level ) ) out.set( level, { exp: Number( r[1] ), sp: Number( r[2] ) } );
	}
	if ( !out.size ) throw new Error( "leveldata.txt has no levels" );
	return out;
}

// itemdata columns (enterworld/itemrefs.go, itemgrade.go).
export const ITEM_SERVICE = 0, ITEM_CODENAME = 2, ITEM_REQ_TYPE = 32, ITEM_REQ_LEVEL = 33, ITEM_CLASS = 61;

export function itemRow( t: GameTables, codename: string ): readonly string[] {
	const row = t.family( "itemdata" ).find( r => r[ITEM_CODENAME] === codename );
	if ( !row ) throw new Error( `itemdata has no ${codename}` );
	return row;
}

// skilldata columns: service, id, group, codename, ..., mastery 34, mastery level 36, name key 62.
const SKILL_CODENAME = 3, SKILL_MASTERY = 34, SKILL_MASTERY_LEVEL = 36, SKILL_NAME_KEY = 62;

/*
================
masteryLines

For each codename part (SKILL_CH_FIRE_SHIELD_A_01 -> "SHIELD"), the lowest
mastery level that opens a skill of that line in this mastery, and its
name. A part the mastery lacks comes back without a level.
================
*/
export function masteryLines( t: GameTables, mastery: number, parts: readonly string[] ) {
	const rows = t.family( "skilldata" ).filter( r => r[0] === "1" && Number( r[SKILL_MASTERY] ) === mastery );
	if ( !rows.length ) throw new Error( `skilldata has no skills of mastery ${mastery}` );
	return parts.map( part => {
		let best: readonly string[] | undefined;
		for ( const r of rows ) {
			if ( !r[SKILL_CODENAME].includes( `_${part}_` ) ) continue;
			if ( !best || Number( r[SKILL_MASTERY_LEVEL] ) < Number( best[SKILL_MASTERY_LEVEL] ) ) best = r;
		}
		// Every variant of the line (FIRE_GIGONGSUL_A..F) at its first level:
		// the mastery levels where a new skill of the line opens.
		const opens = [
			...new Set(
				rows
					.filter( r => r[SKILL_CODENAME].includes( `_${part}_` ) && r[SKILL_CODENAME].endsWith( "_01" ) )
					.map( r => Number( r[SKILL_MASTERY_LEVEL] ) )
			)
		].sort( ( a, b ) => a - b );
		return {
			part,
			level: best ? Number( best[SKILL_MASTERY_LEVEL] ) : undefined,
			name: best ? text( best[SKILL_NAME_KEY] ) ?? nameForSkill( best[SKILL_CODENAME] ) : "",
			opens
		};
	} );
}

export type Line = ReturnType<typeof masteryLines>[number];

export function line( lines: readonly Line[], part: string ): Line {
	return lines.find( l => l.part === part )!;
}

export function lineText( l: Line, what: string ): string {
	return l.level === undefined ? `no ${what}` : `${what} from mastery ${l.level} (${l.name})`;
}

/*
================
lineSteps

A line with several skills: "from mastery 30 (Flame Wave - Arrow), with
new ones at 43, 56 and 70".
================
*/
export function lineSteps( l: Line, what: string ): string {
	const later = l.opens.filter( level => level !== l.level );
	if ( l.level === undefined || !later.length ) return lineText( l, what );
	const list = later.length > 1 ? `${later.slice( 0, -1 ).join( ", " )} and ${later.at( -1 )}` : `${later[0]}`;
	return `${lineText( l, what )}, with new ones at ${list}`;
}
