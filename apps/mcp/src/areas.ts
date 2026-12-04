/*
===========================================================================

areas.ts - hunting areas a walk reaches, and when one is outgrown

The spawn atlas ranks areas by straight distance, but the river and the
mountains decide what a character can walk to: the guide sent a level-21
archer to two fields no walk reaches, and the farm it kept lay behind
North-Tiger Mountain, a walk of 2460 units for 1400 in a straight line
(playtest, 2026-11-28). Walks asks the server's planner (through the
route service of its own, nav.ts) how long the walk from a town is and
remembers the answers; the guide (tools-guide.ts) and the hunt's own
move to a better area (runtime areaTick) rank by it.

===========================================================================
*/
import { EXHAUSTED, FAR_PLAN, measureByStrides } from "./nav-stride";
import { readFileSync, writeFileSync } from "node:fs";
import { fromWorld, type WirePose, type WorldPoint, distance, toWorld } from "./geo";
import { type FarmWindow, PLAIN_WINDOW } from "./farm";
import { type AtlasEntry, DISTANCE_SCALE, type HuntArea, huntAreas } from "./guide";
import type { NavQuery } from "./nav";
import type { WalkMap } from "./walk-map";

// Answers are kept per this large a cell of origins (map units).
const ORIGIN_CELL = 200;
// Spawn points this far past a hunt's radius are still its monsters.
const LEVEL_MARGIN = 20;
// A hunt moving itself (betterArea): monsters at most one level above the
// character without the Sun set (farm.ts), a walk at most this long (12 minutes, a ferry on the way: a
// reverse return brings it back from town afterwards), an area at least this
// far from the one it leaves; the first MOVE_CHOICES reached of
// MOVE_CANDIDATES are compared, asked for at most MOVE_BUDGET_MS.
const MOVE_ABOVE = 1;
// A capped window looks at most this far down: monsters 4-6 levels under
// pay 0.9 of the EXP a kill, 7 under 0.4, 9 and more 0.1 (sro_facts
// exp.level-gap), and a kill in one cast is at most twice as quick.
const CAPPED_BELOW_MOST = 6;
// An outgrown area's successor holds monsters at least this much stronger.
const BETTER_BY = 0.5;
// A field another character hunts counts this share of its score: three
// AIs on one field killed under five monsters a minute (playtest,
// 2026-11-30).
const CROWD_COST = 0.4;
// A field by a place trouble was met (risky: a pack on the way; and, when no
// field is clear of trouble, every kind) counts this share of its score.
// Shut outright, 87 shared spots in two hours walled off every field near
// Donwhang and a level-40 character waited in town (playtest, 2026-11-30).
const TROUBLE_COST = 0.3;
// Open ground: walks from an area's centre to its farthest nests, this
// many of them. A walk much longer than the straight line means walls or
// water inside the area; OPEN_LEAST bounds what that costs its score.
const OPEN_PROBES = 2;
const OPEN_LEAST = 0.3;
const MOVE_MAX_WALK = 3500;
// Ridden, as long in minutes: from Donwhang at level 36 the only fields of its
// level lie 6,800 units off by the way round (play, 2026-12-03).
const MOVE_MAX_RIDE = 7500;
const RIDE_GAIN = 2.4;
const MOVE_FAR_ENOUGH = 150;
// A place fled from is kept farther off: strong monsters roam, and a move
// 150 units from one escape ran into the same giant (play, 2026-11-29).
const DANGER_FAR_ENOUGH = 350;
const MOVE_CANDIDATES = 12;
const MOVE_CHOICES = 3;
const MOVE_BUDGET_MS = 120000;
// Levelling fast, a good field now beats the best one a minute later.
const QUICK_CHOICES = 2;
const QUICK_BUDGET_MS = 30000;
const SOON_MS = 1000;
// A leftover group beside a dense field reads as an area of its own and,
// being a few steps nearer, was walked and chosen first: one kill in 1.6
// minutes where 27 nests lay 150 units on (play, 2026-11-29). Areas with
// under this share of the richest candidate's nests are looked at only when
// no richer one is reached.
const DENSE_SHARE = 0.5;

// A walk this long in a straight line is looked up on the road map; a shorter
// one the planner answers at once, to the unit.
const ROAD_ASK = 300;
// A walk from this near the character starts at its feet.
const AT_FEET = 3;

// A walk's length in map units; null when no walk reaches; undefined when
// the route service cannot be asked.
export type Walk = number | null | undefined;

interface KeptWalk {
	readonly walk: number;
}

/*
================
Walks

Walk lengths from the server's planner, one question per origin cell and
goal. An unreachable goal costs the planner up to half a minute, so its
answer (a timeout too) is remembered like any other. With a file the walks
found are kept across restarts: the first route across the map held the
character in town for 106 s after every restart (play, 2026-11-29). "No
walk" answers are not kept there: a search past its time reads the same,
and a kept one shut routes for hours (play, same day).
================
*/
export class Walks {
	private readonly asked = new Map<string, Promise<Walk>>();
	private readonly kept = new Map<string, KeptWalk>();
	// Where the character stands (runtime.ts): its own walks start at its feet. On
	// the bridge of Hotan's west gate the ground under it is the gorge's, 600 down,
	// with no way out: for a smith 200 units off it rode three minutes round by the
	// dock (play, 2026-12-04).
	standing: (() => { readonly point: WorldPoint; readonly wire: WirePose; } | undefined) | undefined;

	// map: the walks worked out beforehand (walk-map.ts), asked first.
	constructor(
		private readonly nav: NavQuery | null,
		private readonly file?: string,
		private readonly map?: Pick<WalkMap, "length"> | null
	) {
		if ( !file ) return;
		try {
			const saved = JSON.parse( readFileSync( file, "utf8" ) ) as Record<string, KeptWalk>;
			for ( const [key, k] of Object.entries( saved ) ) {
				if ( typeof k.walk !== "number" ) continue;
				this.kept.set( key, { walk: k.walk } );
				this.asked.set( key, Promise.resolve( k.walk ) );
			}
		} catch {
			// None saved yet, or unreadable: asked afresh.
		}
	}

	private keep( key: string, walk: number | null ) {
		if ( !this.file || walk === null ) return;
		this.kept.set( key, { walk } );
		try {
			writeFileSync( this.file, JSON.stringify( Object.fromEntries( this.kept ) ) );
		} catch {
			// The answer stays in memory; the next one tries the file again.
		}
	}

	length( from: WorldPoint, to: WorldPoint ): Promise<Walk> {
		const known = this.map?.length( from, to );
		// The walk goes along the road map (nav.ts walkTo): its way counts where
		// the strides the walk map was measured by went round, or nowhere.
		const road = distance( from, to ) > ROAD_ASK ? this.nav?.roads?.way( from, to )?.length : undefined;
		if ( road !== undefined ) return Promise.resolve( Math.min( road, known ?? Infinity ) );
		if ( known !== undefined ) return Promise.resolve( known );
		const key = `${Math.round( from.x / ORIGIN_CELL )},${Math.round( from.y / ORIGIN_CELL )}>${
			Math.round( to.x )
		},${Math.round( to.y )}`;
		let walk = this.asked.get( key );
		if ( !walk ) {
			walk = this.ask( from, to ).then( answer => {
				if ( answer === undefined ) this.asked.delete( key );
				else this.keep( key, answer );
				return answer;
			} );
			this.asked.set( key, walk );
		}
		return walk;
	}

	private async ask( from: WorldPoint, to: WorldPoint ): Promise<Walk> {
		const nav = this.nav;
		if ( !nav?.available() || from.dungeon || to.dungeon ) return undefined;
		// A long walk, and one the search gave up on, is measured a stride at
		// a time (nav-stride.ts).
		const me = this.standing?.(), feet = me && !me.point.dungeon && distance( me.point, from ) <= AT_FEET;
		const start = feet ?
			{ region: me.wire.regionId, x: me.wire.x, y: me.wire.y, z: me.wire.z } :
			await onGround( nav, from );
		const strides = async () => await measureByStrides( nav, start, from, await onGround( nav, to ), to );
		if ( distance( from, to ) > FAR_PLAN ) return await strides();
		const route = await nav.ask( { op: "route", smooth: true, from: start, to: await onGround( nav, to ) } );
		if ( route.status === EXHAUSTED ) return await strides();
		if ( route.ok && route.points?.length ) {
			let length = 0, at = from;
			for ( const p of route.points ) {
				const next = toWorld( p.region, p.x, p.z );
				length += distance( at, next );
				at = next;
			}
			return length;
		}
		// An error is the service's trouble, but a search past its time is an
		// answer: nobody walks there.
		return route.error && !/timed out/.test( route.error ) ? undefined : null;
	}
}

// A map point on the ground, as the route service takes it.
async function onGround( nav: NavQuery, p: WorldPoint ) {
	const wire = fromWorld( p.x, p.y, 0 );
	const pose = { region: wire.regionId, x: wire.x, y: 0, z: wire.z };
	const h = await nav.ask( { op: "height", at: pose } );
	return { ...pose, y: h.ok && h.height !== undefined ? h.height : 0 };
}

/*
================
routeBetween

The route between two outdoor points, its turning points only.
================
*/
export async function routeBetween( nav: NavQuery, from: WorldPoint, to: WorldPoint ) {
	return await nav.ask( {
		op: "route",
		smooth: true,
		from: await onGround( nav, from ),
		to: await onGround( nav, to )
	} );
}

/*
================
soon

The walk's length, or unknown after SOON_MS when it is wanted soon: levelling
fast, a search of some seconds from the middle of a field costs more than
the way through town it may save.
================
*/
export function soon( walk: Promise<Walk>, wanted: boolean ): Promise<Walk> {
	return wanted ? within( walk, SOON_MS ) : walk;
}

// The answer, or undefined after ms.
export function within<T>( answer: Promise<T>, ms: number ): Promise<T | undefined> {
	return Promise.race( [
		answer,
		new Promise<undefined>( resolve => setTimeout( () => resolve( undefined ), ms ).unref() )
	] );
}

/*
================
walkScore

An area's atlas score with its straight distance replaced by the walk.
================
*/
export function walkScore( area: HuntArea, walk: number ): number {
	return area.score * (1 + area.distance / DISTANCE_SCALE) / (1 + walk / DISTANCE_SCALE);
}

export interface ReachedArea {
	readonly area: HuntArea;
	// Undefined when the route service could not say.
	readonly walk: number | undefined;
}

export interface Reach {
	// Areas a walk reaches (a ferry or gate on the way counted), nearest first.
	readonly reached: readonly ReachedArea[];
	readonly unreached: readonly HuntArea[];
	// Left when enough were found or the time ran out.
	readonly unchecked: readonly HuntArea[];
}

/*
================
reachableAreas

Ask the walk to each area, the nearest first, until want of them are
reached or budgetMs is spent: a far area no walk reaches costs the planner
half a minute and starved the near ones behind it (playtest, 2026-11-28). A
question still open then goes on and is remembered.
================
*/
export async function reachableAreas(
	areas: readonly HuntArea[],
	from: WorldPoint,
	walks: Pick<Walks, "length">,
	limits: { readonly want: number; readonly budgetMs: number; }
): Promise<Reach> {
	const reached: ReachedArea[] = [], unreached: HuntArea[] = [], unchecked: HuntArea[] = [];
	const deadline = Date.now() + limits.budgetMs;
	const late = Symbol( "late" );
	for ( const area of [ ...areas ].sort( ( a, b ) => a.distance - b.distance ) ) {
		if ( reached.length >= limits.want || Date.now() >= deadline ) {
			unchecked.push( area );
			continue;
		}
		let timer: ReturnType<typeof setTimeout> | undefined;
		const walk = await Promise.race( [
			walks.length( from, area.center ),
			new Promise<typeof late>( resolve => {
				timer = setTimeout( () => resolve( late ), deadline - Date.now() );
			} )
		] );
		clearTimeout( timer );
		if ( walk === late ) unchecked.push( area );
		else if ( walk === null ) unreached.push( area );
		else reached.push( { area, walk } );
	}
	return { reached, unreached, unchecked };
}

/*
================
areaLevel

The mean level of the spawn points a hunt at center covers; undefined
where the atlas has none.
================
*/
export function areaLevel( atlas: readonly AtlasEntry[], center: WorldPoint, radius: number ): number | undefined {
	let sum = 0, count = 0;
	for ( const entry of atlas ) {
		for ( const p of entry.points ) {
			if ( distance( toWorld( p.regionId, p.x, p.z ), center ) > radius + LEVEL_MARGIN ) continue;
			sum += entry.level;
			count++;
		}
	}
	return count ? sum / count : undefined;
}

/*
================
speciesAround

The species with spawn points a hunt at center covers.
================
*/
export function speciesAround( atlas: readonly AtlasEntry[], center: WorldPoint, radius: number ): Set<number> {
	const found = new Set<number>();
	for ( const entry of atlas ) {
		if ( entry.points.some( p => distance( toWorld( p.regionId, p.x, p.z ), center ) <= radius + LEVEL_MARGIN ) ) {
			found.add( entry.refObjId );
		}
	}
	return found;
}

/*
================
openness

How straight the walks inside an area are, OPEN_LEAST to 1; 1 where the
route service cannot say.
================
*/
export async function openness( area: HuntArea, walks: Pick<Walks, "length"> ): Promise<number> {
	const far = [ ...area.points ]
		.sort( ( a, b ) => distance( b, area.center ) - distance( a, area.center ) )
		.slice( 0, OPEN_PROBES );
	let sum = 0, count = 0;
	for ( const point of far ) {
		const straight = distance( area.center, point ), walk = await walks.length( area.center, point );
		if ( walk === undefined || straight < 1 ) continue;
		sum += walk === null ? OPEN_LEAST : Math.max( OPEN_LEAST, Math.min( 1, straight / Math.max( walk, 1 ) ) );
		count++;
	}
	return count ? sum / count : 1;
}

/*
================
betterArea

The best area for the level that a walk of at most MOVE_MAX_WALK (or maxWalk) reaches
from origin, other than the ones around current and avoid; undefined when none does
or the route service cannot say.
================
*/
export async function betterArea(
	atlas: readonly AtlasEntry[],
	q: {
		readonly level: number;
		readonly origin: WorldPoint;
		readonly current: WorldPoint;
		readonly supply: readonly WorldPoint[];
		// Centres to keep away from too (patrols that stuck there).
		readonly avoid?: readonly WorldPoint[];
		// Places fled from, and the species fled from more than once: areas
		// with those are taken only when there is no other.
		readonly fled?: readonly { readonly x: number; readonly y: number; }[];
		readonly shun?: ReadonlySet<number>;
		// The monster levels to look for first (farm.ts).
		readonly window?: FarmWindow;
		// The longest walk worth taking, under MOVE_MAX_WALK (riding: MOVE_MAX_RIDE).
		readonly maxWalk?: number;
		// The character rides there (mount.ts).
		readonly riding?: boolean;
		// Answer soon (outgrown.ts): fewer fields, their ground not probed.
		readonly quick?: boolean;
		// The mean monster level an area must beat (the outgrown one's).
		readonly better?: number;
		// The fields other characters hunt now: shared, they score CROWD_COST.
		readonly crowd?: readonly { readonly x: number; readonly y: number; readonly radius: number; }[];
		// Places that only lower the score of the fields by them (TROUBLE_COST).
		readonly risky?: readonly { readonly x: number; readonly y: number; }[];
	},
	walks: Pick<Walks, "length">
): Promise<{ area: HuntArea; walk: number; } | undefined> {
	const strong = q.window && (q.window.capped || q.window.easy || q.window.above > PLAIN_WINDOW.above) ?
		q.window :
		undefined;
	const levels = strong ?
		{ below: strong.below, above: strong.above, sweet: strong.sweet } :
		{ above: MOVE_ABOVE };
	const near = huntAreas( atlas, {
		level: q.level,
		from: q.origin,
		...levels,
		limit: MOVE_CANDIDATES,
		maxDistance: MOVE_MAX_WALK,
		supply: q.supply
	} ).filter( a =>
		(q.better === undefined || (a.minLevel + a.maxLevel) / 2 > q.better + BETTER_BY) &&
		[ q.current, ...(q.avoid ?? []) ].every( left => distance( a.center, left ) > MOVE_FAR_ENOUGH ) &&
		(q.fled ?? []).every( f => Math.hypot( a.center.x - f.x, a.center.y - f.y ) > DANGER_FAR_ENOUGH )
	);
	const calm = near.filter( a => !a.species.some( s => q.shun?.has( s.refObjId ) ) );
	const areas = calm.length ? calm : near;
	const richest = Math.max( 0, ...areas.map( a => a.anchors ) );
	const dense = ( a: HuntArea ) => a.anchors >= richest * DENSE_SHARE;
	const most = q.riding ? MOVE_MAX_RIDE : MOVE_MAX_WALK;
	const deadline = Date.now() + (q.quick ? QUICK_BUDGET_MS : MOVE_BUDGET_MS);
	const scored: { area: HuntArea; walk: number; score: number; }[] = [];
	for ( const group of [ areas.filter( dense ), areas.filter( a => !dense( a ) ) ] ) {
		const { reached } = await reachableAreas( group, q.origin, walks, {
			want: q.quick ? QUICK_CHOICES : MOVE_CHOICES,
			budgetMs: Math.max( 0, deadline - Date.now() )
		} );
		for ( const r of reached ) {
			if ( r.walk === undefined || r.walk > Math.min( q.maxWalk ?? Infinity, most ) ) continue;
			const crowded = (q.crowd ?? []).some( s =>
				Math.hypot( r.area.center.x - s.x, r.area.center.y - s.y ) <= r.area.radius + s.radius
			);
			const risky = (q.risky ?? []).some( s =>
				Math.hypot( r.area.center.x - s.x, r.area.center.y - s.y ) <= DANGER_FAR_ENOUGH
			);
			const score = walkScore( r.area, q.riding ? r.walk / RIDE_GAIN : r.walk ) *
				(q.quick ? 1 : await openness( r.area, walks )) * (crowded ? CROWD_COST : 1) *
				(risky ? TROUBLE_COST : 1);
			scored.push( { area: r.area, walk: r.walk, score } );
		}
		if ( scored.length ) break;
	}
	const best = scored.sort( ( a, b ) => b.score - a.score )[0];
	if ( best ) return { area: best.area, walk: best.walk };
	// A capped window never goes up: it looks further down instead, once.
	if ( strong?.capped && strong.below < CAPPED_BELOW_MOST ) {
		return betterArea( atlas, { ...q, window: { ...strong, below: CAPPED_BELOW_MOST } }, walks );
	}
	// Nothing for a strong character within reach, or nothing easier: the
	// ordinary window.
	if ( strong && !strong.capped ) return betterArea( atlas, { ...q, window: undefined }, walks );
	const troubled = [ ...(q.avoid ?? []), ...(q.fled ?? []) ];
	if ( !troubled.length ) return undefined;
	// Nothing clear of trouble: the fields by it count again at TROUBLE_COST,
	// rather than stay on monsters outgrown (play, 2026-11-29: level 66
	// stayed on level 62 with the next field shut by one giant seen there)
	// or wait in town (idle is a fault, owner).
	return betterArea( atlas, { ...q, fled: [], avoid: [], risky: [ ...(q.risky ?? []), ...troubled ] }, walks );
}
