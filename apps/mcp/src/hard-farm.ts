/*
===========================================================================

hard-farm.ts - a field whose monsters take too many casts is too high

For every build but full INT, which has its own ceiling (int-farm.ts), and
the Sun set's higher window (farm.ts). A kill costs about 1.7 s to find and
reach a monster and 1.5 s a cast, and monsters up to 3 levels under the
character still pay the full EXP (sro_facts exp.level-gap). So when normal
monsters near the level take HARD_CASTS or more, the next fields are sought a
little under it: a bow at level 64-68 made 1.4-1.8 million EXP a minute where
a kill took 4 casts or more, 1.9-2.6 million where it took about 2, two to
five levels under; 103 kills at 3.3 to 3.6 casts still paid a quarter less
(play, 2026-12-03). A new weapon or LEVELS_TO_TRY more
levels end it, and the fields near the level are tried again.

===========================================================================
*/
import type { FarmWindow } from "./farm";
import type { KillHits } from "./int-farm";
import { type FarmSpot, spotMonsterLevel, spotRate } from "./spots";

// The kills judged at once, and the mean casts that make a field too hard. One
// field gave 2.0 to 4.8 over a dozen kills, by Berserk and by how many stood
// around (play, 2026-12-03): a few minutes of kills say more.
const SAMPLE = 36;
const HARD_CASTS = 3.2;
// A kill counts when its monster is this near the level or above.
const NEAR_LEVEL = 2;
const LEVELS_TO_TRY = 5;
// A field is above the window when its monsters average this much over it.
const ABOVE_BY = 0.5;

export const EASY_WINDOW: FarmWindow = { below: 4, above: 0, sweet: -2, easy: true };

export interface HardFarm {
	easy: boolean;
	// Kills already judged (the client's running count).
	judged: number;
	// The level and the weapon when the easier fields were chosen.
	level: number;
	weapon: string | undefined;
}

export function newHardFarm(): HardFarm {
	return { easy: false, judged: 0, level: 0, weapon: undefined };
}

/*
================
judgeHard

Whether easier fields are wanted, by the latest kills (kills holds them,
count all of them ever). What changed, in words; undefined when nothing did.
================
*/
export function judgeHard(
	farm: HardFarm,
	kills: readonly KillHits[],
	count: number,
	level: number,
	weapon: string | undefined
): string | undefined {
	if ( farm.easy ) {
		if ( weapon === farm.weapon && level - farm.level < LEVELS_TO_TRY ) return undefined;
		farm.easy = false;
		farm.judged = count;
		return `${
			weapon === farm.weapon ? `${LEVELS_TO_TRY} levels up` : "A new weapon"
		}: monsters around your level are tried again`;
	}
	const fresh = count - farm.judged;
	const near = (fresh > 0 ? kills.slice( -fresh ) : []).filter( k => k.level >= level - NEAR_LEVEL );
	if ( near.length < SAMPLE ) return undefined;
	farm.judged = count;
	const casts = near.reduce( ( sum, k ) => sum + k.hits, 0 ) / near.length;
	if ( casts < HARD_CASTS ) return undefined;
	farm.easy = true;
	farm.level = level;
	farm.weapon = weapon;
	return `Monsters around your level take ${
		casts.toFixed( 1 )
	} casts each: the next fields are sought 1-4 levels under you, for more EXP a minute`;
}

export function tooHard( window: FarmWindow, level: number, mean: number ): boolean {
	return !!window.easy && mean > level + window.above + ABOVE_BY;
}

/*
================
hardPays

Whether a hard field, measured at rate, pays at least what the fields at or
under the character's level did (spots, those of its level now): it is kept.
None measured yet: one is tried.
================
*/
export function hardPays( spots: readonly FarmSpot[], rate: number | undefined, level: number ): boolean {
	const easier = spots.filter( p => (spotMonsterLevel( p ) ?? Infinity) <= level );
	return rate !== undefined && easier.length > 0 && easier.every( p => rate >= spotRate( p ) );
}
