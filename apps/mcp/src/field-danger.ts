/*
===========================================================================

field-danger.ts - what says that a field is too much for this character

A single strong monster is runtime-escape.ts's: kited, left or fled from. Here
are the fields whose ordinary monsters do it: the species that killed the
character or drove it off, the retreats that follow each other too fast,
how long after one no stronger field is looked for, and how strong a field may be
after two. And when a fight is lost while the instant return scroll still saves.

===========================================================================
*/
import { holdsInstantReturn } from "./actions";
import type { TrackedEntity } from "./client";
import type { FarmWindow } from "./farm";
import { DANGERS_KEPT, recentDangers } from "./runtime-escape";
import { heldField } from "./runtime-farm";
import { type HuntState, workingPlan } from "./runtime-shared";
import type { Runtime } from "./runtime";
import type { Danger } from "./store";

/*
================
noteKillers / stillKills

Ordinary monsters that struck as this character died, or drove it off for good:
fields of theirs are its last choice for KILLER_MS, or until KILLER_LEVELS more.
Killed by the mages of Niya, a level-79 bow was sent to the next field of the
same mages and died again (play, 2026-12-04). Only its own: another's armour
and level are not these.
================
*/
const KILLER_MS = 60 * 60000;
const KILLER_LEVELS = 3;

export function noteKillers( rt: Runtime, at: { x: number; y: number; }, foes: readonly TrackedEntity[] ) {
	const level = rt.client.gameplay?.progression?.level, now = Date.now();
	if ( !level ) return;
	const plain = foes.filter( f => f.kind === "monster" && !f.rank );
	const species = new Set( plain.map( f => f.raw.refObjId ) );
	const levels = plain.flatMap( f => f.level === undefined ? [] : [ f.level ] );
	const mean = levels.length ? { foes: levels.reduce( ( a, b ) => a + b, 0 ) / levels.length } : {};
	rt.dangers = [
		...recentDangers( rt.dangers, now ),
		...[ ...species ].map( s => ({
			x: Math.round( at.x ),
			y: Math.round( at.y ),
			at: now,
			species: s,
			level,
			...mean
		}) )
	].slice( -DANGERS_KEPT );
}

export function stillKills( d: Danger, level: number, now: number ): boolean {
	return !!d.species && !!d.level && now - d.at < KILLER_MS && level < d.level + KILLER_LEVELS;
}

/*
================
beatenWindow

The monster levels left to a character that ordinary monsters beat (killed, or
drove to the scroll) twice within BEATEN_PAIR_MS: BEATEN_BY under the weakest of
them, at most BEATEN_MOST under itself, as a kill eight levels under pays a
quarter. It lasts as long as the dangers are kept (six hours), or KILLER_LEVELS
levels. A level-90 bow died three times in fifty minutes of levels 85 to 88, each
time sent on to a field "for its level" (play, 2026-12-04). Undefined: not beaten.
================
*/
const BEATEN_PAIR_MS = 2 * 60 * 60000;
// A death this soon after being driven off is the same fight.
const SAME_FIGHT_MS = 60000;
const BEATEN_BY = 2;
const BEATEN_MOST = 7;
// This many levels are looked through below the ceiling.
const BEATEN_SPAN = 4;

export function beatenWindow( dangers: readonly Danger[], level: number, now: number ): FarmWindow | undefined {
	const fights: { at: number; foes: number; }[] = [];
	const rows = recentDangers( dangers, now ).flatMap( d =>
		d.foes !== undefined && d.level !== undefined && level < d.level + KILLER_LEVELS ?
			[ { at: d.at, foes: d.foes } ] :
			[]
	);
	for ( const d of rows.sort( ( a, b ) => a.at - b.at ) ) {
		const last = fights.at( -1 );
		if ( last && d.at - last.at < SAME_FIGHT_MS ) last.foes = Math.min( last.foes, d.foes );
		else fights.push( d );
	}
	const counted = fights.filter( ( f, i ) =>
		[ fights[i - 1], fights[i + 1] ].some( o => !!o && Math.abs( o.at - f.at ) < BEATEN_PAIR_MS )
	);
	if ( !counted.length ) return undefined;
	const ceiling = Math.floor( Math.min( ...counted.map( f => f.foes ) ) ) - BEATEN_BY - level;
	const above = Math.min( 0, Math.max( -BEATEN_MOST, ceiling ) );
	return { below: BEATEN_SPAN - above, above, sweet: above, capped: true, beaten: true };
}

/*
================
winningFast

HP falling fast, whether the fight is lost with the instant return scroll still
in time: under LOST_PCT, by how many strike. The scroll takes a second, and up to
two more pass before the character's own shot ends. In one day three or
more struck a level-90 bow with HP falling fast seven times: the two over 65% it
lived, of the five under that it died three, two to seven seconds later, getting
clear first with the scroll unread (play, 2026-12-04).
================
*/
const LOST_PCT = [ 20, 20, 35, 65 ] as const;

export function winningFast( rt: Runtime, striking: number, pct: number ): boolean {
	return pct < LOST_PCT[Math.min( striking, LOST_PCT.length - 1 )]! && holdsInstantReturn( rt.client );
}

/*
================
tooManyRetreats

Whether this retreat from a crowd is the RETREATS_MOST-th in RETREATS_MS in a
field the character has not held before: the next one was its death, four
retreats in 45 s (play, 2026-12-04). A pinned hunt stays its player's choice.
================
*/
export const RETREATS_MOST = 3;
const RETREATS_MS = 2 * 60000;
const retreats = new WeakMap<Runtime, number[]>();

export function tooManyRetreats( rt: Runtime, h: HuntState, now: number ): boolean {
	const plan = workingPlan( h );
	const lately = [ ...(retreats.get( rt ) ?? []).filter( t => now - t < RETREATS_MS ), now ];
	retreats.set( rt, lately );
	if ( lately.length < RETREATS_MOST || plan.stay || plan.targets?.length || heldField( rt, plan.center ) ) {
		return false;
	}
	retreats.delete( rt );
	return true;
}

/*
================
calmAt

When this character has gone CALM_MS without a retreat or a death, 0 once it
has: till then a field it has outgrown by levels alone is no reason to go to a
stronger one. Driven off by three monsters of level 83, a level-86 bow was sent
on to 85-87 twelve seconds later, and off again (play, 2026-12-04).
================
*/
const CALM_MS = 5 * 60000;

export function calmAt( rt: Pick<Runtime, "scares" | "deathTimes">, now: number ): number {
	const calm = Math.max( 0, ...rt.scares, ...rt.deathTimes ) + CALM_MS;
	return calm > now ? calm : 0;
}
