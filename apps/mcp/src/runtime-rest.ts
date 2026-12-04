/*
===========================================================================

runtime-rest.ts - a resting character struck fights back, then rests on

A hunt stopped on purpose leaves the character where it stands, among the
monsters it was hunting: nothing but potions answered them. A level-90 bow
stopped beside a giant stood a minute and died, 38 potions drunk (play,
2026-12-04). Struck where it stands, it fights what is around it as on a walk
(runtime-walk.ts defenceHunt), or goes to town by scroll when badly hurt, and
then rests again as it was told: the stop stays a stop.

===========================================================================
*/
import { holdsReturnScroll, inTown, recallToTown } from "./actions";
import { pauseHunt } from "./context";
import { distance, type WorldPoint } from "./geo";
import { type HuntState, WALKED_REASON } from "./runtime-shared";
import { defenceHunt } from "./runtime-walk";
import { autoPlan } from "./runtime-watchdog";
import type { HuntPlan, Runtime } from "./runtime";

// Struck this long on one spot it is no blow in passing, and no walk of the
// model's between two clicks; sooner under HURT_PCT. A pause of STRUCK_GAP_MS
// or a step of SPOT ends the count.
const STRUCK_MS = 3000;
const HURT_STRUCK_MS = 1500;
const STRUCK_GAP_MS = 5000;
const SPOT = 2;
const HURT_PCT = 60;
// Under this it leaves by scroll, once in TRIP_GAP_MS: one that does not take
// must not stop it defending itself.
const LEAVE_PCT = 35;
const TRIP_GAP_MS = 60000;

/*
================
Rest

The rest a fight interrupted: that fight, the plan it stands in for, and what
the watchdog knew before it.
================
*/
interface Rest {
	readonly hunt: HuntState;
	readonly base: HuntPlan;
	readonly wanted: boolean;
	readonly reason: string;
}

const rests = new WeakMap<Runtime, Rest>();
const struck = new WeakMap<Runtime, { since: number; last: number; at: WorldPoint; }>();
const tripAt = new WeakMap<Runtime, number>();

function restAs( rt: Runtime, rest: Rest ) {
	rests.delete( rt );
	rt.watch.wanted = rest.wanted;
	rt.watch.reason = rest.reason;
	rt.watch.since = 0;
}

// A hunt is started, by whoever: the rest is over (restDefence notes its own after).
export function endRest( rt: Runtime ) {
	rests.delete( rt );
}

/*
================
restDefence

Each tick, before the watchdog: true when the resting character took up a
fight, or the way out of one.
================
*/
export function restDefence( rt: Runtime, now: number ): boolean {
	const c = rt.client, w = rt.watch, rest = rests.get( rt );
	if ( rest && rt.hunt !== rest.hunt ) {
		// Another hunt was ordered, or a reflex ended this one (a getaway).
		if ( rt.hunt ) rests.delete( rt );
		else {
			if ( rt.task?.plan === rest.base ) rt.task.plan = null;
			restAs( rt, rest );
		}
	}
	if (
		rt.hunt || rt.task || rt.recovery || rt.follow || w.moving || rt.held() || c.gameplay?.moving ||
		!c.inWorld() || c.isDead()
	) return false;
	const striking = rt.attackers();
	if ( !striking.size || !c.tracked().some( e => e.kind === "monster" && striking.has( e.gid ) ) ) return false;
	const me = c.localVitals(), here = c.localPosition()?.point;
	if ( !here || inTown( c ) ) return false;
	const seen = struck.get( rt );
	const same = !!seen && now - seen.last < STRUCK_GAP_MS && distance( seen.at, here ) <= SPOT;
	const since = same ? seen.since : now;
	struck.set( rt, { since, last: now, at: same ? seen.at : here } );
	const pct = me?.maxHp ? (me.hp ?? me.maxHp) * 100 / me.maxHp : 100;
	if ( now - since < (pct < HURT_PCT ? HURT_STRUCK_MS : STRUCK_MS) ) return false;
	struck.delete( rt );
	const base = rt.lastPlan ?? autoPlan( rt, here );
	if ( pct < LEAVE_PCT && holdsReturnScroll( c ) && now - (tripAt.get( rt ) ?? -Infinity) >= TRIP_GAP_MS ) {
		tripAt.set( rt, now );
		c.note( "hunt", `Struck while resting, HP at ${Math.round( pct )}%: back to town by scroll` );
		return rt.runTask(
			"back to town: struck while resting",
			async () => await recallToTown( c ) ? "in town" : "the return scroll did not take",
			false
		);
	}
	const { wanted, reason } = w;
	c.note( "hunt", "Struck while resting: fighting back, then resting again" );
	rt.startHunt( defenceHunt( base, here ), false, base );
	// A hunt that was to go on anyway goes on after the fight.
	if ( rt.hunt && (!wanted || WALKED_REASON.test( reason )) ) {
		rests.set( rt, { hunt: rt.hunt, base, wanted, reason } );
		w.wanted = false;
	}
	return true;
}

/*
================
readReturn

A return scroll asked for by the model or a rule. The server refuses it while a
swing of the character is open: read as it was, beside a giant, it was refused
seven times in a minute (play, 2026-12-04). recallToTown ends the fight first,
and notes the point left for a reverse return. False while an errand runs.
================
*/
export function readReturn( rt: Runtime, slot: number ): boolean {
	if ( rt.task ) return false;
	pauseHunt( rt );
	return rt.runTask( "back to town by scroll", async () => {
		if ( !await recallToTown( rt.client, slot ) ) throw new Error( "the game refused the scroll" );
		return "in town";
	}, false );
}

/*
================
restAgain

Nothing left to fight (patrolTick): true when it was the rest's own fight, and
the character rests again instead of going to the plan's area.
================
*/
export function restAgain( rt: Runtime, h: HuntState ): boolean {
	const rest = rests.get( rt );
	if ( rest?.hunt !== h ) return false;
	rt.stopHunt( "asked to stop: quiet again" );
	restAs( rt, rest );
	return true;
}

/*
================
diedResting

Whether the death ended a rest's own fight: the character revives and rests.
================
*/
export function diedResting( rt: Runtime ): boolean {
	const rest = rests.get( rt );
	if ( !rest ) return false;
	restAs( rt, rest );
	return true;
}
