/*
===========================================================================

nav.ts - walking: server-grade routes, with a blind fallback

The headless client has no terrain or navmesh, and the server stops a
click-to-move at the first wall. Routes therefore come from
sro-navquery, a small Go helper built from the OpenSRO server that loads
the same world-authority movement data a GameWorld loads and plans with
the server's own route planner; every leg it returns is a click the
server's player clip lets through.

Without the helper (or where it has no geometry) walking falls back to
short straight steps with detours, which works in the open field only.

===========================================================================
*/
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { npcRefusesWalk } from "@/engine/foundation/gameplay/npc-click-refusal";
import type { HeadlessClient } from "./client";
import { fromWorld, toWorld, type WirePose, type WorldPoint } from "./geo";

const ARRIVE = 2.5;
const POLL_MS = 250;
const STALL_MS = 1500;
// A walker hit by a monster or brushing a crowd stops for a moment; it
// replans from where it stands after a short pause.
const MAX_REPLANS = 6;
const STALL_PAUSE_MS = 1000;
// Where a leg ends on an NPC, the click moves this far aside (map units).
const NPC_NUDGES = [ 3, 4.5 ];
// A click carries the mover at most 25 map units (measured on the live
// server: every longer click stopped at exactly 250 region units), so a
// leg is walked as clicks a little shorter than that.
const MAX_CLICK = 22;
const QUERY_TIMEOUT_MS = 15000;
const NAV_DEBUG = process.env.SRO_MCP_NAV_DEBUG === "1";

function trace( ...words: unknown[] ) {
	if ( NAV_DEBUG ) console.error( "[nav]", ...words.map( w => typeof w === "string" ? w : JSON.stringify( w ) ) );
}

// Blind fallback walk.
const STEP = 60;
const DETOUR_STEP = 22;
const MIN_PROGRESS = 1.5;
const DETOUR_ANGLES = [ 45, -45, 90, -90, 135, -135 ];
const MAX_FAILED_DETOURS = 4;

export interface WalkResult {
	readonly arrived: boolean;
	readonly blocked: boolean;
	readonly at: WorldPoint;
	readonly legs: number;
	readonly note?: string;
}

interface NavPose {
	readonly region: number;
	readonly x: number;
	readonly y: number;
	readonly z: number;
}

interface NavAnswer {
	readonly id: number;
	readonly ok: boolean;
	readonly error?: string;
	readonly status?: string;
	readonly points?: readonly NavPose[];
	readonly height?: number;
}

// ============================================================================
// sro-navquery helper

/*
================
NavQuery

One long-lived helper process; requests are answered in order, matched
by id.
================
*/
export class NavQuery {
	private proc: ChildProcessWithoutNullStreams | null = null;
	private nextId = 0;
	private readonly pending = new Map<number, ( answer: NavAnswer ) => void>();
	failure = "";

	constructor( private readonly exe: string, private readonly worldAuthority: string ) {}

	available(): boolean {
		return existsSync( this.exe ) && existsSync( this.worldAuthority ) && !this.failure;
	}

	private start(): ChildProcessWithoutNullStreams {
		if ( this.proc ) return this.proc;
		const proc = spawn( this.exe, [ "-world-authority", this.worldAuthority ], {
			stdio: [ "pipe", "pipe", "pipe" ]
		} );
		createInterface( { input: proc.stdout } ).on( "line", line => {
			let answer: NavAnswer;
			try {
				answer = JSON.parse( line ) as NavAnswer;
			} catch {
				return;
			}
			const done = this.pending.get( answer.id );
			if ( done ) {
				this.pending.delete( answer.id );
				done( answer );
			}
		} );
		proc.stderr.on( "data", chunk => console.error( `[sro-navquery] ${String( chunk ).trim()}` ) );
		proc.on( "exit", code => {
			if ( code ) this.failure = `sro-navquery exited with code ${code}`;
			this.proc = null;
			for ( const done of this.pending.values() ) {
				done( { id: -1, ok: false, error: this.failure || "sro-navquery exited" } );
			}
			this.pending.clear();
		} );
		this.proc = proc;
		return proc;
	}

	ask( request: Record<string, unknown> ): Promise<NavAnswer> {
		const proc = this.start();
		const id = ++this.nextId;
		return new Promise( resolve => {
			const timer = setTimeout( () => {
				this.pending.delete( id );
				resolve( { id, ok: false, error: "route query timed out" } );
			}, QUERY_TIMEOUT_MS );
			this.pending.set( id, answer => {
				clearTimeout( timer );
				resolve( answer );
			} );
			proc.stdin.write( `${JSON.stringify( { ...request, id } )}\n` );
		} );
	}

	stop() {
		this.proc?.kill();
		this.proc = null;
	}
}

function navPose( p: WirePose ): NavPose {
	return { region: p.regionId, x: p.x, y: p.y, z: p.z };
}

// ============================================================================
// walking

/*
================
walkTo

Plan with the server's planner and walk the legs; a leg that stalls (a
player or a monster in the way, a stale plan) replans from where the
walker stands.
================
*/
export async function walkTo(
	c: HeadlessClient,
	nav: NavQuery | null,
	goal: { x: number; y: number; },
	timeoutMs: number
): Promise<WalkResult> {
	const deadline = Date.now() + timeoutMs;
	if ( !nav?.available() ) {
		const blind = await walkBlind( c, goal, deadline );
		return { ...blind, note: "no route service: walked blind" };
	}
	let legs = 0;
	for ( let plan = 0; plan <= MAX_REPLANS; plan++ ) {
		const here = c.localPosition();
		if ( !here ) throw new Error( "Own position is not known." );
		if ( Math.hypot( goal.x - here.point.x, goal.y - here.point.y ) <= ARRIVE ) {
			return { arrived: true, blocked: false, at: here.point, legs };
		}
		const target = fromWorld( goal.x, goal.y, here.height );
		const ground = await nav.ask( { op: "height", at: navPose( target ) } );
		const to = { ...navPose( target ), y: ground.ok && ground.height !== undefined ? ground.height : here.height };
		const route = await nav.ask( { op: "route", smooth: true, from: navPose( here.wire ), to } );
		trace( "plan", plan, "from", navPose( here.wire ), "to", to, "->", route.status, route.points );
		if ( !route.ok || !route.points?.length ) {
			if ( route.status === "no-geometry" || route.error ) {
				const blind = await walkBlind( c, goal, deadline );
				return {
					...blind,
					legs: legs + blind.legs,
					note: `route service: ${route.status ?? route.error}; walked blind`
				};
			}
			return { arrived: false, blocked: true, at: here.point, legs, note: `no route (${route.status})` };
		}
		let stalled = false;
		for ( const leg of route.points ) {
			if ( Date.now() > deadline ) {
				return { arrived: false, blocked: false, at: c.localPosition()?.point ?? here.point, legs };
			}
			const reached = await walkSegments(
				c,
				{ regionId: leg.region, x: leg.x, y: leg.y, z: leg.z, angle: 0 },
				deadline
			);
			legs++;
			trace(
				"leg",
				leg,
				reached ? "reached" : "stalled at",
				c.localPosition()?.wire,
				"moving",
				c.gameplay?.moving
			);
			if ( !reached ) {
				stalled = true;
				await sleep( STALL_PAUSE_MS );
				break;
			}
		}
		if ( !stalled ) {
			const at = c.localPosition()?.point ?? here.point;
			return { arrived: true, blocked: false, at, legs };
		}
	}
	return {
		arrived: false,
		blocked: true,
		at: c.localPosition()?.point ?? { x: goal.x, y: goal.y, dungeon: false },
		legs,
		note: "kept getting stuck"
	};
}

/*
================
walkSegments

One straight leg as clicks of at most MAX_CLICK; points on a chord the
server's clip passed are reachable, and the height is interpolated.
================
*/
async function walkSegments( c: HeadlessClient, leg: WirePose, deadline: number ): Promise<boolean> {
	const start = c.localPosition();
	if ( !start ) return false;
	const end = toWorld( leg.regionId, leg.x, leg.z );
	const span = Math.hypot( end.x - start.point.x, end.y - start.point.y );
	const clicks = Math.max( 1, Math.ceil( span / MAX_CLICK ) );
	for ( let i = 1; i < clicks; i++ ) {
		const t = i / clicks;
		const mid = fromWorld(
			start.point.x + (end.x - start.point.x) * t,
			start.point.y + (end.y - start.point.y) * t,
			start.height + (leg.y - start.height) * t
		);
		if ( !await walkLeg( c, mid, deadline ) ) return false;
	}
	return walkLeg( c, leg, deadline );
}

/*
================
walkLeg

One click toward a leg end; true on arrival, false on a stall.
================
*/
async function walkLeg( c: HeadlessClient, aimed: WirePose, deadline: number ): Promise<boolean> {
	const leg = clickable( c, aimed );
	const end = toWorld( leg.regionId, leg.x, leg.z );
	c.command( { kind: "move", destination: leg } );
	let last = c.localPosition()?.point, lastMoveAt = Date.now();
	for ( ;; ) {
		await sleep( POLL_MS );
		const now = c.localPosition();
		if ( !now ) return false;
		if ( Math.hypot( end.x - now.point.x, end.y - now.point.y ) <= ARRIVE ) return true;
		if ( !last || Math.hypot( now.point.x - last.x, now.point.y - last.y ) > 0.3 ) {
			last = now.point;
			lastMoveAt = Date.now();
		} else if ( Date.now() - lastMoveAt > STALL_MS && !c.gameplay?.moving ) return false;
		if ( Date.now() > deadline ) return false;
	}
}

/*
================
clickable

The native client refuses a ground click within 20 units of an NPC
(npcRefusesWalk, StartGroundMove 879250): gate guards stand right on the
routes out of town. Such a leg end moves a little aside, the way a player
clicks next to the guard instead of on him.
================
*/
function clickable( c: HeadlessClient, leg: WirePose ): WirePose {
	if ( !npcRefusesWalk( leg, c.entities.values() ) ) return leg;
	const at = toWorld( leg.regionId, leg.x, leg.z );
	for ( const radius of NPC_NUDGES ) {
		for ( let step = 0; step < 8; step++ ) {
			const a = (step * Math.PI) / 4;
			const nudged = fromWorld( at.x + Math.cos( a ) * radius, at.y + Math.sin( a ) * radius, leg.y );
			if ( !npcRefusesWalk( nudged, c.entities.values() ) ) {
				trace( "nudged leg off an NPC", leg, "->", nudged );
				return nudged;
			}
		}
	}
	return leg;
}

// ============================================================================
// blind fallback

async function stepTo( c: HeadlessClient, x: number, y: number, deadline: number ): Promise<number> {
	const start = c.localPosition();
	if ( !start ) return 0;
	await walkSegments( c, fromWorld( x, y, start.height ), deadline );
	const end = c.localPosition();
	return end ? Math.hypot( end.point.x - start.point.x, end.point.y - start.point.y ) : 0;
}

/*
================
walkBlind

Straight steps toward the goal; a blocked step tries detour headings
around the obstacle (a simple "bug" walk).
================
*/
async function walkBlind( c: HeadlessClient, goal: { x: number; y: number; }, deadline: number ): Promise<WalkResult> {
	let legs = 0, failedDetours = 0;
	for ( ;; ) {
		const here = c.localPosition();
		if ( !here ) throw new Error( "Own position is not known." );
		const dx = goal.x - here.point.x, dy = goal.y - here.point.y, left = Math.hypot( dx, dy );
		if ( left <= ARRIVE ) return { arrived: true, blocked: false, at: here.point, legs };
		if ( Date.now() > deadline ) return { arrived: false, blocked: false, at: here.point, legs };
		const reach = Math.min( STEP, left );
		const moved = await stepTo(
			c,
			here.point.x + (dx / left) * reach,
			here.point.y + (dy / left) * reach,
			deadline
		);
		legs++;
		if ( moved >= MIN_PROGRESS ) {
			failedDetours = 0;
			continue;
		}
		const heading = Math.atan2( dy, dx );
		let escaped = false;
		for ( const angle of DETOUR_ANGLES ) {
			if ( Date.now() > deadline ) break;
			const a = heading + (angle * Math.PI) / 180;
			const from = c.localPosition();
			if ( !from ) break;
			const got = await stepTo(
				c,
				from.point.x + Math.cos( a ) * DETOUR_STEP,
				from.point.y + Math.sin( a ) * DETOUR_STEP,
				deadline
			);
			legs++;
			if ( got >= MIN_PROGRESS * 3 ) {
				escaped = true;
				break;
			}
		}
		if ( !escaped && ++failedDetours >= MAX_FAILED_DETOURS ) {
			return { arrived: false, blocked: true, at: c.localPosition()?.point ?? here.point, legs };
		}
	}
}

function sleep( ms: number ) {
	return new Promise( resolve => setTimeout( resolve, ms ) );
}
