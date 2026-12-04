/*
===========================================================================

no-way.ts - a field the walk found no route to, when a fight begins it anew

A walk that fails twice gives its field up (runtime-walk.ts runTask). A fight on
the way ends the walk and starts another, its failures forgotten: under a cliff
by the field it wanted, a bow went to and fro for six minutes and four fights
(play, 2026-12-04).

===========================================================================
*/
import { fmtPoint } from "./context";
import { distance, type WorldPoint } from "./geo";
import { noteTrouble } from "./runtime-escape";
import type { HuntPlan, Runtime } from "./runtime";

// Shut in on a floor with no way off ("sealed") says nothing of the field.
const NO_ROUTE = /: no route \((?!sealed)/;
const NO_WAY_MS = 10 * 60000;
const noWays = new WeakMap<Runtime, { to: WorldPoint; at: number; }>();

// Why the walk to plan's field failed, if for want of a route.
export function noteNoWay( rt: Runtime, plan: HuntPlan, why: string ) {
	if ( NO_ROUTE.test( why ) ) noWays.set( rt, { to: plan.center, at: Date.now() } );
}

// A walk somebody orders is walked whatever came of the last.
export function forgetNoWay( rt: Runtime ) {
	noWays.delete( rt );
}

/*
================
noWayThere

Whether a walk to this field, begun anew, found no route within NO_WAY_MS: then
another area is looked for, as after a second failure. One that stays or names
its targets is the player's choice, and is walked again.
================
*/
export function noWayThere( rt: Runtime, plan: HuntPlan ): boolean {
	const no = noWays.get( rt );
	if (
		!no || plan.stay || plan.targets.length || Date.now() - no.at > NO_WAY_MS || distance( no.to, plan.center ) > 1
	) return false;
	noWays.delete( rt );
	noteTrouble( rt, plan.center, "stuck" );
	rt.client.note( "hunt", `No way to ${fmtPoint( plan.center )} was found: it is kept as stuck; another area next` );
	rt.watch.reason = "the walk there failed";
	void rt.moveOn( plan, true );
	return true;
}
