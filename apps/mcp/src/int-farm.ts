/*
===========================================================================

int-farm.ts - the monsters a full-INT build farms: one cast each

Owner, 2026-11-30: a full-INT character farms monsters at or below its
level, never above, for the most EXP a minute, preferring monsters about
1-5 levels under (SWEET_UNDER). One cast a kill is no hard target: at this
gear it came only about 8 levels under, where a kill pays 0.25 of the EXP
or less. The ceiling starts at the character's own level. When too many
normal monsters near it take a second cast, it goes STEP levels down, at
most STEP_MOST; it comes one level back up after LEVELS_PER_STEP_BACK
level-ups, as skills and gear grow.

===========================================================================
*/
import type { FarmWindow } from "./farm";

// Monster levels farmed below the ceiling, and never more than BELOW_MOST
// under the character: 4-6 levels under pay 0.9 of the EXP a kill, 7 under
// 0.4 and 9 under 0.1 (sro_facts exp.level-gap), and one cast instead of
// two is at most twice the kills. A level-38 character went down to 27
// (playtest, 2026-11-30).
export const INT_SPAN = 5;
const BELOW_MOST = 6;
// The level gap the area search likes best: 3 under still pays the full
// EXP a kill (sro_facts exp.level-gap), and the monsters die quicker.
const SWEET_UNDER = 3;
// Kills near the ceiling judged at once, and the share of them one cast
// must have killed.
const SAMPLE = 12;
const ONE_SHOT_SHARE = 0.7;
// A kill counts when its monster is this near the ceiling or above: weaker
// ones die to one cast and say nothing about it.
const NEAR_CEILING = 2;
const STEP = 2;
// Measured, the ceiling 2 under paid 7-9% of the level a minute, the field
// 8 under 0.6-1.8% (INT runs, 2026-11-30).
const STEP_MOST = 2;
const LEVELS_PER_STEP_BACK = 3;
// A field paying under this share of the level a minute is left for one
// with stronger monsters (lowPay): at levels 42-49, fields 0-5 under paid
// 3.5-13%, one 8 under 0.6-1.8% (INT runs, 2026-11-30).
const LOW_PAY_PCT = 3;

// A normal monster killed: its level and the casts that hit it.
export interface KillHits {
	readonly level: number;
	readonly hits: number;
}

export interface IntFarm {
	// Levels the ceiling sits under the character's own.
	step: number;
	// Kills already judged (the client's running count).
	judged: number;
	// The character's level when the step last changed.
	level: number;
}

export function newIntFarm(): IntFarm {
	return { step: 0, judged: 0, level: 0 };
}

export function intWindow( step: number ): FarmWindow {
	// 0 - step, not -step: a negative zero is no level.
	return {
		below: Math.max( step, Math.min( step + INT_SPAN, BELOW_MOST ) ),
		above: 0 - step,
		sweet: Math.min( 0 - step, -SWEET_UNDER ),
		capped: true
	};
}

/*
================
judgeKills

Move the ceiling by the kills since the last judgement. kills holds the
latest ones, count all of them ever. What changed, in words; undefined
when nothing did.
================
*/
export function judgeKills(
	farm: IntFarm,
	kills: readonly KillHits[],
	count: number,
	level: number
): string | undefined {
	if ( farm.step > 0 && level - farm.level >= LEVELS_PER_STEP_BACK ) {
		farm.step--;
		farm.level = level;
		farm.judged = count;
		return `${LEVELS_PER_STEP_BACK} levels up: farming one level higher again, monsters up to Lv ${
			level - farm.step
		}`;
	}
	const ceiling = level - farm.step;
	const fresh = count - farm.judged;
	const near = (fresh > 0 ? kills.slice( -fresh ) : []).filter( k =>
		k.level >= ceiling - NEAR_CEILING && k.level <= level
	);
	if ( near.length < SAMPLE ) return undefined;
	farm.judged = count;
	const once = near.filter( k => k.hits <= 1 ).length;
	if ( once >= near.length * ONE_SHOT_SHARE || farm.step >= STEP_MOST ) return undefined;
	farm.step = Math.min( STEP_MOST, farm.step + STEP );
	farm.level = level;
	return `Only ${once} of ${near.length} normal monsters near Lv ${ceiling} died to one cast: farming monsters up to Lv ${
		level - farm.step
	} for faster kills`;
}

/*
================
lowPay

Why a field is left when its measured EXP a minute is under LOW_PAY_PCT of
the EXP the level needs; undefined while it pays more or is not measured.
================
*/
export function lowPay( perMinute: number | undefined, need: number | undefined ): string | undefined {
	if ( perMinute === undefined || !need ) return undefined;
	const pct = perMinute / need * 100;
	return pct < LOW_PAY_PCT ? `EXP here is only ${pct.toFixed( 1 )}% of the level a minute` : undefined;
}
