/*
===========================================================================

spots.ts - the farm spots a character remembers

Owner, 2026-11-27: "lưu lại các vị trí farm tốt" (remember the good farm
spots). Each hunt's area is sampled while it runs (runtime spotTick): the
minutes spent, the kills and the deaths there, at the character's level.
A spot is the plan's centre; hunts within SPOT_MERGE of one add to it.
A thin area (runtime thinArea) moves to the best spot for the level, and
the status lists them for the model and the owner. Kept in the
character's playbook (store.ts).

===========================================================================
*/

export interface FarmSpot {
	readonly x: number;
	readonly y: number;
	// The search radius last used there (the plan's, or its widening).
	readonly radius: number;
	// The character's level when it last farmed there.
	readonly level: number;
	readonly minutes: number;
	readonly kills: number;
	readonly deaths: number;
	readonly seenAt: string;
}

export interface SpotSample {
	readonly x: number;
	readonly y: number;
	readonly radius: number;
	readonly level: number;
	readonly minutes: number;
	readonly kills: number;
	readonly deaths: number;
}

// Hunts whose centres lie this close are one spot.
const SPOT_MERGE = 40;
// The spots kept, the most recently farmed first.
const SPOTS_KEPT = 30;
// A spot counts for a level this many levels either side of the level it
// was farmed at, and once it has this many minutes behind it.
export const SPOT_LEVEL_BAND = 4;
export const SPOT_MIN_MINUTES = 5;
// A death there weighs as this many minutes of hunting without a kill.
const SPOT_DEATH_MINUTES = 10;

/*
================
recordSpot

Add a sample to the spot it falls in (or a new one), newest first.
================
*/
export function recordSpot( spots: readonly FarmSpot[], s: SpotSample, seenAt: string ): FarmSpot[] {
	const i = spots.findIndex( p => Math.hypot( p.x - s.x, p.y - s.y ) <= SPOT_MERGE );
	const old = i >= 0 ? spots[i] : undefined;
	const spot: FarmSpot = {
		x: old ? old.x : Math.round( s.x ),
		y: old ? old.y : Math.round( s.y ),
		radius: Math.round( s.radius ),
		level: s.level,
		minutes: Math.round( ((old?.minutes ?? 0) + s.minutes) * 10 ) / 10,
		kills: (old?.kills ?? 0) + s.kills,
		deaths: (old?.deaths ?? 0) + s.deaths,
		seenAt
	};
	return [ spot, ...spots.filter( ( _, j ) => j !== i ) ].slice( 0, SPOTS_KEPT );
}

/*
================
spotRate

Kills a minute there, a death counted as SPOT_DEATH_MINUTES lost.
================
*/
export function spotRate( spot: FarmSpot ): number {
	const minutes = spot.minutes + spot.deaths * SPOT_DEATH_MINUTES;
	return minutes > 0 ? spot.kills / minutes : 0;
}

/*
================
spotsFor

The spots proven for a level (SPOT_MIN_MINUTES or more, within
SPOT_LEVEL_BAND), best first.
================
*/
export function spotsFor( spots: readonly FarmSpot[], level: number ): FarmSpot[] {
	return spots.filter( p => p.minutes >= SPOT_MIN_MINUTES && Math.abs( p.level - level ) <= SPOT_LEVEL_BAND )
		.sort( ( a, b ) => spotRate( b ) - spotRate( a ) );
}

/*
================
spotText
================
*/
export function spotText( spot: FarmSpot ): string {
	return `(${spot.x}, ${spot.y}) radius ${spot.radius}: ${spotRate( spot ).toFixed( 1 )} kills/min over ${
		Math.round( spot.minutes )
	} min at level ${spot.level}${spot.deaths ? `, ${spot.deaths} death${spot.deaths > 1 ? "s" : ""}` : ""}`;
}
