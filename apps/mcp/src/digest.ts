/*
===========================================================================

digest.ts - sro_wait's event list: news one by one, the routine counted

A hunt journals every kill, pickup, potion and gain (the EXP, skill EXP
and gold a kill paid) as an event of its own: about 40 lines a 50 s wait,
nearly all alike (playtest, 2026-11-27: "a big event dump" on every
call). The wait lists the events that may need a decision and counts the
routine ones in a line, unless it asked for a routine kind by name
(until) or for everything (all).

===========================================================================
*/

import type { AiEvent } from "./client";

// Kinds counted rather than listed. A loot event is routine only as a
// pickup line (ROUTINE_LOOT): the rare-drop note asks for an action.
export const ROUTINE_KINDS: ReadonlySet<string> = new Set( [ "kill", "loot", "potion", "gain", "shop" ] );
const ROUTINE_LOOT =
	/^(?:Obtained (.+?) x(\d+) \(slot|Pet picked up (.+?) x(\d+)$|Gold \+(\d+) |Picked up (\d+) gold )/;
const KILLED = / was killed$/;
// A sale's line (client.ts): a town trip makes dozens in a second or two,
// and listed they buried the rest of the wait (playtest, 2026-11-28).
const SALE = /^Gold \+(\d+) from a sale/;
// The names named in the count line, most frequent first.
const NAMES_SHOWN = 4;

export interface DigestOptions {
	readonly until: readonly string[];
	readonly all: boolean;
	// The listed events shown at most (the newest).
	readonly limit: number;
}

/*
================
routine

Whether the wait counts this event rather than listing it.
================
*/
function routine( e: AiEvent, o: DigestOptions ): boolean {
	if ( o.all || !ROUTINE_KINDS.has( e.kind ) || o.until.includes( e.kind ) ) return false;
	if ( e.kind === "shop" ) return SALE.test( e.text );
	return e.kind !== "loot" || ROUTINE_LOOT.test( e.text );
}

/*
================
tally

"Young Tiger ×5, Tiger" from the names, most frequent first.
================
*/
function tally( names: ReadonlyMap<string, number> ): string {
	const rows = [ ...names ].sort( ( a, b ) => b[1] - a[1] );
	const shown = rows.slice( 0, NAMES_SHOWN ).map( ( [name, n] ) => n > 1 ? `${name} ×${n}` : name );
	if ( rows.length > NAMES_SHOWN ) shown.push( `${rows.length - NAMES_SHOWN} more` );
	return shown.join( ", " );
}

function add( names: Map<string, number>, name: string, n = 1 ) {
	names.set( name, (names.get( name ) ?? 0) + n );
}

/*
================
digestEvents

The lines of a wait's answer: the listed events (the newest o.limit, with
how many older ones were left out), then one line counting the routine
ones.
================
*/
export function digestEvents( events: readonly AiEvent[], o: DigestOptions ): string[] {
	const listed = events.filter( e => !routine( e, o ) ), counted = events.filter( e => routine( e, o ) );
	const lines = listed.slice( -o.limit ).map( e =>
		`#${e.seq} ${new Date( e.at ).toLocaleTimeString( "en-GB" )} [${e.kind}] ${e.text}`
	);
	if ( listed.length > o.limit ) lines.unshift( `(${listed.length - o.limit} older events omitted)` );
	if ( !counted.length ) return lines;
	const kills = new Map<string, number>(), items = new Map<string, number>();
	let gold = 0, pickups = 0, potions = 0, gains = 0, sales = 0, sold = 0;
	for ( const e of counted ) {
		if ( e.kind === "kill" ) add( kills, e.text.replace( KILLED, "" ) );
		else if ( e.kind === "potion" ) potions++;
		else if ( e.kind === "gain" ) gains++;
		else if ( e.kind === "shop" ) {
			sales++;
			sold += Number( SALE.exec( e.text )?.[1] ?? 0 );
		} else {
			pickups++;
			const m = ROUTINE_LOOT.exec( e.text );
			if ( m?.[5] || m?.[6] ) gold += Number( m[5] ?? m[6] );
			else if ( m ) add( items, m[1] ?? m[3], Number( m[2] ?? m[4] ) );
		}
	}
	const parts: string[] = [];
	const killCount = [ ...kills.values() ].reduce( ( a, b ) => a + b, 0 );
	if ( killCount ) parts.push( `${killCount} kill${killCount > 1 ? "s" : ""} (${tally( kills )})` );
	if ( pickups ) {
		const what = [ ...(gold ? [ `${gold} gold` ] : []), ...(items.size ? [ tally( items ) ] : []) ];
		parts.push( `${pickups} pickup${pickups > 1 ? "s" : ""}${what.length ? ` (${what.join( ", " )})` : ""}` );
	}
	if ( sales ) parts.push( `${sales} sale${sales > 1 ? "s" : ""} (+${sold} gold)` );
	if ( potions ) parts.push( `${potions} HP potion${potions > 1 ? "s" : ""} drunk` );
	if ( gains ) parts.push( `${gains} EXP/gold gain line${gains > 1 ? "s" : ""}` );
	lines.push( `Also: ${parts.join( ", " )} (all=true lists them).` );
	return lines;
}
