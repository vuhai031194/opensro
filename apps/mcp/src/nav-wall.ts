/*
===========================================================================

nav-wall.ts - a step off a wall the server stopped the walker at

A walk stopped at a wall stands right on it, and the route planned anew from
there begins through that wall: the planner joins its cells, the server clips
the click. On the border of two regions north of Hotan a rider clicked into it
three times and stepped aside blindly twice, ten seconds in all (live,
2026-12-04). The route service's clip is the server's own, so it tells both the
wall and the step from which the way is open.

===========================================================================
*/
import { fromWorld, toWorld } from "./geo";
import type { NavPose, NavQuery } from "./nav";

// A click that stops this near its start went nowhere (map units).
const NO_WAY = 1;
// The steps tried: how far off, the eighth turns off the way on each.
const STEPS = [ 2, 5, 8 ] as const;
const TURNS = [ 0, 1, -1, 2, -2, 3, -3, 4 ] as const;

/*
================
stepOffWall

The spot to step to before the leg that a wall stops at its start; undefined
where none does, and where no step near opens the way. owner is the surface
the walker stands on (surface.ts).
================
*/
export async function stepOffWall(
	nav: Pick<NavQuery, "ask">,
	from: NavPose,
	leg: NavPose,
	owner?: unknown
): Promise<NavPose | undefined> {
	const clip = ( a: NavPose, to: NavPose, on: unknown ) =>
		nav.ask( { op: "clip", from: a, to, ...(on === undefined ? {} : { owner: on }) } );
	const at = toWorld( from.region, from.x, from.z ), end = toWorld( leg.region, leg.x, leg.z );
	// The server's clip has no say under ground.
	if ( at.dungeon || end.dungeon ) return undefined;
	const straight = await clip( from, leg, owner );
	if ( !straight.ok || straight.clear || !straight.rest ) return undefined;
	const rest = toWorld( straight.rest.region, straight.rest.x, straight.rest.z );
	if ( Math.hypot( rest.x - at.x, rest.y - at.y ) > NO_WAY ) return undefined;
	const heading = Math.atan2( end.y - at.y, end.x - at.x );
	for ( const step of STEPS ) {
		for ( const turn of TURNS ) {
			const a = heading + turn * Math.PI / 4;
			const wire = fromWorld( at.x + Math.cos( a ) * step, at.y + Math.sin( a ) * step, from.y );
			const aside = await clip( from, { region: wire.regionId, x: wire.x, y: wire.y, z: wire.z }, owner );
			if ( !aside.clear || !aside.rest ) continue;
			if ( (await clip( aside.rest, leg, aside.owner )).clear ) return aside.rest;
		}
	}
	return undefined;
}
