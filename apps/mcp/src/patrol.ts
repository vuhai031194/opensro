/*
===========================================================================

patrol.ts - where a hunt that sees no monster walks

From nest to nest of the spawn atlas, once round the area's centre: that is
where monsters come back, and ground that can be stood on. The fixed ring
walked before led off a cliff west of Hotan with all sixteen nests open to
walk to: three stuck patrols and one kill in 70 seconds (play, 2026-12-03).
The ring stays for an area with fewer than NESTS_LEAST nests, under ground
and until the atlas is there.

===========================================================================
*/
import { distance, toWorld, type WorldPoint } from "./geo";
import type { AtlasEntry } from "./guide";
import type { HuntState } from "./runtime-shared";
import type { Runtime } from "./runtime";
import { loadAtlas } from "./tools-guide";

const RING_POINTS = 6;
const RING_SHARE = 0.7;
const NESTS_LEAST = 3;
// Nests this near each other are seen from one spot.
const NESTS_APART = 25;

// No monster at all this long after the hunt came: the field is empty.
const EMPTY_MS = 45000;
const EMPTY_KEPT_MS = 30 * 60000;

interface Patrol {
	readonly reach: number;
	readonly level: number;
	points: readonly WorldPoint[];
}

const patrols = new WeakMap<HuntState, Patrol>();

/*
================
ringPoints
================
*/
export function ringPoints( center: WorldPoint, reach: number ): WorldPoint[] {
	return Array.from( { length: RING_POINTS }, ( _, i ) => {
		const angle = (i / RING_POINTS) * Math.PI * 2;
		return {
			...center,
			x: center.x + Math.cos( angle ) * reach * RING_SHARE,
			y: center.y + Math.sin( angle ) * reach * RING_SHARE
		};
	} );
}

/*
================
nestPoints

The nests within reach of monsters up to a level, in order around the
centre; none when there are too few to walk between.
================
*/
export function nestPoints(
	atlas: readonly AtlasEntry[],
	center: WorldPoint,
	reach: number,
	mostLevel: number
): WorldPoint[] {
	const kept: WorldPoint[] = [];
	for ( const entry of atlas ) {
		if ( center.dungeon || entry.level > mostLevel ) continue;
		for ( const p of entry.points ) {
			const at = toWorld( p.regionId, p.x, p.z );
			if ( at.dungeon || distance( at, center ) > reach ) continue;
			if ( !kept.some( k => distance( k, at ) < NESTS_APART ) ) kept.push( at );
		}
	}
	const angle = ( p: WorldPoint ) => Math.atan2( p.y - center.y, p.x - center.x );
	return kept.length < NESTS_LEAST ? [] : kept.sort( ( a, b ) => angle( a ) - angle( b ) );
}

/*
================
patrolPoints

The round of a hunt, kept until its reach or the character's level changes.
================
*/
export function patrolPoints( rt: Runtime, h: HuntState ): readonly WorldPoint[] {
	const level = rt.client.gameplay?.progression?.level ?? 0, known = patrols.get( h );
	if ( known && known.reach === h.reach && known.level === level ) return known.points;
	const patrol: Patrol = { reach: h.reach, level, points: ringPoints( h.plan.center, h.reach ) };
	patrols.set( h, patrol );
	void loadAtlas( rt.client ).then( atlas => {
		const nests = nestPoints( atlas, h.plan.center, h.reach, level + (h.plan.maxLevelAbove ?? 0) );
		if ( nests.length ) patrol.points = nests;
	} ).catch( () => {
		// No atlas published: the ring.
	} );
	return patrol.points;
}

/*
================
emptyField

A field that shows nothing to fight from the hunt's start on is left at once:
the first field for level 43 on the atlas, sixteen nests west of Hotan, gave
one kill in four minutes over two visits (play, 2026-12-03). It is not chosen
again for EMPTY_KEPT_MS, by this character only: a field hunted well nine
minutes before was empty too, killed off a moment ago. True when the hunt
leaves.
================
*/
export function emptyField( rt: Runtime, h: HuntState, now: number ): boolean {
	if ( h.plan.stay || h.plan.targets.length || rt.task || rt.unsticking ) return false;
	if ( !h.idleSince || now - h.idleSince < EMPTY_MS || rt.client.kills !== h.killsAtStart ) return false;
	const centre = h.plan.center, { x, y } = centre;
	rt.stuckCentres.push( centre );
	setTimeout( () => {
		for ( let i = rt.stuckCentres.length - 1; i >= 0; i-- ) {
			if ( distance( rt.stuckCentres[i]!, centre ) < 1 ) rt.stuckCentres.splice( i, 1 );
		}
	}, EMPTY_KEPT_MS ).unref();
	void rt.leaveStuckArea( h, `no monster around (${x.toFixed( 0 )}, ${y.toFixed( 0 )}) in ${EMPTY_MS / 1000} s` );
	return true;
}
