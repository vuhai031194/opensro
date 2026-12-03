/*
===========================================================================

spots.ts - the farm spots a character remembers

Owner, 2026-11-27: "lưu lại các vị trí farm tốt" (remember the good farm
spots). Each hunt's area is sampled while it runs (runtime spotTick): the
minutes spent, the kills, the EXP and the deaths there, the killed
monsters' levels, at the character's level. A spot is the plan's centre;
hunts within SPOT_MERGE of one add to it. A thin area (runtime thinArea)
moves to the best spot for the level, and the status lists them for the
model and the owner. Kept in the character's playbook (store.ts).

A spot is ranked by EXP a minute, not kills: kills ranked a level 18 on
level 10-14 tigers, ~1% of a level a minute, for two hours (playtest,
2026-11-27). Its monsters SPOT_UNDER_MOST or more levels under the
character drop it. A
spot remembers about SPOT_WINDOW_MINUTES, the newest weighing most: an
area thinned by other hunters showed "6.2 kills/min" from an hour before
while it gave 1.7.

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
	// The EXP gained there. Spots saved before it was counted lack it, and
	// are not offered until farmed again.
	readonly exp?: number;
	// The killed monsters' levels added up, over levelKills kills.
	readonly levelSum?: number;
	readonly levelKills?: number;
	// Measured with a premium ticket running: it doubles the EXP, so rates with
	// and without one are not compared (knownBetter).
	readonly premium?: boolean;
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
	readonly exp: number;
	readonly levelSum: number;
	readonly levelKills: number;
	readonly premium?: boolean;
}

// Hunts whose centres lie this close are one spot.
const SPOT_MERGE = 40;
// The spots kept, the most recently farmed first.
const SPOTS_KEPT = 30;
// A spot counts for a level this many levels either side of the level it
// was farmed at, and once it has this many minutes behind it.
export const SPOT_LEVEL_BAND = 4;
export const SPOT_MIN_MINUTES = 5;
// A spot not farmed for this long is not offered: monsters thin out and
// others come, and one listed at 669,000 EXP a minute gave no kill in 2.5
// minutes (playtest, 2026-11-30).
export const SPOT_FRESH_MS = 2 * 60 * 60000;
// A known spot paying this share more than here is worth the move
// (knownBetter), this far from here and from places to avoid.
const KNOWN_BETTER = 1.25;
// Farmed at up to this many levels under the character: an INT farms 1-8
// under, and its best spots were 5-8 under at level 57 (sro-62, 2026-12-01).
const KNOWN_LEVELS_BELOW = 8;
const KNOWN_AWAY = 150;
// Monsters this many levels or more under the character: the area is too
// weak for one levelling fast (guide.ts DEFAULT_BELOW is 2).
export const SPOT_MONSTERS_BELOW = 3;
// Monsters this many levels or more under the character pay less than the spot
// measured (0.4 of the EXP a kill at 7 under, sro_facts exp.level-gap): it is
// not offered. At three under, the best field of a level-69 bow, 2.3 million EXP
// a minute, left its list as it levelled, for one of 1.5 (play, 2026-12-03).
export const SPOT_UNDER_MOST = 6;
// A spot remembers about this many minutes: each new sample shrinks the
// older ones' share to fit (an older quarter hour weighs about a third).
export const SPOT_WINDOW_MINUTES = 15;
// A death there weighs as this many minutes of hunting without a kill.
const SPOT_DEATH_MINUTES = 10;

/*
================
recordSpot

Add a sample to the spot it falls in (or a new one), newest first. The
spot's older totals are scaled down so that, with the sample, they cover
at most SPOT_WINDOW_MINUTES. A spot saved before EXP was counted, or
measured with a premium ticket where none runs now, starts again.
================
*/
export function recordSpot( spots: readonly FarmSpot[], s: SpotSample, seenAt: string ): FarmSpot[] {
	const i = spots.findIndex( p => Math.hypot( p.x - s.x, p.y - s.y ) <= SPOT_MERGE );
	const found = i >= 0 ? spots[i] : undefined;
	const old = found?.exp !== undefined && !!found.premium === !!s.premium ? found : undefined;
	const keep = old && old.minutes > 0 ?
		Math.min( 1, Math.max( 0, SPOT_WINDOW_MINUTES - s.minutes ) / old.minutes ) :
		0;
	const sum = ( was: number | undefined, add: number ) => round( (was ?? 0) * keep + add );
	const spot: FarmSpot = {
		x: found ? found.x : Math.round( s.x ),
		y: found ? found.y : Math.round( s.y ),
		radius: Math.round( s.radius ),
		level: s.level,
		minutes: sum( old?.minutes, s.minutes ),
		kills: sum( old?.kills, s.kills ),
		deaths: sum( old?.deaths, s.deaths ),
		exp: Math.round( (old?.exp ?? 0) * keep + s.exp ),
		levelSum: sum( old?.levelSum, s.levelSum ),
		levelKills: sum( old?.levelKills, s.levelKills ),
		...(s.premium ? { premium: true } : {}),
		seenAt
	};
	return [ spot, ...spots.filter( ( _, j ) => j !== i ) ].slice( 0, SPOTS_KEPT );
}

function round( n: number ): number {
	return Math.round( n * 10 ) / 10;
}

/*
================
spotMinutes

The minutes a spot is judged over: a death counts as SPOT_DEATH_MINUTES
lost.
================
*/
function spotMinutes( spot: FarmSpot ): number {
	return spot.minutes + spot.deaths * SPOT_DEATH_MINUTES;
}

/*
================
spotRate / spotKillRate

EXP and kills a minute there.
================
*/
export function spotRate( spot: FarmSpot ): number {
	const minutes = spotMinutes( spot );
	return minutes > 0 ? (spot.exp ?? 0) / minutes : 0;
}

export function spotKillRate( spot: FarmSpot ): number {
	const minutes = spotMinutes( spot );
	return minutes > 0 ? spot.kills / minutes : 0;
}

/*
================
spotMonsterLevel

The killed monsters' mean level there, when known.
================
*/
export function spotMonsterLevel( spot: FarmSpot ): number | undefined {
	return spot.levelKills && spot.levelSum ? spot.levelSum / spot.levelKills : undefined;
}

/*
================
spotsFor

The spots proven for a level (SPOT_MIN_MINUTES or more with EXP counted,
within SPOT_LEVEL_BAND, monsters fewer than SPOT_UNDER_MOST levels
under it), best EXP a minute first.
================
*/
export function spotsFor( spots: readonly FarmSpot[], level: number, now?: number ): FarmSpot[] {
	return spots.filter( p => {
		if ( now !== undefined && Date.parse( p.seenAt ) < now - SPOT_FRESH_MS ) return false;
		const monsters = spotMonsterLevel( p );
		return p.exp !== undefined && p.minutes >= SPOT_MIN_MINUTES && Math.abs( p.level - level ) <= SPOT_LEVEL_BAND &&
			(monsters === undefined || level - monsters < SPOT_UNDER_MOST);
	} ).sort( ( a, b ) => spotRate( b ) - spotRate( a ) );
}

/*
================
knownBetter

The best spot this character measured lately, farmed at up to
KNOWN_LEVELS_BELOW levels under its level or SPOT_LEVEL_BAND over, that
paid KNOWN_BETTER times the rate here or more, away from here and from
avoid; undefined when none. An INT character stayed on a field fallen to
568k EXP a minute with its own spot of 812k a walk away (playtest,
2026-11-30).
================
*/
export function knownBetter(
	spots: readonly FarmSpot[],
	q: {
		readonly level: number;
		readonly now: number;
		readonly here: { readonly x: number; readonly y: number; };
		readonly rate: number;
		readonly avoid: readonly { readonly x: number; readonly y: number; }[];
		readonly premium?: boolean;
		// The share of rate that is worth the move, KNOWN_BETTER by default.
		readonly share?: number;
	}
): FarmSpot | undefined {
	const away = ( p: FarmSpot, o: { readonly x: number; readonly y: number; } ) =>
		Math.hypot( p.x - o.x, p.y - o.y ) > KNOWN_AWAY;
	// Its measured pay says what its monsters' levels would guess
	// (spotsFor leaves out the ones far under the character).
	return spots.filter( p =>
		p.exp !== undefined && p.minutes >= SPOT_MIN_MINUTES && !!p.premium === !!q.premium &&
		p.level >= q.level - KNOWN_LEVELS_BELOW &&
		p.level <= q.level + SPOT_LEVEL_BAND &&
		Date.parse( p.seenAt ) >= q.now - SPOT_FRESH_MS && spotRate( p ) >= q.rate * (q.share ?? KNOWN_BETTER) &&
		away( p, q.here ) && q.avoid.every( o => away( p, o ) )
	).sort( ( a, b ) => spotRate( b ) - spotRate( a ) )[0];
}

/*
================
spotText
================
*/
export function spotText( spot: FarmSpot ): string {
	const monsters = spotMonsterLevel( spot ), deaths = Math.round( spot.deaths );
	return `(${spot.x}, ${spot.y}) radius ${spot.radius}: ${Math.round( spotRate( spot ) )} EXP/min, ${
		spotKillRate( spot ).toFixed( 1 )
	} kills/min${monsters !== undefined ? `, monsters Lv ${Math.round( monsters )}` : ""} over the last ${
		Math.round( spot.minutes )
	} min at level ${spot.level}${deaths ? `, ${deaths} death${deaths > 1 ? "s" : ""}` : ""}`;
}
