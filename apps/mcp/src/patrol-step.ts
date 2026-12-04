/*
===========================================================================

patrol-step.ts - a patrol's click, unless it ends shut in

A patrol clicks straight at its next nest. Twice in a minute one led over a
rock with a floor of its own and no way off (sro-navquery traps.go), and only a
return scroll got the character out (play, 2026-12-04). The route service walks
the click as the server will; one that ends shut in is not made, and the patrol
goes to its next point.

===========================================================================
*/
import { fromWorld, type WorldPoint } from "./geo";
import type { HuntState } from "./runtime-shared";
import type { Runtime } from "./runtime";
import { keepSurface } from "./surface";

const asking = new WeakSet<HuntState>();

export async function patrolStep( rt: Runtime, h: HuntState, to: WorldPoint, height: number ): Promise<void> {
	const c = rt.client, nav = rt.deps.nav, destination = fromWorld( to.x, to.y, height );
	if ( !nav?.available() || to.dungeon ) {
		c.command( { kind: "move", destination } );
		return;
	}
	if ( asking.has( h ) ) return;
	asking.add( h );
	try {
		const from = c.localPosition()?.wire, owner = await keepSurface( c, nav );
		const walk = from && await nav.ask( {
			op: "steps",
			from: { region: from.regionId, x: from.x, y: from.y, z: from.z },
			to: { region: destination.regionId, x: destination.x, y: destination.y, z: destination.z },
			...(owner === undefined ? {} : { owner })
		} );
		// Asked in a few milliseconds, a fight may have begun in them.
		if ( rt.hunt !== h || h.target || rt.task || rt.held() || c.isDead() ) return;
		if ( walk?.trap ) {
			h.patrolIndex++;
			h.patrolBest = Infinity;
			h.patrolBestAt = Date.now();
			return;
		}
		c.command( { kind: "move", destination } );
	} catch {
		// Out of the world meanwhile: the next tick sees it.
	} finally {
		asking.delete( h );
	}
}
