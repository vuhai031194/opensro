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
import { fromWorld, type WorldPoint, distance, toWorld } from "./geo";
import { type AtlasEntry, DISTANCE_SCALE, type HuntArea, huntAreas } from "./guide";
import type { NavQuery } from "./nav";

// Answers are kept per this large a cell of origins (map units).
const ORIGIN_CELL = 200;
// Spawn points this far past a hunt's radius are still its monsters.
const LEVEL_MARGIN = 20;
// A hunt moving itself (betterArea): monsters at most this far above the
// character, a walk at most this long (12 minutes, a ferry on the way: a
// reverse return brings it back from town afterwards), an area at least this
// far from the one it leaves; the first MOVE_CHOICES reached of
// MOVE_CANDIDATES are compared, asked for at most MOVE_BUDGET_MS.
const MOVE_ABOVE = 1;
const MOVE_MAX_WALK = 3500;
const MOVE_FAR_ENOUGH = 150;
const MOVE_CANDIDATES = 12;
const MOVE_CHOICES = 3;
const MOVE_BUDGET_MS = 120000;

// A walk's length in map units; null when no walk reaches; undefined when
// the route service cannot be asked.
export type Walk = number | null | undefined;

/*
================
Walks

Walk lengths from the server's planner, one question per origin cell and
goal. An unreachable goal costs the planner up to half a minute, so its
answer (a timeout too) is remembered like any other.
================
*/
export class Walks {
	private readonly asked = new Map<string, Promise<Walk>>();

	constructor( private readonly nav: NavQuery | null ) {}

	length( from: WorldPoint, to: WorldPoint ): Promise<Walk> {
		const key = `${Math.round( from.x / ORIGIN_CELL )},${Math.round( from.y / ORIGIN_CELL )}>${
			Math.round( to.x )
		},${Math.round( to.y )}`;
		let walk = this.asked.get( key );
		if ( !walk ) {
			walk = this.ask( from, to ).then( answer => {
				if ( answer === undefined ) this.asked.delete( key );
				return answer;
			} );
			this.asked.set( key, walk );
		}
		return walk;
	}

	private async ask( from: WorldPoint, to: WorldPoint ): Promise<Walk> {
		const nav = this.nav;
		if ( !nav?.available() || from.dungeon || to.dungeon ) return undefined;
		const ground = async ( p: WorldPoint ) => {
			const wire = fromWorld( p.x, p.y, 0 );
			const pose = { region: wire.regionId, x: wire.x, y: 0, z: wire.z };
			const h = await nav.ask( { op: "height", at: pose } );
			return { ...pose, y: h.ok && h.height !== undefined ? h.height : 0 };
		};
		const route = await nav.ask( {
			op: "route",
			smooth: true,
			from: await ground( from ),
			to: await ground( to )
		} );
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
betterArea

The best area for the level that a walk of at most MOVE_MAX_WALK reaches
from origin, other than the one around current; undefined when none does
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
	},
	walks: Pick<Walks, "length">
): Promise<{ area: HuntArea; walk: number; } | undefined> {
	const areas = huntAreas( atlas, {
		level: q.level,
		from: q.origin,
		above: MOVE_ABOVE,
		limit: MOVE_CANDIDATES,
		maxDistance: MOVE_MAX_WALK,
		supply: q.supply
	} ).filter( a => distance( a.center, q.current ) > MOVE_FAR_ENOUGH );
	const { reached } = await reachableAreas( areas, q.origin, walks, {
		want: MOVE_CHOICES,
		budgetMs: MOVE_BUDGET_MS
	} );
	return reached.flatMap( r =>
		r.walk !== undefined && r.walk <= MOVE_MAX_WALK ? [ { area: r.area, walk: r.walk } ] : []
	).sort( ( a, b ) => walkScore( b.area, b.walk ) - walkScore( a.area, a.walk ) )[0];
}
