/*
===========================================================================

metrics.ts - how well a session went, in numbers

A sampler reads the character every few seconds, from outside the
runtime, and keeps one record per session: EXP and gold an hour, kills,
deaths, level-ups, minutes standing idle, how often the player took the
controls, and how many tool calls the model made. Records are saved per
character (sessions/<character>.json, the last 50), so a change to a
skill or a tool can be judged by its numbers.

===========================================================================
*/
import type { HeadlessClient } from "./client";
import type { Session } from "./context";
import { experienceToLevel } from "./names";
import type { Store } from "./store";

export const SAMPLE_MS = 10000;
const SAVE_EVERY_SAMPLES = 6;
// Enough for a character's whole way to the level cap.
const KEEP_SESSIONS = 2000;
// Standing within this of the last sample, with nothing killed or looted
// for a minute, counts the sample as idle.
const IDLE_MOVE = 1;
const IDLE_QUIET_MS = 60000;
// Out of the world this many samples in a row ends the session record.
const OUT_SAMPLES_END = 3;

export interface SessionRecord {
	character: string;
	startedAt: string;
	updatedAt: string;
	minutes: number;
	startLevel: number;
	level: number;
	expGained: number;
	expPerHour: number;
	goldStart: number;
	gold: number;
	goldPerHour: number;
	kills: number;
	deaths: number;
	levelUps: number;
	idleMinutes: number;
	playerTookControl: number;
	toolCalls: number;
	stuck: number;
}

/*
================
totalExperience

EXP earned since level 1: every finished level's requirement plus the
progress into the current one. Undefined while the table lacks a level.
================
*/
export function totalExperience(
	level: number,
	experience: number,
	need: ( level: number ) => number | undefined
): number | undefined {
	let total = experience;
	for ( let l = 1; l < level; l++ ) {
		const n = need( l );
		if ( n === undefined ) return undefined;
		total += n;
	}
	return total;
}

export function perHour( amount: number, minutes: number ): number {
	return minutes >= 1 ? Math.round( amount / (minutes / 60) ) : 0;
}

/*
================
Metrics
================
*/
export class Metrics {
	private record: SessionRecord | null = null;
	private client: HeadlessClient | null = null;
	private startMs = 0;
	private expStart = 0;
	private seq = 0;
	private lastPos: { x: number; y: number; } | null = null;
	private lastActiveMs = 0;
	private wasHeld = false;
	private outSamples = 0;
	private samples = 0;
	// Idle time of the open record, unrounded.
	private idleMs = 0;
	private toolCallsAtStart = 0;
	toolCalls = 0;

	constructor( private readonly store: Store ) {}

	current(): SessionRecord | null {
		return this.record;
	}

	history( character: string ): SessionRecord[] {
		const rows = this.store.loadRecord<SessionRecord[]>( "sessions", character );
		return Array.isArray( rows ) ? rows : [];
	}

	/*
	================
	sample
	================
	*/
	sample( session: Session, now = Date.now() ) {
		const c = session.client, rt = session.runtime;
		if ( !c || !rt || !c.inWorld() ) {
			if ( this.record && ++this.outSamples >= OUT_SAMPLES_END ) this.end();
			return;
		}
		this.outSamples = 0;
		const p = c.gameplay?.progression;
		if ( !p?.level ) return;
		if ( this.client !== c || this.record?.character !== rt.character ) {
			this.end();
			this.begin( c, rt.character, now );
		}
		const r = this.record!;
		for ( const e of c.eventsSince( this.seq ) ) {
			this.seq = Math.max( this.seq, e.seq );
			if ( e.kind === "kill" ) r.kills++;
			else if ( e.kind === "death" ) r.deaths++;
			else if ( e.kind === "level-up" ) r.levelUps++;
			else if ( e.kind === "stuck" ) r.stuck++;
			if ( e.kind === "kill" || e.kind === "loot" || e.kind === "level-up" ) this.lastActiveMs = now;
		}
		const here = c.localPosition()?.point;
		if ( here && this.lastPos ) {
			const moved = Math.hypot( here.x - this.lastPos.x, here.y - this.lastPos.y );
			if ( moved < IDLE_MOVE && now - this.lastActiveMs > IDLE_QUIET_MS && !c.heldByPlayer ) {
				this.idleMs += SAMPLE_MS;
			}
			if ( moved >= IDLE_MOVE ) this.lastActiveMs = Math.max( this.lastActiveMs, now - IDLE_QUIET_MS / 2 );
		}
		if ( here ) this.lastPos = { x: here.x, y: here.y };
		if ( c.heldByPlayer && !this.wasHeld ) r.playerTookControl++;
		this.wasHeld = c.heldByPlayer;

		const exp = totalExperience( p.level, Number( p.experience ?? 0 ), experienceToLevel );
		r.minutes = Math.round( (now - this.startMs) / 6000 ) / 10;
		r.level = p.level;
		if ( exp !== undefined ) r.expGained = Math.max( 0, exp - this.expStart );
		r.gold = Number( p.gold ?? r.gold );
		r.expPerHour = perHour( r.expGained, r.minutes );
		r.goldPerHour = perHour( r.gold - r.goldStart, r.minutes );
		r.toolCalls = this.toolCalls - this.toolCallsAtStart;
		r.updatedAt = new Date( now ).toISOString();
		r.idleMinutes = Math.round( this.idleMs / 6000 ) / 10;
		if ( ++this.samples % SAVE_EVERY_SAMPLES === 0 ) this.save();
	}

	private begin( c: HeadlessClient, character: string, now: number ) {
		const p = c.gameplay!.progression!;
		this.client = c;
		this.startMs = now;
		this.seq = c.lastEventSeq();
		this.expStart = totalExperience( p.level!, Number( p.experience ?? 0 ), experienceToLevel ) ?? 0;
		this.lastPos = null;
		this.lastActiveMs = now;
		this.wasHeld = c.heldByPlayer;
		this.toolCallsAtStart = this.toolCalls;
		this.samples = 0;
		this.idleMs = 0;
		const gold = Number( p.gold ?? 0 );
		this.record = {
			character,
			startedAt: new Date( now ).toISOString(),
			updatedAt: new Date( now ).toISOString(),
			minutes: 0,
			startLevel: p.level!,
			level: p.level!,
			expGained: 0,
			expPerHour: 0,
			goldStart: gold,
			gold,
			goldPerHour: 0,
			kills: 0,
			deaths: 0,
			levelUps: 0,
			idleMinutes: 0,
			playerTookControl: 0,
			toolCalls: 0,
			stuck: 0
		};
	}

	/*
	================
	end

	Saves and closes the open record (a disconnect, another character,
	the process ending).
	================
	*/
	end() {
		if ( !this.record ) return;
		this.save();
		this.record = null;
		this.client = null;
	}

	private save() {
		const r = this.record;
		if ( !r || r.minutes < 0.5 ) return;
		const rows = this.history( r.character ).filter( x => x.startedAt !== r.startedAt );
		rows.push( { ...r } );
		this.store.saveRecord( "sessions", r.character, rows.slice( -KEEP_SESSIONS ) );
	}
}

/*
================
recordText
================
*/
export function recordText( r: SessionRecord ): string {
	return [
		`${r.character} ${
			r.startedAt.slice( 0, 16 ).replace( "T", " " )
		} UTC, ${r.minutes} min: level ${r.startLevel} -> ${r.level}`,
		`  EXP ${r.expGained} (${r.expPerHour}/h) | gold ${r.gold - r.goldStart >= 0 ? "+" : ""}${
			r.gold - r.goldStart
		} (${r.goldPerHour}/h)`,
		`  kills ${r.kills} | deaths ${r.deaths} | level-ups ${r.levelUps} | idle ${r.idleMinutes} min | stuck ${r.stuck} | player took control ${r.playerTookControl} | tool calls ${r.toolCalls}`
	].join( "\n" );
}
