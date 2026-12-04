/*
===========================================================================

runtime-stay.ts - a hunt told to stay, once its field is outgrown

Part of the runtime (runtime.ts). A player's stay is kept while the field
still pays; far under the character it is said aloud, and from
STAY_DROPPED_BEHIND it is let go of, running or resumed, so the hunt moves
itself (runtime-field.ts leaveArea).

===========================================================================
*/
import { areaLevel } from "./areas";
import type { HeadlessClient } from "./client";
import type { HuntPlan, Runtime } from "./runtime";
import { type HuntState, workingPlan } from "./runtime-shared";
import { loadAtlas } from "./tools-guide";

// A hunt told to stay is spoken of from this many levels over its monsters,
// and lets go of stay from STAY_DROPPED_BEHIND, running or resumed (warnStay,
// resumedPlan): there a kill pays 0.4 of its EXP or less, and a level-54
// hybrid held at 48 by a resumed stay died five times (playtest, 2026-11-30).
const STAY_OUTGROWN = 6;
const STAY_DROPPED_BEHIND = 7;

/*
================
stayOutgrown

What to say of a hunt told to stay whose monsters are far under the
character, or undefined. The choice stands; it is only said aloud: a saved
plan with stay held a level-14 archer on level-1 monsters for 18 minutes,
each resume bringing it back (playtest, 2026-11-30).
================
*/
export function stayOutgrown( level: number, mean: number ): string | undefined {
	if ( level - mean < STAY_OUTGROWN ) return undefined;
	// Seven levels under, a kill falls from 0.9 of its EXP to 0.4 at one level-up:
	// from 8.3 million a minute to 1.5 (sro_facts exp.level-gap; play, 2026-12-04).
	const falls = Math.ceil( mean + STAY_DROPPED_BEHIND );
	return `This hunt is told to stay, but its monsters average level ${
		Math.round( mean )
	} and you are level ${level}: ${
		level >= falls ?
			"a kill here pays 0.4 of its EXP or less" :
			`from level ${falls} a kill here pays 0.4 of its EXP or less, so have the next field and its gear ready`
	}. Start another with sro_hunt_start (center from sro_guide topic=hunt), without stay and without resume`;
}

/*
================
resumedPlan

A saved plan as resume takes it up: its stay is dropped when its monsters
are far under the character by now (stayOutgrown), since the choice was
made at another level, or by the quests that once moved such a plan. The
note says so; undefined when the plan is taken as saved.
================
*/
export async function resumedPlan(
	c: HeadlessClient,
	plan: HuntPlan,
	level: number
): Promise<{ plan: HuntPlan; note?: string; }> {
	if ( !plan.stay || plan.targets.length ) return { plan };
	try {
		const mean = areaLevel( await loadAtlas( c ), plan.center, plan.radius );
		if ( mean === undefined || level - mean < STAY_DROPPED_BEHIND ) return { plan };
		return {
			plan: { ...plan, stay: false },
			note: `Its monsters average level ${
				Math.round( mean )
			} and you are level ${level}, so stay is dropped: the hunt moves itself to a better area`
		};
	} catch {
		// No atlas: nothing to judge by.
		return { plan };
	}
}

/*
================
warnStay

stayOutgrown's alert, once for each area and level band; from
STAY_DROPPED_BEHIND the hunt goes on without stay and moves itself.
================
*/
export async function warnStay( this: Runtime, h: HuntState, level: number ) {
	const key = `${Math.round( h.plan.center.x )},${Math.round( h.plan.center.y )}:${
		Math.floor( level / STAY_OUTGROWN )
	}`;
	if ( this.stayWarned === key ) return;
	try {
		const mean = areaLevel( await loadAtlas( this.client ), h.plan.center, h.reach );
		const words = mean === undefined ? undefined : stayOutgrown( level, mean );
		if ( !words || this.hunt !== h || this.stayWarned === key ) return;
		this.stayWarned = key;
		if ( mean !== undefined && level - mean >= STAY_DROPPED_BEHIND && !h.plan.targets.length ) {
			this.client.note(
				"hunt",
				`Its monsters average level ${
					Math.round( mean )
				} and you are level ${level}, so stay is dropped: the hunt moves itself to a better area`
			);
			this.startHunt( { ...workingPlan( h ), stay: false } );
			return;
		}
		this.client.note( "alert", words );
	} catch ( error ) {
		this.client.note( "hunt", `Area check: ${error instanceof Error ? error.message : String( error )}` );
	}
}

/*
================
noteKept

Once a hunt, why a field under the character's level is not left
(runtime-field.ts paysStill): kept without a word, it looked like a move that
never came (play, 2026-12-03).
================
*/
const keptTold = new WeakSet<HuntState>();

export function noteKept( rt: Runtime, h: HuntState, below: number, rate: number ) {
	if ( keptTold.has( h ) ) return;
	keptTold.add( h );
	rt.client.note(
		"hunt",
		`Monsters here are ${Math.round( below )} levels under you, but no field known pays more than its ${
			Math.round( rate )
		} EXP a minute: staying`
	);
}
