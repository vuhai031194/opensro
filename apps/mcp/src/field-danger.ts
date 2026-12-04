/*
===========================================================================

field-danger.ts - what says that a field is too much for this character

A single strong monster is runtime-escape.ts's: kited, left or fled from. Here
are the fields whose ordinary monsters do it: the species that killed the
character or drove it off, the retreats that follow each other too fast, and
how long after one no stronger field is looked for.

===========================================================================
*/
import type { TrackedEntity } from "./client";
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
	const species = new Set( foes.filter( f => f.kind === "monster" && !f.rank ).map( f => f.raw.refObjId ) );
	rt.dangers = [
		...recentDangers( rt.dangers, now ),
		...[ ...species ].map( s => ({ x: Math.round( at.x ), y: Math.round( at.y ), at: now, species: s, level }) )
	].slice( -DANGERS_KEPT );
}

export function stillKills( d: Danger, level: number, now: number ): boolean {
	return !!d.species && !!d.level && now - d.at < KILLER_MS && level < d.level + KILLER_LEVELS;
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
