/*
===========================================================================

context.ts - what every tool shares: the session, services and formatting

One MCP process plays one character. The session holds its headless
client and runtime between tool calls; the services (routes, storage,
chat guard) live for the whole process. Tools reach all of it through
one Ctx, and answer in words through ok/fail/guard.

===========================================================================
*/
import type { QuestCatalog } from "./quests";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { potionCount, potionSlot } from "./actions";
import { attackPetLine } from "./attack-pet";
import type { HeadlessClient } from "./client";
import type { KeyPlay } from "./key-play";
import { rideText } from "./mount";
import type { WorldPoint } from "./geo";
import { experienceToLevel, nameForSkill, zoneName } from "./names";
import { hpLine } from "./runtime-shared";
import type { Walks } from "./areas";
import type { NavQuery } from "./nav";
import type { ChatGuard } from "./policy";
import { BERSERK_FULL, describeGoal, potionName, type Runtime } from "./runtime";
import type { Store } from "./store";

export interface Session {
	client: HeadlessClient | null;
	runtime: Runtime | null;
}

export interface Ctx {
	readonly server: McpServer;
	readonly env: NodeJS.ProcessEnv;
	readonly nav: NavQuery;
	// Walk lengths to hunting areas and quest spots (areas.ts), asked of a
	// route service of their own.
	readonly walks?: Walks;
	readonly store: Store;
	readonly chat: ChatGuard;
	readonly session: Session;
	watchUrl: string;
	// Sharing a character played with its control key (key-play.ts).
	keyPlay: KeyPlay | null;
	// The shard's quest definitions (quests.ts), for the hunt's own errands.
	readonly quests?: QuestCatalog;
	// The model's own name for itself, given at sro_connect (telemetry.ts).
	model?: string;
}

export type ToolResult = { content: { type: "text"; text: string; }[]; isError?: boolean; };

export function ok( body: string ): ToolResult {
	return { content: [ { type: "text", text: body } ] };
}

export function fail( body: string ): ToolResult {
	return { content: [ { type: "text", text: body } ], isError: true };
}

/*
================
guard

Every tool answers in words: an exception becomes an error result the
model can read and recover from.
================
*/
// Set once a harness's stop file ends the session (server.ts): every tool
// answers it, and none signs in again. Player models called sro_connect
// over and over after the stop's logout, into 5 to 16 "Too many login
// attempts" each (sro-62, 2026-12-01).
let stopped: string | undefined;

export function stopTools( why: string ) {
	stopped = why;
}

// Thrown by requireWorld while the same world is entered again.
export class EnteringAgain extends Error {
	constructor( readonly client: HeadlessClient ) {
		super(
			"The world is being entered again because someone opened a window on this character: call again in 3 seconds. Nothing was lost; no sro_connect."
		);
	}
}

const ENTRY_WAIT_MS = 15000;

/*
================
answerOnceBack

A tool met the moment the world is entered again (pace.ts EntryHold) waits
for it and runs then. Told to call again, the model missed the line and the
character stood four minutes with no hunt (play, 2026-12-03).
================
*/
async function answerOnceBack<T>( run: () => Promise<T> | T ): Promise<T> {
	try {
		return await run();
	} catch ( error ) {
		if ( !(error instanceof EnteringAgain) ) throw error;
		const c = error.client;
		await c.sleepUntil( () => c.inWorld() && !!c.localGid() && c.travelState().settled, ENTRY_WAIT_MS );
		return await run();
	}
}

export function guard<A>( fn: ( args: A ) => Promise<ToolResult> | ToolResult ) {
	return async ( args: A ): Promise<ToolResult> => {
		if ( stopped ) return fail( stopped );
		try {
			return await answerOnceBack( () => fn( args ) );
		} catch ( error ) {
			return fail( error instanceof Error ? error.message : String( error ) );
		}
	};
}

/*
================
requireWorld

Out of the world, say why: the model decides whether to reconnect.
================
*/
export function requireWorld( ctx: Ctx ): { c: HeadlessClient; rt: Runtime; } {
	const { client, runtime } = ctx.session;
	if ( !client || !runtime ) throw new Error( "Not connected. Call sro_connect first." );
	if ( !client.inWorld() ) {
		if ( client.entryHold?.holds() ) {
			throw new EnteringAgain( client );
		}
		const s = client.session;
		const why = [
			s?.phase,
			s?.disconnectMessage,
			s?.error,
			s?.code,
			s?.entryFailure ? JSON.stringify( s.entryFailure ) : ""
		].filter( Boolean ).join( " / " );
		const recent = client.eventsSince( 0 ).filter( e => e.kind === "connection" || e.kind === "failure" ).slice(
			-3
		).map( e => e.text ).join( "; " );
		throw new Error(
			`Not in the game world (${why || "unknown state"}).${
				recent ? ` Recent: ${recent}.` : ""
			} Call sro_connect to enter again.`
		);
	}
	return { c: client, rt: runtime };
}

/*
================
requireAlive

requireWorld for the tools that walk, talk, trade or fight: a dead
character answers with the way back instead. Walks while dead read as
"kept getting stuck" three times over (playtest, 2026-11-27).
================
*/
export function requireAlive( ctx: Ctx ): { c: HeadlessClient; rt: Runtime; } {
	const world = requireWorld( ctx );
	if ( world.c.isDead() ) {
		throw new Error(
			"The character is dead (HP 0). Call sro_revive first: where=town (any level) or where=here (up to level 10)."
		);
	}
	return world;
}

/*
================
pauseHunt

A tool about to walk the character: the hunt stops first, or its patrol
walks against the tool's walk and sticks (a storage look during a hunt left
it patrolling from town: play, 2026-11-29). The watchdog hunts again later.
================
*/
export function pauseHunt( rt: Runtime ) {
	if ( rt.hunting() ) rt.stopHunt( "asked to walk" );
}

// ============================================================================
// formatting

export function fmtPoint( p: WorldPoint ): string {
	return `(${p.x.toFixed( 0 )}, ${p.y.toFixed( 0 )})${p.dungeon ? " [dungeon]" : ""}`;
}

export function pct( value: number | undefined, max: number | undefined ): string {
	if ( value === undefined || !max ) return "?";
	return `${Math.round( (value / max) * 100 )}%`;
}

export function experiencePercent( c: HeadlessClient ): number | undefined {
	const p = c.gameplay?.progression;
	const need = p?.level ? experienceToLevel( p.level ) : undefined;
	return p?.experience !== undefined && need ? (Number( p.experience ) / need) * 100 : undefined;
}

/*
================
statusText

The character sheet every status-like answer ends with.
================
*/
export function statusText( c: HeadlessClient, rt: Runtime ): string {
	const g = c.gameplay, me = c.localVitals(), here = c.localPosition();
	const p = g?.progression;
	const name = c.session?.character ?? c.localEntity()?.name ?? "?";
	const stats = p?.stats as Record<string, unknown> | undefined;
	const statLine = stats ?
		Object.entries( stats ).filter( ( [, v] ) => typeof v === "number" ).slice( 0, 8 ).map( ( [k, v] ) =>
			`${k} ${v}`
		).join( ", " ) :
		"";
	const targetGid = g?.target ?? 0;
	const target = targetGid ? c.tracked().find( e => e.gid === targetGid ) : undefined;
	const exp = experiencePercent( c );
	const lines = [
		`${name} — Lv ${p?.level ?? "?"} | EXP ${
			exp !== undefined ? `${exp.toFixed( 1 )}%` : p?.experience ?? "?"
		} | SP ${p?.skillPoints ?? 0} | Stat points ${p?.statPoints ?? 0} | Gold ${p?.gold ?? "?"}`,
		`HP ${me?.hp ?? "?"}/${me?.maxHp ?? "?"} (${pct( me?.hp, me?.maxHp )})  MP ${me?.mp ?? "?"}/${
			me?.maxMp ?? "?"
		}${c.isDead() ? "  ** DEAD: use sro_revive **" : ""}`,
		here ?
			`Position ${fmtPoint( here.point )} ${zoneName( here.regionId ) ?? ""} [region ${here.regionId}]${
				g?.moving ? " (moving)" : ""
			}${rideText( c ) ? ` | ${rideText( c )}` : ""}` :
			"Position unknown",
		`Target: ${
			target ?
				`${target.name} (gid ${target.gid}${target.maxHp ? `, HP ${pct( target.hp, target.maxHp )}` : ""})` :
				"none"
		}`,
		`Behaviour: ${rt.huntSummary()} | Rules: ${rt.rules.filter( r => r.enabled !== false ).length} | Auto-potion: ${
			rt.potion.enabled ?
				`on (HP<${hpLine( rt.potion.hpBelow, p?.level ?? 0 )}%, MP<${rt.potion.mpBelow}%)` :
				"off"
		} `,
		`Potions: HP ${potionCount( c, "hp" )} (next: ${potionName( c, potionSlot( c, "hp" ) )}) | MP ${
			potionCount( c, "mp" )
		} (next: ${potionName( c, potionSlot( c, "mp" ) )})`
	];
	const ammo = rt.ammoStatus();
	if ( ammo ) lines.push( ammo );
	// The buffs running now: whether the hunt keeps one up was not to be seen
	// (playtest, 2026-11-30: a sword-and-shield build's Fire Shield).
	const catalog = c.gameplay?.skillCatalog ?? [];
	const up = [
		...new Set(
			(c.gameplay?.buffSlots ?? []).filter( s => s.state === "active" ).map( s =>
				nameForSkill( catalog.find( r => r.id === s.effect.skill )?.name ) || `skill ${s.effect.skill}`
			)
		)
	];
	lines.push( `Buffs up: ${up.length ? up.join( ", " ) : "none"}` );
	lines.push( rt.premiumStatus() );
	const fighter = attackPetLine( c );
	if ( fighter ) lines.push( fighter );
	// The farm spots this character proved at about its level (spots.ts).
	const spots = typeof p?.level === "number" ? rt.farmSpots( p.level ) : [];
	if ( spots.length ) lines.push( `Farm spots for level ${p?.level}: ${spots.join( "; " )}` );
	// What every player's AI shares (shared-board.ts), so a run can see it arrive.
	const board = rt.deps.store?.sharedSummary();
	if ( board ) lines.push( board );
	const berserk = c.berserkGauge();
	lines.push(
		`Berserk: ${berserk}/${BERSERK_FULL}${
			berserk >= BERSERK_FULL ? " (ready: sro_berserk, or the hunt fires it)" : ""
		}`
	);
	if ( statLine ) lines.splice( 2, 0, `Stats: ${statLine}` );
	if ( c.heldByPlayer ) {
		lines.push( "Played: the owner has the controls; the AI waits (sro_wait hears when they hand them back)" );
	}
	if ( rt.goals.length ) {
		lines.push(
			`Goals: ${
				rt.goals.map( goal => `${describeGoal( goal )} (${rt.goalProgress( goal )}/${goal.target})` ).join(
					"; "
				)
			}`
		);
	}
	return lines.join( "\n" );
}
