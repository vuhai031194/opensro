/*
===========================================================================

runtime-stall.ts - a hunt that neither moves nor hurts its target

Part of the runtime (runtime.ts): each function runs with the Runtime as its
this, and the class binds it by name. Split from runtime-combat.ts, which
keeps the fight itself. stallTick sees the stall, steps up to the target
once (stepAround) and leaves it when that does not help; a step walks
before the hunt presses again (stepHolds).

===========================================================================
*/
import type { TrackedEntity } from "./client";
import { distance, fromWorld, type WorldPoint } from "./geo";
import { lineTo } from "./nav";
import { LINE_DETOUR_MAX, WALLED_ATTACKER_MS } from "./runtime-combat";
import { stallSeen } from "./runtime-control";
import { leaveDeadGround } from "./runtime-field";
import { type HuntState, shootingDry } from "./runtime-shared";
import type { Runtime } from "./runtime";

// A fight with no step taken (STALL_MOVED) and no HP off the target: after
// STALL_RETRY_MS, a little over one attack's swing, the hunter steps up to
// it for a clear shot, once per target, and attacks again; a target already
// stepped to, or still unhurt after STALL_GIVE_UP_MS, is left (stallTick).
const STALL_RETRY_MS = 2500;
const STALL_GIVE_UP_MS = 7000;
const STALL_MOVED = 1;

// A step toward a target holds the presses this long at most, or until its
// walk ends: a press sent at once replaced the step's move, and the step
// never left the spot; 331 "no damage while standing still" in one round
// (sro-62, 2026-12-01).
const STEP_HOLD_MS = 3000;

/*
================
stepHolds

Whether a step sent toward a target (stepAround) still walks: held until
the walk has begun and ended, or STEP_HOLD_MS.
================
*/
function stepHolds( rt: Runtime, h: HuntState, now: number ): boolean {
	const hold = h.stepHold;
	if ( !hold ) return false;
	const moving = !!rt.client.gameplay?.moving;
	if ( moving ) hold.started = true;
	if ( now < hold.until && (moving || !hold.started) ) return true;
	h.stepHold = undefined;
	return false;
}

/*
================
stallTick

The hunter neither moves nor hurts its target: something is wrong (owner,
2026-11-28: standing still without attacking must be seen and handled at
once; the hunt waited TARGET_TIMEOUT_MS on a target no shot reached).
Mostly the shot is blocked with no word from the server: 39 stalls of 7 s
in half an hour (play, 2026-11-29), so the hunter now closes in first, then
leaves the target and notes it as stuck. True when it stepped or left.
================
*/
export function stallTick(
	this: Runtime,
	h: HuntState,
	target: TrackedEntity,
	here: WorldPoint,
	now: number
): boolean {
	// A step toward the target walks before the next press (STEP_HOLD_MS).
	if ( stepHolds( this, h, now ) ) return true;
	// Hurt counts by its HP, or by hits when the server never sent the HP.
	const s = h.stall, hits = this.client.hitsOn?.get( target.gid ) ?? 0;
	if ( !s || s.gid !== target.gid || s.hp !== target.hp || s.hits !== hits || distance( here, s.at ) > STALL_MOVED ) {
		h.stall = { gid: target.gid, hp: target.hp, hits, at: here, since: now, retried: false };
		return false;
	}
	const still = now - s.since;
	// Closed in on it once already and still no hurt: waiting longer is waste.
	const stepped = h.steppedTo === target.gid;
	if ( still >= STALL_GIVE_UP_MS || stepped && still >= STALL_RETRY_MS ) {
		h.skipped.add( target.gid );
		this.walledUntil.set( target.gid, now + WALLED_ATTACKER_MS );
		h.target = 0;
		h.stall = null;
		this.client.note(
			"stuck",
			`No damage on ${target.name} for ${Math.round( still / 1000 )} s while standing still (${
				stallSeen( h, target, here, now )
			}): taking another target`
		);
		// Shots missed for want of arrows say nothing about the ground.
		if ( !shootingDry( this.client.gameplay?.inventory ?? [] ) ) leaveDeadGround( this, h, here, now );
		return true;
	}
	if ( !s.retried && still >= STALL_RETRY_MS ) {
		h.stall = { gid: target.gid, hp: target.hp, hits, at: here, since: now, retried: true };
		h.steppedTo = target.gid;
		// The next stall counts from the step; the attack follows when the
		// walker stands again (huntTick).
		h.lastAttackAt = 0;
		void this.stepAround( h, target );
		return true;
	}
	return false;
}

/*
================
stepAround

A target behind something: walk the route service's way around (its
first corner), not a straight click into the wall; leave it at once when
there is no way or the way is far longer than the line.
================
*/
export async function stepAround( this: Runtime, h: HuntState, target: TrackedEntity ) {
	const c = this.client, here = c.localPosition();
	if ( !here ) return;
	const line = await lineTo( c, this.deps.nav, target.pos ).catch( () => undefined );
	if ( this.hunt !== h || h.target !== target.gid ) return;
	const straight = distance( here.point, target.pos );
	if (
		line && !line.clear &&
		(!line.corner || (line.route ?? Infinity) > LINE_DETOUR_MAX * Math.max( straight, 1 ))
	) {
		this.wallSkipped( h, target.gid, target.name );
		return;
	}
	const to = line && !line.clear && line.corner ? line.corner : target.pos;
	c.command( { kind: "move", destination: fromWorld( to.x, to.y, here.height ) } );
	h.stepHold = { until: Date.now() + STEP_HOLD_MS, started: false };
}
