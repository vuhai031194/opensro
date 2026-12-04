/*
===========================================================================

way-danger.ts - strong monsters on the way to a field

A field is chosen by its own monsters; what stands beside the road there is
not in its line. A level-39 archer was sent from Hotan to a level-43 field
through a valley of level 46 and died on the way (play, 2026-12-03). The
route is laid over the shard's spawn atlas, and the hunt's start names what
it passes.

===========================================================================
*/
import { routeBetween, within } from "./areas";
import { distance, toWorld, type WorldPoint } from "./geo";
import type { AtlasEntry } from "./guide";
import type { NavQuery } from "./nav";
import { ROAD_WHOLE } from "./nav-stride";
import { STRONG_LEVELS } from "./runtime-control";

// A nest this near the road sees the walker.
const WAY_NEAR = 35;
// The field's own monsters, and those just beside it, are no road's.
const FIELD_MARGIN = 80;
const ASK_MS = 4000;

export interface StrongOnWay {
	readonly name: string;
	readonly level: number;
	readonly at: WorldPoint;
}

/*
================
offRoad

How far p lies from the road, a line of points.
================
*/
export function offRoad( p: WorldPoint, road: readonly WorldPoint[] ): number {
	let best = road.length ? distance( p, road[0]! ) : Infinity;
	for ( let i = 1; i < road.length; i++ ) {
		const a = road[i - 1]!, b = road[i]!, dx = b.x - a.x, dy = b.y - a.y, span = dx * dx + dy * dy;
		const t = span ? Math.min( 1, Math.max( 0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / span ) ) : 0;
		best = Math.min( best, Math.hypot( a.x + dx * t - p.x, a.y + dy * t - p.y ) );
	}
	return best;
}

/*
================
strongOnWay

The strongest monsters STRONG_LEVELS or more over the character beside the
road, the field at its end left out; undefined with none.
================
*/
export function strongOnWay(
	atlas: readonly AtlasEntry[],
	road: readonly WorldPoint[],
	q: { readonly level: number; readonly goal: WorldPoint; readonly radius: number; }
): StrongOnWay | undefined {
	let worst: StrongOnWay | undefined;
	for ( const entry of atlas ) {
		if ( entry.level < q.level + STRONG_LEVELS || entry.level <= (worst?.level ?? 0) ) continue;
		const at = entry.points.map( p => toWorld( p.regionId, p.x, p.z ) ).find( p =>
			!p.dungeon && distance( p, q.goal ) > q.radius + FIELD_MARGIN && offRoad( p, road ) <= WAY_NEAR
		);
		if ( at ) worst = { name: entry.name, level: entry.level, at };
	}
	return worst;
}

/*
================
askStrongOnWay

strongOnWay for the walk from one point to a field: a long one by the road map,
the way it will be walked, else when the route service answers within ASK_MS.
================
*/
export async function askStrongOnWay(
	nav: NavQuery | null,
	atlas: readonly AtlasEntry[],
	from: WorldPoint,
	q: { readonly level: number; readonly goal: WorldPoint; readonly radius: number; }
): Promise<StrongOnWay | undefined> {
	if ( !nav?.available() || from.dungeon || q.goal.dungeon ) return undefined;
	const way = nav.roads?.way( from, q.goal );
	if ( way && way.length > ROAD_WHOLE ) return strongOnWay( atlas, [ from, ...way.points ], q );
	const route = await within( routeBetween( nav, from, q.goal ), ASK_MS );
	if ( !route?.ok || !route.points?.length ) return undefined;
	return strongOnWay( atlas, [ from, ...route.points.map( p => toWorld( p.region, p.x, p.z ) ) ], q );
}
