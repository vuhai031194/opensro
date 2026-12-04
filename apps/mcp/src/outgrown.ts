/*
===========================================================================

outgrown.ts - when a hunting area is too weak, and how far to go for another

At the shard's EXP a character passes an area's monsters in a minute or two:
level 13 to 21 on level 14 tigers in 135 s, and level 1 to 11 on level 1
monsters a quest held it at (owner and playtest, 2026-12-03). Rules timed in
minutes answer too late there, so the levels gained lately (LevelPace) decide
how soon an area is checked, how far above the character the next one lies,
and how far it may be.

===========================================================================
*/
import { type FarmWindow, PLAIN_WINDOW } from "./farm";
import { INT_SPAN } from "./int-farm";
import { tooHard } from "./hard-farm";

// FAST_LEVELS gained inside PACE_MS: levelling fast.
const PACE_MS = 5 * 60000;
const FAST_LEVELS = 3;
// At a shard EXP rate of FAST_RATE or more, a character under YOUNG_LEVEL is
// levelling fast before it has gained a level: at x100 one began with two
// minutes of quest talks and went to level 1 monsters for one of them, at
// level 7 half a minute later (playtest, 2026-12-03).
const FAST_RATE = 20;
const YOUNG_LEVEL = 20;
// Levels ahead while only the rate says so.
const YOUNG_AHEAD = 2;
let shardExpRate = 1;

// The shard's own EXP rate (knowledge-anchors.json), told once at the start.
export function setShardExpRate( rate: number ) {
	shardExpRate = rate;
}

// The next area is chosen for the level the character will have after a trip
// this long, at most AHEAD_MOST above its level now.
const TRIP_MS = 2 * 60000;
const AHEAD_MOST = 3;
// A pace is read over this long at least: two levels in two seconds are one kill.
const PACE_LEAST_MS = 60000;
// Levelling fast, an area this far under the character is left.
const FAST_BELOW = 2;

// The walk an outgrown field is worth leaving for: OUTGROWN_WALK_FLOOR, and
// OUTGROWN_WALK_STEP more for each level its monsters are under beyond two;
// ridden, RIDE_REACH times that in the same time.
const OUTGROWN_WALK_FLOOR = 400;
const OUTGROWN_WALK_STEP = 300;
const RIDE_REACH = 3;

// An outgrown field is kept while it still pays PAYS_SHARE of the best rate
// known and its monsters are under FAR_OUTGROWN levels below.
export const PAYS_SHARE = 0.9;
const FAR_OUTGROWN = 6;

/*
================
LevelPace

When each level was reached, as the runtime saw it.
================
*/
export class LevelPace {
	private reached: { readonly level: number; readonly at: number; }[] = [];

	note( level: number, now: number ) {
		const last = this.reached.at( -1 );
		if ( last?.level === level ) return;
		// A lower level is a death's loss or another character: begin again.
		if ( last && level < last.level ) this.reached = [];
		this.reached = [ ...this.reached.filter( r => now - r.at < PACE_MS ), { level, at: now } ];
	}

	// Levels gained over the last PACE_MS.
	gained( now: number ): number {
		const recent = this.reached.filter( r => now - r.at < PACE_MS );
		return recent.length < 2 ? 0 : recent.at( -1 )!.level - recent[0]!.level;
	}

	private young(): boolean {
		return shardExpRate >= FAST_RATE && (this.reached.at( -1 )?.level ?? YOUNG_LEVEL) < YOUNG_LEVEL;
	}

	fast( now: number ): boolean {
		return this.young() || this.gained( now ) >= FAST_LEVELS;
	}

	// The levels a trip to the next area will gain, AHEAD_MOST at most; 0 when
	// not levelling fast.
	ahead( now: number ): number {
		if ( this.gained( now ) < FAST_LEVELS ) return this.young() ? YOUNG_AHEAD : 0;
		const since = this.reached.find( r => now - r.at < PACE_MS )!.at;
		const perMs = this.gained( now ) / Math.max( PACE_LEAST_MS, now - since );
		return Math.max( 1, Math.min( AHEAD_MOST, Math.round( perMs * TRIP_MS ) ) );
	}
}

/*
================
fastWindow

The monster levels to look for while levelling fast: around where the
character will be when it arrives. The Sun set's window reaches there
already.
================
*/
export function fastWindow( window: FarmWindow, ahead: number ): FarmWindow {
	if ( !ahead || window.capped ) return window;
	if ( window.above > PLAIN_WINDOW.above ) return { ...window, fast: true };
	return {
		below: Math.max( 0, PLAIN_WINDOW.below - ahead ),
		above: Math.max( PLAIN_WINDOW.above, ahead ) + 1,
		sweet: Math.max( PLAIN_WINDOW.sweet + 1, ahead ),
		fast: true
	};
}

/*
================
areaOutgrown

Whether an area's monsters are too weak: further under the character than
its window goes, FAST_BELOW while it levels fast, or, with the Sun set, not
above it at all; or too hard for it (hard-farm.ts). Capped (full INT): more than INT_SPAN under the character,
the owner's 1-5 (2026-11-30); capped by what killed it, under that window.
================
*/
export function areaOutgrown( level: number, mean: number, window: FarmWindow ): boolean {
	// Capped: left too, when its monsters average above the ceiling.
	if ( window.capped ) {
		return mean > level + window.above + 0.5 || level - mean > (window.beaten ? window.below : INT_SPAN) + 0.5;
	}
	if ( window.fast ) return level - mean >= FAST_BELOW;
	if ( window.above > PLAIN_WINDOW.above ) return mean < level + 1;
	return tooHard( window, level, mean ) || level - mean >= window.below + 1;
}

/*
================
outgrownWalk

How far to go for better monsters than ones under levels under the mark. At
x100 EXP a character passed its new field's levels on the way: twenty of
thirty-seven minutes went into walks of 1,500 to 3,100 units, at 4.4 units a
second then, to fields one to five levels better (playtest, 2026-11-30).
================
*/
export function outgrownWalk( under: number, riding = false ): number {
	const walk = Math.max( OUTGROWN_WALK_FLOOR, Math.round( (under - 2) * OUTGROWN_WALK_STEP ) );
	return riding ? walk * RIDE_REACH : walk;
}

/*
================
stillPays

Whether a field is worth keeping though outgrown: its EXP a minute now
against the best known, its own or another spot's. Levels alone said
nothing of that: one archer was moved from a field giving 1.5 million EXP a
minute to fields giving 1.0, another while tigers still gave a level every
two minutes (playtest, 2026-11-30).
================
*/
export function stillPays( below: number, now: number | undefined, best: number ): boolean {
	return below < FAR_OUTGROWN && now !== undefined && now > 0 && best > 0 && now >= PAYS_SHARE * best;
}
