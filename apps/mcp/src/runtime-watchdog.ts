/*
===========================================================================

runtime-watchdog.ts - a character that should be hunting never just stands

A stuck patrol, an escape, a second death, an empty purse or a failed
errand each stopped the hunt and left the character where it was until the
model looked; once for over four hours (owner, 2026-11-28: standing
without attacking or walking is a fault). While a hunt is wanted the
runtime checks that something changes: it starts the hunt again (in
another area when the last one threw the character out), gives up an
errand that changes nothing, and leaves an area that pays nothing. Only a
deliberate stop (sro_hunt_stop, a rule, a time or level limit) ends the
wish; the model's own walk is given longer.

===========================================================================
*/
import { placePoints, walkOrigin } from "./actions";
import { betterArea } from "./areas";
import { distance } from "./geo";
import { type HuntState, WALK_TASK } from "./runtime-shared";
import type { HuntPlan, Runtime } from "./runtime";
import { loadAtlas } from "./tools-guide";
import { traveller } from "./travel";

// This long with nothing changing is acted on: with no hunt, task or follow,
// and after the model walked the character somewhere itself.
const IDLE_ACT_MS = 60000;
const WALKED_ACT_MS = 5 * 60000;
// After an escape the next area is chosen at once: the saved one is where the
// strong attacker waits.
const ESCAPED_ACT_MS = 5000;
const ESCAPED_REASON = /^escaping /;
// A restart that did not help is tried again later each time, up to this.
const BACKOFF_MAX_MS = 10 * 60000;
// The restarts in a row after which the model is told.
const TRIES_BEFORE_ALERT = 3;
// An errand that changes nothing for this long is given up; a hunt that
// neither kills nor gains for this long leaves its area.
const TASK_STALL_MS = 3 * 60000;
const HUNT_STALL_MS = 4 * 60000;
// A character that stays within this of where it was is going nowhere: a walk
// that jittered a few units for four minutes read as moving (play,
// 2026-11-29).
const ROAM = 30;
// A death sends the character to monsters this many levels easier.
const EASIER_LEVELS = 2;
// Stops somebody asked for: the hunt is no longer wanted.
const REST_REASONS = /^(asked to stop|time limit|reached level|rule )/;
const WALKED_REASON = /^asked to walk/;
// Stops that say the area itself threw the character out.
const DIED_REASON = /^character died|^Died /;
const AWAY_REASON = /getting stuck|^escaping |^character died|^Died /;

export interface Watch {
	// A hunt was started and nobody asked for it to end.
	wanted: boolean;
	// Why the last hunt stopped.
	reason: string;
	// What the character showed at its last change, where it was, and when.
	pulse: string;
	at: { x: number; y: number; } | null;
	since: number;
	// The kills and EXP at the hunt's last gain, and when.
	gain: string;
	gainAt: number;
	// Restarts in a row that brought no gain.
	tries: number;
	moving: boolean;
}

export function newWatch(): Watch {
	return { wanted: false, reason: "", pulse: "", at: null, since: 0, gain: "", gainAt: 0, tries: 0, moving: false };
}

/*
================
noteStop

Every stop says why (runtime stopHunt): whether the hunt is still wanted.
================
*/
export function noteStop( w: Watch, reason: string ) {
	w.reason = reason;
	if ( REST_REASONS.test( reason ) ) w.wanted = false;
	w.since = 0;
}

/*
================
pulseOf

What changes while the character gets anything done: what it has killed
and gained, its gold and its bag. Where it is counts apart (ROAM).
================
*/
function pulseOf( rt: Runtime ): string {
	const c = rt.client, p = c.gameplay?.progression;
	const bag = (c.gameplay?.inventory ?? []).reduce( ( sum, i ) => sum + i.quantity + i.slot, 0 );
	return `${c.kills}|${c.expGained}|${p?.gold ?? ""}|${bag}`;
}

/*
================
watchdogTick

True when it took the character (an errand given up, a hunt moved or
started again).
================
*/
export function watchdogTick( this: Runtime, now: number ): boolean {
	const w = this.watch, c = this.client;
	const pulse = pulseOf( this ), here = c.localPosition()?.point;
	const roamed = !!here && (!w.at || Math.hypot( here.x - w.at.x, here.y - w.at.y ) > ROAM);
	if ( pulse !== w.pulse || roamed || !w.since ) {
		w.pulse = pulse;
		w.at = here ? { x: here.x, y: here.y } : null;
		w.since = now;
	}
	const gain = `${c.kills}|${c.expGained}`;
	const gained = gain !== w.gain;
	if ( gained || !this.hunt ) {
		if ( gained && w.gain && this.hunt ) w.tries = 0;
		w.gain = gain;
		w.gainAt = now;
	}
	if ( !w.wanted || w.moving || this.recovery || this.follow || this.held() ) return false;
	// A shop open with no errand: somebody is trading, for a while. A shop
	// left flagged open after a sale silenced the watch through a walk that
	// paced a corner for 17 minutes (play, 2026-11-29).
	if ( c.gameplay?.shop && !this.task && now - w.since < WALKED_ACT_MS ) return false;
	if ( this.task ) {
		if ( now - w.since < TASK_STALL_MS || this.taskAborted ) return false;
		w.since = now;
		c.note( "stuck", `${this.task.name} changed nothing for ${TASK_STALL_MS / 60000} minutes: giving it up` );
		// A walk to the area that goes nowhere is not walked again: another
		// area next (Donwhang west of the oasis, play, 2026-11-29).
		if ( this.task.name.endsWith( WALK_TASK ) && this.task.plan ) {
			this.stuckCentres.push( this.task.plan.center );
			w.reason = "the walk keeps getting stuck";
		}
		this.cancelTask( "no progress" );
		return true;
	}
	const h = this.hunt;
	if ( h ) return this.stalledHunt( h, now );
	const wait = WALKED_REASON.test( w.reason ) ?
		WALKED_ACT_MS :
		ESCAPED_REASON.test( w.reason ) ?
		ESCAPED_ACT_MS :
		IDLE_ACT_MS;
	const backoff = Math.max( wait, Math.min( BACKOFF_MAX_MS, wait * 2 ** w.tries ) );
	const plan = this.lastPlan;
	if ( !plan || now - w.since < backoff ) return false;
	w.tries++;
	w.since = now;
	c.note(
		"hunt",
		`Standing idle${w.reason ? ` since: ${w.reason}` : ""}. Hunting again (sro_hunt_stop to rest)${
			w.tries >= TRIES_BEFORE_ALERT ? `; ${w.tries} restarts without a kill, this needs your attention` : ""
		}`
	);
	if ( AWAY_REASON.test( w.reason ) ) void this.moveOn( plan );
	else this.startHunt( plan );
	return true;
}

/*
================
stalledHunt

A hunt with no kill and no EXP for HUNT_STALL_MS leaves its area, unless
the plan pins it there or the character is resting.
================
*/
export function stalledHunt( this: Runtime, h: HuntState, now: number ): boolean {
	const w = this.watch;
	if ( h.resting || h.returnTo || h.plan.stay || h.plan.targets.length || now - w.gainAt < HUNT_STALL_MS ) {
		return false;
	}
	w.gainAt = now;
	this.client.note(
		"stuck",
		`No kill for ${HUNT_STALL_MS / 60000} minutes: leaving the area around (${h.plan.center.x.toFixed( 0 )}, ${
			h.plan.center.y.toFixed( 0 )
		})`
	);
	void this.leaveStuckArea( h );
	return true;
}

/*
================
moveOn

Start the hunt again somewhere else a walk reaches, easier after a death;
the old plan when no other area is found or the atlas cannot be read, unless
it must move (mustMove: the old area killed twice), which then waits.
================
*/
export async function moveOn( this: Runtime, plan: HuntPlan, mustMove = false ): Promise<void> {
	const w = this.watch, level = this.client.gameplay?.progression?.level;
	w.moving = true;
	let next = plan;
	try {
		const origin = walkOrigin( this.client, this.home );
		if ( level && origin && !plan.stay && !plan.targets.length ) {
			this.stuckCentres.push( plan.center );
			const found = await betterArea( await loadAtlas( this.client ), {
				level: Math.max( 1, level - (DIED_REASON.test( w.reason ) ? EASIER_LEVELS : 0) ),
				origin,
				current: plan.center,
				supply: placePoints( "Herbalist" ),
				...this.areaCaution(),
				window: this.farmWindowNow( level )
			}, this.journeys.lengthFor( () => traveller( this.client ) ) );
			if ( found && distance( found.area.center, plan.center ) > 0 ) {
				next = { ...plan, center: found.area.center, radius: found.area.radius };
			}
		}
	} catch ( error ) {
		this.client.note( "hunt", `Area check: ${error instanceof Error ? error.message : String( error )}` );
	} finally {
		w.moving = false;
		// The search takes a while: the model may have acted meanwhile.
		if ( w.wanted && !this.hunt && !this.task && !this.held() ) {
			if ( mustMove && next === plan ) {
				this.client.note(
					"hunt-stopped",
					"No easier area was found within reach, so the character waits in town: choose one (sro_guide topic=hunt)"
				);
			} else this.startHunt( next );
		}
	}
}
