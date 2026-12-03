/*
===========================================================================

surface.ts - the surface the character stands on, kept as the server keeps it

The server walks a player's every move from the navmesh surface it stored
(the terrain, or one object's floor: a bridge, a gate deck), never from one
guessed from the height (server navowner.go). The client hears its height
as an int16, and on the Hotan gate deck (243.99 over terrain at 243.04) the
guess is the terrain: routes planned from the guess left the deck where the
server would not let the walker (2026-12-03). The surface is kept here the
same way: each move the character made is walked again through the route
service from the surface before it (sro-navquery clip with "owner"), and a
travel (a teleport, a return scroll, a revival, the login) takes the
teleport rule's surface afresh, as the server does.

The surface is opaque here: what the route service answered as "owner" is
handed back to it with each route asked from where the character stands.

===========================================================================
*/
import type { HeadlessClient } from "./client";
import { toWorld } from "./geo";
import type { NavPose, NavQuery } from "./nav";

// A replayed move that stops farther than this from where the character
// stands did not follow its path (map units): the surface is asked of the
// spot instead, the kept one as the hint.
const REPLAY_ARRIVE = 1;
// Moved less than this since the last look (wire units): the same spot.
const SAME_SPOT = 0.5;
// A replay that stops short while the character still moves: the client runs
// on past a stop the server has made and not yet told, and its next position
// puts it back. The last surface stands that long; taken from the spot past
// the stop, it read as the Jangan west gate's post, a closed-off floor the
// character never stood on (live, 2026-12-03).
const AHEAD_MS = 1500;

/*
================
Kept

The surface last known, where the walk to it rests and in which travel; the
client's own pose then, and when.
================
*/
interface Kept {
	readonly owner: unknown;
	readonly at: NavPose;
	readonly revision: number;
	readonly pose: NavPose;
	readonly seen: number;
}

/*
================
Updates

One update at a time a character, since a replay starts where the last one
ended; asked meanwhile, one more follows it and every asker shares that one
(the runtime asks each tick: a helper slow to answer must not pile them up).
================
*/
interface Updates {
	running?: Promise<unknown>;
	next?: Promise<unknown>;
}

type SurfaceService = Pick<NavQuery, "ask" | "available">;

const kept = new WeakMap<HeadlessClient, Kept>();
const updates = new WeakMap<HeadlessClient, Updates>();

/*
================
keepSurface

The surface the character stands on now, brought up to date from the last
known one. Undefined without the route service or a position; then routes
are asked without a surface, as before.
================
*/
export function keepSurface( c: HeadlessClient, nav: SurfaceService | null ): Promise<unknown> {
	let u = updates.get( c );
	if ( !u ) updates.set( c, u = {} );
	if ( u.next ) return u.next;
	if ( !u.running ) return start( c, nav, u );
	const after = () => {
		u.next = undefined;
		return start( c, nav, u );
	};
	u.next = u.running.then( after, after );
	return u.next;
}

/*
================
start
================
*/
function start( c: HeadlessClient, nav: SurfaceService | null, u: Updates ): Promise<unknown> {
	const run: Promise<unknown> = update( c, nav ).finally( () => {
		if ( u.running === run ) u.running = undefined;
	} );
	u.running = run;
	return run;
}

/*
================
forgetSurface

Drop what is known: the next look takes the teleport rule's surface.
================
*/
export function forgetSurface( c: HeadlessClient ) {
	kept.delete( c );
}

/*
================
update
================
*/
async function update( c: HeadlessClient, nav: SurfaceService | null ): Promise<unknown> {
	const here = c.localPosition();
	if ( !here || !nav?.available() ) return undefined;
	const at: NavPose = { region: here.wire.regionId, x: here.wire.x, y: here.wire.y, z: here.wire.z };
	const revision = c.travelState().revision;
	const last = kept.get( c );
	let owner: unknown, rest = at;
	if ( last && last.revision === revision ) {
		if ( sameSpot( last.pose, at ) ) {
			kept.set( c, { ...last, seen: Date.now() } );
			return last.owner;
		}
		const step = await nav.ask( { op: "clip", from: last.at, to: at, owner: last.owner } );
		if ( step.ok && step.owner !== undefined && step.rest && reached( step.rest, here.point ) ) {
			owner = step.owner;
			rest = step.rest;
		} else if ( c.gameplay?.moving && Date.now() - last.seen < AHEAD_MS ) return last.owner;
		else owner = (await nav.ask( { op: "owner", at, owner: last.owner } )).owner;
	} else {
		owner = (await nav.ask( { op: "owner", at } )).owner;
	}
	if ( owner === undefined ) {
		kept.delete( c );
		return undefined;
	}
	kept.set( c, { owner, at: rest, revision, pose: at, seen: Date.now() } );
	return owner;
}

/*
================
sameSpot
================
*/
function sameSpot( a: NavPose, b: NavPose ): boolean {
	return a.region === b.region && Math.abs( a.x - b.x ) < SAME_SPOT && Math.abs( a.z - b.z ) < SAME_SPOT;
}

/*
================
reached
================
*/
function reached( rest: NavPose, point: { x: number; y: number; } ): boolean {
	const p = toWorld( rest.region, rest.x, rest.z );
	return Math.hypot( p.x - point.x, p.y - point.y ) <= REPLAY_ARRIVE;
}
