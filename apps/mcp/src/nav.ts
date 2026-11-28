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
import { distance, fromWorld, toWorld, type WirePose, type WorldPoint } from "./geo";

const ARRIVE = 2.5;
const POLL_MS = 250;
// A click that gets no closer to its end for this long has stalled. The
// mover's "moving" flag is not trusted on its own: a walker pressed
// against a wall or a crowd can report moving without going anywhere.
const STALL_MS = 1500;
// A walker that reports moving is given at least this long: a click's end
// reaches the headless client up to about 5 s later, however short the
// click, and 4 s read as a stall. The walker stood at the click's end a
// second after it was called stuck, and the sidesteps that followed sent
// it round the village chief's platform for minutes (playtest,
// 2026-11-28).
const STUCK_MOVING_MS = 8000;
// Closer than this by a poll counts as progress (map units).
const PROGRESS_STEP = 0.3;
// A walker hit by a monster or brushing a crowd stops for a moment; it
// replans from where it stands after a short pause. Only stalls that
// bring it no nearer the goal count against the walk: a long trip with a
// few bumps along the way still arrives.
const MAX_REPLANS = 6;
const STALL_PAUSE_MS = 1000;
// How long a walk waits for an open NPC to close before it sets off.
const NPC_CLOSE_MS = 2000;
const REPLAN_PROGRESS = 8;
// After two stalls in a row, a short step aside before the next plan:
// what a player does when the character rubs along a wall or a gate post.
const SIDESTEP = 5;
// A click often ends a few units short of where it was aimed. Once the
// walker has started, standing still this long means the click is over;
// the next one is aimed from wherever it ended.
const CLICK_END_MS = 500;
// A click that gained less than this toward the leg end made no headway.
const CLICK_HEADWAY = 2;
// A leg whose end comes no nearer for this long has stalled.
const LEG_NO_HEADWAY_MS = 20000;
// The headless mover's pose is published when a click starts and ends,
// not along the way: a walker that reports moving is trusted for as long
// as the click should take at its run speed (region units a second; 50 is
// a player's), and a margin beyond.
const DEFAULT_RUN_SPEED = 50;
const REGION_UNITS_PER_MAP_UNIT = 10;
const CLICK_TIME_MARGIN = 1.5;
const CLICK_TIME_SLACK_MS = 1500;
// Where a leg ends on an NPC, the click moves this far aside (map units).
const NPC_NUDGES = [ 3, 4.5 ];
// The eighth turns off the walker's side, nearest first.
const NUDGE_TURNS = [ 0, 1, -1, 2, -2, 3, -3, 4 ] as const;
// A click carries the mover at most 25 map units (measured on the live
// server: every longer click stopped at exactly 250 region units), so a
// leg is walked as clicks a little shorter than that.
const MAX_CLICK = 22;
// A hard route searches from both ends and in full: about 25 s at worst.
const QUERY_TIMEOUT_MS = 30000;
const NAV_DEBUG = process.env.SRO_MCP_NAV_DEBUG === "1";

function trace( ...words: unknown[] ) {
	if ( !NAV_DEBUG ) return;
	console.error(
		`[nav ${Date.now() % 1000000}]`,
		...words.map( w => typeof w === "string" ? w : JSON.stringify( w ) )
	);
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
	// clip: whether a straight click from `from` reaches `to`, and where it stops.
	readonly clear?: boolean;
	readonly rest?: NavPose;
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

/*
================
lineTo

Whether a straight line from the character reaches goal (the route
service's clip: a wall, a ledge or a cliff stops it), and when it does
not, the planned walk around: its length and its first corner. Undefined
without the route service or a known position.
================
*/
export async function lineTo(
	c: HeadlessClient,
	nav: NavQuery | null,
	goal: { x: number; y: number; }
): Promise<{ clear: boolean; route?: number; corner?: WorldPoint; } | undefined> {
	const here = c.localPosition();
	if ( !here || !nav?.available() ) return undefined;
	const target = fromWorld( goal.x, goal.y, here.height );
	const ground = await nav.ask( { op: "height", at: navPose( target ) } );
	const to = { ...navPose( target ), y: ground.ok && ground.height !== undefined ? ground.height : here.height };
	const clip = await nav.ask( { op: "clip", from: navPose( here.wire ), to } );
	if ( !clip.ok ) return undefined;
	if ( clip.clear ) return { clear: true };
	const route = await nav.ask( { op: "route", smooth: true, from: navPose( here.wire ), to } );
	if ( !route.ok || !route.points?.length ) return { clear: false };
	let length = 0, at: WorldPoint = here.point;
	const points = route.points.map( p => toWorld( p.region, p.x, p.z ) );
	for ( const p of points ) {
		length += distance( at, p );
		at = p;
	}
	return { clear: false, route: length, corner: points[0] };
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
	timeoutMs: number,
	// Asked between legs: true ends the walk where it stands (a cancelled task).
	cancelled?: () => boolean
): Promise<WalkResult> {
	const deadline = Date.now() + timeoutMs;
	// A dead character does not walk: the clicks went nowhere and the walk
	// read as "kept getting stuck" three times (playtest, 2026-11-27).
	const abort = () => c.isDead() || !!cancelled?.();
	const why = () => c.isDead() ? "dead" : "cancelled";
	if ( c.isDead() ) {
		const at = c.localPosition()?.point ?? { x: goal.x, y: goal.y, dungeon: false };
		return { arrived: false, blocked: false, at, legs: 0, note: "dead" };
	}
	if ( npcOpen( c ) ) {
		closeNpc( c );
		await c.sleepUntil( () => !npcOpen( c ), NPC_CLOSE_MS );
	}
	if ( !nav?.available() ) {
		const blind = await walkBlind( c, goal, deadline, abort );
		return { ...blind, note: blind.note ?? "no route service: walked blind" };
	}
	let legs = 0, stalls = 0, plans = 0;
	let nearest = Infinity;
	while ( stalls <= MAX_REPLANS && Date.now() < deadline ) {
		const here = c.localPosition();
		if ( !here ) throw new Error( "Own position is not known." );
		if ( abort() ) return { arrived: false, blocked: false, at: here.point, legs, note: why() };
		const left = Math.hypot( goal.x - here.point.x, goal.y - here.point.y );
		if ( left <= ARRIVE ) {
			return { arrived: true, blocked: false, at: here.point, legs };
		}
		// Nearer the goal than ever before: the stalls so far were bumps.
		if ( left < nearest - REPLAN_PROGRESS ) stalls = 0;
		nearest = Math.min( nearest, left );
		if ( stalls >= 2 ) await sidestep( c, goal, stalls, deadline );
		const plan = plans++;
		const target = fromWorld( goal.x, goal.y, here.height );
		const ground = await nav.ask( { op: "height", at: navPose( target ) } );
		const to = { ...navPose( target ), y: ground.ok && ground.height !== undefined ? ground.height : here.height };
		const route = await nav.ask( { op: "route", smooth: true, from: navPose( here.wire ), to } );
		trace( "plan", plan, "from", navPose( here.wire ), "to", to, "->", route.status, route.points );
		if ( !route.ok || !route.points?.length ) {
			if ( route.status === "no-geometry" || route.error ) {
				const blind = await walkBlind( c, goal, deadline, abort );
				return {
					...blind,
					legs: legs + blind.legs,
					note: blind.note ?? `route service: ${route.status ?? route.error}; walked blind`
				};
			}
			return { arrived: false, blocked: true, at: here.point, legs, note: `no route (${route.status})` };
		}
		let stalled = false;
		for ( const leg of route.points ) {
			if ( abort() ) {
				return {
					arrived: false,
					blocked: false,
					at: c.localPosition()?.point ?? here.point,
					legs,
					note: why()
				};
			}
			if ( Date.now() > deadline ) {
				return { arrived: false, blocked: false, at: c.localPosition()?.point ?? here.point, legs };
			}
			const reached = await walkSegments(
				c,
				{ regionId: leg.region, x: leg.x, y: leg.y, z: leg.z, angle: 0 },
				deadline,
				nav,
				abort
			);
			legs++;
			if ( abort() ) {
				return {
					arrived: false,
					blocked: false,
					at: c.localPosition()?.point ?? here.point,
					legs,
					note: why()
				};
			}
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
				stalls++;
				await sleep( STALL_PAUSE_MS );
				break;
			}
		}
		if ( !stalled ) {
			const at = c.localPosition()?.point ?? here.point;
			return { arrived: true, blocked: false, at, legs };
		}
	}
	const at = c.localPosition()?.point ?? { x: goal.x, y: goal.y, dungeon: false };
	if ( Date.now() >= deadline ) return { arrived: false, blocked: false, at, legs };
	// The session numbers count these, and the model reads where walking
	// sticks (a note worth keeping with sro_notes tag=stuck).
	c.note(
		"stuck",
		`Stuck at (${at.x.toFixed( 0 )}, ${at.y.toFixed( 0 )}) walking to (${goal.x.toFixed( 0 )}, ${
			goal.y.toFixed( 0 )
		})`
	);
	return { arrived: false, blocked: true, at, legs, note: "kept getting stuck" };
}

/*
================
npcOpen / closeNpc

A conversation or a shop still open with an NPC. The server refuses a
walk while one is (playtest, 2026-11-27: "kept getting stuck" beside the
Herbalist until sro_npc_close), so every walk closes it first, as the
game window does when the player walks away.
================
*/
function npcOpen( c: HeadlessClient ): boolean {
	const phase = (c.gameplay?.npcConversation as { phase?: string; } | undefined)?.phase;
	return !!c.gameplay?.shop || (phase !== undefined && phase !== "closed");
}

export function closeNpc( c: HeadlessClient ) {
	if ( c.gameplay?.shop || (c.gameplay?.npcConversation as { phase?: string; } | undefined)?.phase !== "closed" ) {
		c.command( { kind: "npc-close" } );
	}
}

/*
================
sidestep

A short click to one side of the line to the goal, alternating sides
by attempt; the next plan starts from wherever it ends.
================
*/
async function sidestep( c: HeadlessClient, goal: { x: number; y: number; }, attempt: number, deadline: number ) {
	const here = c.localPosition();
	if ( !here ) return;
	const heading = Math.atan2( goal.y - here.point.y, goal.x - here.point.x );
	const side = heading + (attempt % 2 === 0 ? Math.PI / 2 : -Math.PI / 2);
	const aside = fromWorld(
		here.point.x + Math.cos( side ) * SIDESTEP,
		here.point.y + Math.sin( side ) * SIDESTEP,
		here.height
	);
	trace( "sidestep", attempt, "from", here.wire, "to", aside );
	await walkLeg( c, aside, Math.min( deadline, Date.now() + STUCK_MOVING_MS ) );
}

/*
================
walkSegments

One straight leg as clicks of at most MAX_CLICK, each aimed one click
ahead of where the last one ended, measured along the leg's chord: a
click that stops a few units short still counts as headway, and only a
click that gains nothing ends the leg as stalled. Points on a chord the
server's clip passed are reachable; their height comes from the route
service where there is one (an interpolated height can be off the ground
the walker stands on).
================
*/
async function walkSegments(
	c: HeadlessClient,
	leg: WirePose,
	deadline: number,
	nav: NavQuery | null = null,
	abort?: () => boolean
): Promise<boolean> {
	const end = toWorld( leg.regionId, leg.x, leg.z );
	const from = c.localPosition();
	if ( !from ) return false;
	const start = from.point, startHeight = from.height;
	const length = Math.hypot( end.x - start.x, end.y - start.y );
	let nearest = Infinity, nearestAt = Date.now();
	while ( Date.now() <= deadline ) {
		const here = c.localPosition();
		if ( !here || abort?.() ) return false;
		const before = Math.hypot( end.x - here.point.x, end.y - here.point.y );
		if ( before <= ARRIVE ) return true;
		// Clicks that each move but never bring the leg's end nearer (a
		// jitter against an NPC or a wall) are a stall too: one such walk
		// ran out its four-minute deadline with nothing reported (playtest,
		// 2026-11-27).
		if ( before < nearest - CLICK_HEADWAY ) {
			nearest = before;
			nearestAt = Date.now();
		} else if ( Date.now() - nearestAt > LEG_NO_HEADWAY_MS ) {
			trace( "leg made no headway", { left: Math.round( before * 10 ) / 10 } );
			return false;
		}
		let aim = leg;
		if ( before > MAX_CLICK && length > 0 ) {
			// Aim at the chord the route service passed, a click ahead of
			// where the walker stands along it: a click that ended a little
			// aside does not lead the next one off the checked line.
			const along =
				((here.point.x - start.x) * (end.x - start.x) + (here.point.y - start.y) * (end.y - start.y)) /
				(length * length);
			const t = Math.min( 1, Math.max( 0, along ) + MAX_CLICK / length );
			aim = fromWorld(
				start.x + (end.x - start.x) * t,
				start.y + (end.y - start.y) * t,
				startHeight + (leg.y - startHeight) * t
			);
			if ( t < 1 && nav?.available() ) {
				const ground = await nav.ask( { op: "height", at: navPose( aim ) } );
				if ( ground.ok && ground.height !== undefined ) aim = { ...aim, y: ground.height };
			}
			if ( t >= 1 ) aim = leg;
		}
		if ( await walkLeg( c, aim, deadline ) ) {
			// The leg's own end was clicked and reached: where it lies on an
			// NPC the click stops beside it (clickable), farther than ARRIVE,
			// and clicking again went on until the walk read as stuck
			// (playtest, 2026-11-28).
			if ( aim === leg ) return true;
			continue;
		}
		const now = c.localPosition();
		if ( !now ) return false;
		const after = Math.hypot( end.x - now.point.x, end.y - now.point.y );
		if ( after <= ARRIVE ) return true;
		if ( before - after < CLICK_HEADWAY ) return false;
	}
	return false;
}

/*
================
walkLeg

One click toward a point; true on arrival, false when the click is over
short of it. Progress is distance gained toward the point. Before the
walker has moved, it gets STALL_MS to start; once it has, standing still
for CLICK_END_MS ends the click. A walker that reports moving but gets
no nearer for longer than the click should take is pressed against
something.
================
*/
async function walkLeg( c: HeadlessClient, aimed: WirePose, deadline: number ): Promise<boolean> {
	const leg = clickable( c, aimed );
	const end = toWorld( leg.regionId, leg.x, leg.z );
	c.command( { kind: "move", destination: leg } );
	trace( "click", { to: { x: Math.round( end.x ), y: Math.round( end.y ) } } );
	const start = c.localPosition()?.point;
	let best = start ? Math.hypot( end.x - start.x, end.y - start.y ) : Infinity, bestAt = Date.now();
	let started = false;
	const speed = (c.localEntity()?.runSpeed || DEFAULT_RUN_SPEED) / REGION_UNITS_PER_MAP_UNIT;
	const movingLimit = Math.max(
		STUCK_MOVING_MS,
		(best / speed) * 1000 * CLICK_TIME_MARGIN + CLICK_TIME_SLACK_MS
	);
	for ( ;; ) {
		await sleep( POLL_MS );
		const now = c.localPosition();
		if ( !now ) {
			trace( "leg lost the own position" );
			return false;
		}
		const left = Math.hypot( end.x - now.point.x, end.y - now.point.y );
		if ( left <= ARRIVE ) return true;
		if ( left < best - PROGRESS_STEP ) {
			best = left;
			bestAt = Date.now();
			started = true;
		}
		const idle = Date.now() - bestAt, moving = c.gameplay?.moving === true;
		const limit = moving ? movingLimit : started ? CLICK_END_MS : STALL_MS;
		if ( idle > limit ) {
			const me = c.localEntity();
			trace( "click over", {
				left: Math.round( left * 10 ) / 10,
				idleMs: idle,
				moving,
				at: now.wire,
				runSpeed: me?.runSpeed,
				walkSpeed: me?.walkSpeed,
				mode: me?.movementMode,
				path: me?.movementPath ?
					{ durationMs: me.movementPath.durationMs, startedAtMs: me.movementPath.startedAtMs } :
					null,
				simMs: c.simTimeMs
			} );
			return false;
		}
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
	// The side the walker comes from is tried first: a fixed order put the
	// click behind the village chief, where no walk led (playtest,
	// 2026-11-28).
	const from = c.localPosition()?.point;
	const facing = from ? Math.atan2( from.y - at.y, from.x - at.x ) : 0;
	for ( const radius of NPC_NUDGES ) {
		for ( const turn of NUDGE_TURNS ) {
			const a = facing + (turn * Math.PI) / 4;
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

async function stepTo(
	c: HeadlessClient,
	x: number,
	y: number,
	deadline: number,
	abort: () => boolean
): Promise<number> {
	const start = c.localPosition();
	if ( !start ) return 0;
	await walkSegments( c, fromWorld( x, y, start.height ), deadline, null, abort );
	const end = c.localPosition();
	return end ? Math.hypot( end.point.x - start.point.x, end.point.y - start.point.y ) : 0;
}

/*
================
walkBlind

Straight steps toward the goal; a blocked step tries detour headings
around the obstacle (a simple "bug" walk). It ends where it stands when the
walk is cancelled: it can run for minutes.
================
*/
async function walkBlind(
	c: HeadlessClient,
	goal: { x: number; y: number; },
	deadline: number,
	abort: () => boolean
): Promise<WalkResult> {
	let legs = 0, failedDetours = 0;
	for ( ;; ) {
		const here = c.localPosition();
		if ( !here ) throw new Error( "Own position is not known." );
		const dx = goal.x - here.point.x, dy = goal.y - here.point.y, left = Math.hypot( dx, dy );
		if ( left <= ARRIVE ) return { arrived: true, blocked: false, at: here.point, legs };
		if ( Date.now() > deadline ) return { arrived: false, blocked: false, at: here.point, legs };
		if ( abort() ) {
			return { arrived: false, blocked: false, at: here.point, legs, note: c.isDead() ? "dead" : "cancelled" };
		}
		const reach = Math.min( STEP, left );
		const moved = await stepTo(
			c,
			here.point.x + (dx / left) * reach,
			here.point.y + (dy / left) * reach,
			deadline,
			abort
		);
		legs++;
		if ( moved >= MIN_PROGRESS ) {
			failedDetours = 0;
			continue;
		}
		const heading = Math.atan2( dy, dx );
		let escaped = false;
		for ( const angle of DETOUR_ANGLES ) {
			if ( Date.now() > deadline || abort() ) break;
			const a = heading + (angle * Math.PI) / 180;
			const from = c.localPosition();
			if ( !from ) break;
			const got = await stepTo(
				c,
				from.point.x + Math.cos( a ) * DETOUR_STEP,
				from.point.y + Math.sin( a ) * DETOUR_STEP,
				deadline,
				abort
			);
			legs++;
			if ( got >= MIN_PROGRESS * 3 ) {
				escaped = true;
				break;
			}
		}
		if ( !escaped && !abort() && ++failedDetours >= MAX_FAILED_DETOURS ) {
			return { arrived: false, blocked: true, at: c.localPosition()?.point ?? here.point, legs };
		}
	}
}

function sleep( ms: number ) {
	return new Promise( resolve => setTimeout( resolve, ms ) );
}
