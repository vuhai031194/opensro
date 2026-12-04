/*
===========================================================================

nav-stride.ts - long routes, planned a stride at a time

The route planner's search gives up on a long way ("search-exhausted") that
it plans stretch by stretch: from Donwhang's gate to a level-35 field 2,030
units off it failed after 13 s, while each half took under 3 s. The walk
back from Jangan then had no way at all, teleport or not (playtest,
2026-11-30). A stride is a planned route to a spot STRIDES ahead toward the
goal, straight first and then to either side. Where the road map knows the way
(road-map.ts), a stride goes along it (roadStride).

===========================================================================
*/
import { fromWorld, toWorld, type WorldPoint } from "./geo";
import type { NavAnswer, NavPose, NavQuery } from "./nav";
import type { RoadMap } from "./road-map";

// A goal farther than this is not asked for whole.
export const FAR_PLAN = 1200;
// Stride lengths and the turns off the straight line (degrees) tried with
// each.
const STRIDES: readonly { length: number; turns: readonly number[]; }[] = [
	{ length: 800, turns: [ 0, 35, -35 ] },
	{ length: 400, turns: [ 0, 60, -60 ] }
];
// A stride must end this much nearer the goal than it started.
const STRIDE_GAIN = 100;
export const EXHAUSTED = "search-exhausted";
// A way over the road map up to this long is planned whole, and so is one near
// in a straight line the map goes far round to (a gate it does not know).
export const ROAD_WHOLE = 700;
const ROAD_ROUND = 2;
// How far along a longer way one stride goes, the second when the planner has
// no route for the first.
const ROAD_STRIDES = [ 600, 300 ] as const;
// A stride ends at least this far off, however long the leg it takes: a spot
// beside the walker is no way on.
const ROAD_STRIDE_LEAST = 60;

export interface Stride {
	readonly route: NavAnswer;
	readonly end: WorldPoint;
}

/*
================
StrideOptions

until (epoch ms) and stop end the search; owner is the surface the walker
at from stands on (surface.ts), which each route is asked from.
================
*/
export interface StrideOptions {
	readonly until?: number;
	readonly stop?: () => boolean;
	readonly owner?: unknown;
	// The planner has no route for the whole way: the road map is followed
	// however short it is (roadStride).
	readonly failed?: boolean;
}

/*
================
strideToward

The planned route to the first stride toward goal that has one; undefined
when none has, when until (epoch ms) has passed, or once stop says so
between searches: a character searched strides for a minute and a half
while a giant struck it (playtest, 2026-11-30).
================
*/
export async function strideToward(
	nav: Pick<NavQuery, "ask">,
	from: NavPose,
	at: WorldPoint,
	goal: { x: number; y: number; },
	options: StrideOptions = {}
): Promise<Stride | undefined> {
	const { until = Infinity, stop, owner } = options;
	const left = Math.hypot( goal.x - at.x, goal.y - at.y );
	const heading = Math.atan2( goal.y - at.y, goal.x - at.x );
	for ( const { length, turns } of STRIDES ) {
		if ( left <= length ) continue;
		for ( const turn of turns ) {
			if ( Date.now() > until || stop?.() ) return undefined;
			const angle = heading + turn * Math.PI / 180;
			const end = { x: at.x + length * Math.cos( angle ), y: at.y + length * Math.sin( angle ), dungeon: false };
			if ( left - Math.hypot( goal.x - end.x, goal.y - end.y ) < STRIDE_GAIN ) continue;
			const wire = fromWorld( end.x, end.y, from.y );
			const pose = { region: wire.regionId, x: wire.x, y: from.y, z: wire.z };
			const ground = await nav.ask( { op: "height", at: pose } );
			if ( !ground.ok || ground.height === undefined ) continue;
			const route = await nav.ask( {
				op: "route",
				smooth: true,
				from,
				to: { ...pose, y: ground.height },
				...(owner === undefined ? {} : { owner })
			} );
			if ( route.ok && route.points?.length ) return { route, end };
		}
	}
	return undefined;
}

/*
================
roadStride

The planned route to a spot some way along the road map's way to goal;
undefined where the map knows none, for a short way, and when the planner has
no route to the spots.
================
*/
export async function roadStride(
	nav: Pick<NavQuery, "ask"> & { readonly roads?: Pick<RoadMap, "way"> | null; },
	from: NavPose,
	at: WorldPoint,
	goal: { x: number; y: number; },
	options: StrideOptions = {}
): Promise<Stride | undefined> {
	const { until = Infinity, stop, owner, failed } = options;
	const way = nav.roads?.way( at, { x: goal.x, y: goal.y, dungeon: false } );
	const left = Math.hypot( goal.x - at.x, goal.y - at.y );
	const whole = way && (way.length <= ROAD_WHOLE || left <= ROAD_WHOLE && way.length > ROAD_ROUND * left);
	if ( !way || whole && !failed ) return undefined;
	const tried = new Set<WorldPoint>();
	for ( const most of ROAD_STRIDES ) {
		if ( Date.now() > until || stop?.() ) return undefined;
		let end = way.points[0]!, length = Math.hypot( end.x - at.x, end.y - at.y );
		for ( const p of way.points.slice( 1 ) ) {
			length += Math.hypot( p.x - end.x, p.y - end.y );
			if ( length > most && Math.hypot( end.x - at.x, end.y - at.y ) >= ROAD_STRIDE_LEAST ) break;
			end = p;
		}
		if ( tried.has( end ) ) break;
		tried.add( end );
		const wire = fromWorld( end.x, end.y, from.y );
		const pose = { region: wire.regionId, x: wire.x, y: from.y, z: wire.z };
		const ground = await nav.ask( { op: "height", at: pose } );
		if ( !ground.ok || ground.height === undefined ) continue;
		const route = await nav.ask( {
			op: "route",
			smooth: true,
			from,
			to: { ...pose, y: ground.height },
			...(owner === undefined ? {} : { owner })
		} );
		if ( route.ok && route.points?.length ) return { route, end };
	}
	return undefined;
}

// Strides one measured walk may take, and the time it may spend on them.
// From Hotan to the Karakoram tunnel, the way to Niya, the first stride
// took 30 s to plan and the whole walk 34 s: at 20 s it read as no walk,
// and the planner sent the walk round by a fortress gate (sro-94,
// 2026-12-01).
const MEASURE_STRIDES = 12;
const MEASURE_MS = 45000;

/*
================
measureByStrides

The length of the walk from one grounded spot to another, planned a stride
at a time until what is left plans whole; null when it does not get there.
================
*/
export async function measureByStrides(
	nav: Pick<NavQuery, "ask">,
	from: NavPose,
	at: WorldPoint,
	to: NavPose,
	goal: WorldPoint
): Promise<number | null> {
	const until = Date.now() + MEASURE_MS;
	let pose = from, here = at, length = 0;
	const add = ( route: NavAnswer ) => {
		for ( const p of route.points! ) {
			const next = toWorld( p.region, p.x, p.z );
			length += Math.hypot( next.x - here.x, next.y - here.y );
			here = next;
			pose = p;
		}
	};
	for ( let stride = 0; stride < MEASURE_STRIDES && Date.now() <= until; stride++ ) {
		if ( Math.hypot( goal.x - here.x, goal.y - here.y ) <= FAR_PLAN ) {
			const rest = await nav.ask( { op: "route", smooth: true, from: pose, to } );
			if ( rest.ok && rest.points?.length ) {
				add( rest );
				return length;
			}
		}
		const next = await strideToward( nav, pose, here, goal, { until } );
		if ( !next ) return null;
		add( next.route );
	}
	return null;
}
