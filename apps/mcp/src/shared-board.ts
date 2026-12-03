/*
===========================================================================

shared-board.ts - the trouble spots and hunt seats of every player's AI

The AIs on one machine share trouble spots and hunt seats through files
(store.ts). This board shares them with every player's AI on the shard,
through the Agent's /title/ai-shared (port-only, SRO_AI_SHARED on the
server; agent/aishared), posted with the control key the session signed in
with (owner, 2026-11-30: layer 3). The board is read every READ_MS while
in the world; each new spot and seat is posted as it is noted.

Nothing from it is trusted alone: a remote spot counts as this character's
own trouble only when two accounts report it, or this machine's file
agrees (runtime-escape.ts sharedTrouble); otherwise it only lowers a
field's score. Seats only count as crowd. Only spots outdoors are posted:
a dungeon's coordinates would land on a field.

A server without the board (404), or a session without a control key,
turns it off for OFF_MS; SRO_AI_SHARED=0 turns it off for good.

===========================================================================
*/
import type { HeadlessClient } from "./client";
import type { HuntSeat, TroubleSpot } from "./store";

const READ_MS = 60000;
const OFF_MS = 30 * 60000;
const BUSY_MS = 5 * 60000;
// Answers the board keeps (Agent aishared maxSpots / seats), read at most.
const SPOTS_MOST = 4000;
const SEATS_MOST = 500;
const OFF_CODES: ReadonlySet<string> = new Set( [ "AI_SHARED_DISABLED", "NO_KEY", "CONTROL_KEY_REQUIRED" ] );

// A spot as the board shares it: by is the reporter's account as this
// reader sees it (two tags agreeing make a spot trusted). The board names
// no one: who is the tag, so no two accounts read as one.
export type SharedSpot = TroubleSpot & { readonly by: string; };
// A seat carries no name or tag (the board tells no one where a player
// hunts): who only keeps the seats apart.
export type SharedSeat = HuntSeat & { readonly who: string; };

type BoardAnswer = {
	now?: unknown;
	spots?: unknown;
	seats?: unknown;
};

/*
================
readBoard

The board's answer as local entries: ages measured against the board's
own clock (now), so another machine's clock does not shift them; this
character's own spots and seat left out. Rows that are not the board's shape are
left out.
================
*/
export function readBoard( body: unknown, localNow: number ): { spots: SharedSpot[]; seats: SharedSeat[]; } {
	const answer = (body ?? {}) as BoardAnswer;
	if ( typeof answer.now !== "number" ) return { spots: [], seats: [] };
	const shift = localNow - answer.now;
	const row = ( v: unknown ) => (v ?? {}) as Record<string, unknown>;
	const num = ( v: unknown ) => typeof v === "number" && Number.isFinite( v );
	const spots: SharedSpot[] = [];
	for ( const value of (Array.isArray( answer.spots ) ? answer.spots : []).slice( 0, SPOTS_MOST ) ) {
		const s = row( value );
		if ( !num( s.x ) || !num( s.y ) || !num( s.at ) || s.layer !== 0 ) continue;
		// Its own spots are in this machine's file already: read twice, one
		// death counted as two and refused a pin (sro-94, 2026-11-30).
		if ( typeof s.kind !== "string" || typeof s.by !== "string" || s.mine === true ) continue;
		spots.push( {
			x: s.x as number,
			y: s.y as number,
			at: (s.at as number) + shift,
			kind: s.kind,
			who: `~${s.by}`,
			by: s.by,
			...(num( s.species ) && (s.species as number) > 0 ? { species: s.species as number } : {})
		} );
	}
	const seats: SharedSeat[] = [];
	for ( const value of (Array.isArray( answer.seats ) ? answer.seats : []).slice( 0, SEATS_MOST ) ) {
		const s = row( value );
		if ( !num( s.x ) || !num( s.y ) || !num( s.radius ) || !num( s.at ) || s.layer !== 0 || s.mine === true ) {
			continue;
		}
		seats.push( {
			x: s.x as number,
			y: s.y as number,
			radius: s.radius as number,
			at: (s.at as number) + shift,
			who: `~seat${seats.length}`
		} );
	}
	return { spots, seats };
}

/*
================
SharedBoard
================
*/
export class SharedBoard {
	private spots: SharedSpot[] = [];
	private seats: SharedSeat[] = [];
	private readAt = 0;
	private offUntil = 0;
	private busy = false;
	// Whether a read was ever answered, and why the board was turned off.
	private readOk = false;
	private offWhy = "";
	private readonly queue: { spot?: Record<string, number | string>; seat?: Record<string, number>; }[] = [];

	constructor(
		private readonly client: () => HeadlessClient | null,
		private readonly env: NodeJS.ProcessEnv
	) {}

	enabled(): boolean {
		return this.env.SRO_AI_SHARED !== "0";
	}

	trouble(): readonly SharedSpot[] {
		return this.spots;
	}

	others(): readonly SharedSeat[] {
		return this.seats;
	}

	/*
	================
	summary

	One status line: what the board holds for this character, or why it
	is off; undefined before the first read.
	================
	*/
	summary( now = Date.now() ): string | undefined {
		if ( !this.enabled() ) return "Shared board: off (SRO_AI_SHARED=0)";
		if ( now < this.offUntil && !this.readOk ) return `Shared board: off (${this.offWhy || "not answering"})`;
		if ( !this.readOk ) return undefined;
		const others = this.spots.filter( s => s.who.startsWith( "~" ) );
		const accounts = new Set( others.map( s => s.by ) ).size;
		return `Shared board: ${others.length} spots from ${accounts} other accounts, ${this.seats.length} seats, read ${
			Math.round( (now - this.readAt) / 1000 )
		} s ago`;
	}

	/*
	================
	tick

	Read the board when READ_MS passed, or post what waits.
	================
	*/
	tick( now = Date.now() ) {
		if ( !this.ready( now ) ) return;
		const next = this.queue.shift();
		if ( next ) void this.call( next, now );
		else if ( now - this.readAt >= READ_MS ) void this.call( {}, now );
	}

	postSpot( spot: TroubleSpot, outdoors: boolean ) {
		if ( !outdoors || !this.enabled() ) return;
		this.queue.push( {
			spot: {
				x: Math.round( spot.x ),
				y: Math.round( spot.y ),
				layer: 0,
				kind: spot.kind,
				...(spot.species ? { species: spot.species } : {})
			}
		} );
		this.tick();
	}

	postSeat( seat: HuntSeat, outdoors: boolean ) {
		if ( !outdoors || !this.enabled() ) return;
		// One seat waits at most: only the latest counts.
		const waiting = this.queue.findIndex( q => q.seat );
		if ( waiting >= 0 ) this.queue.splice( waiting, 1 );
		this.queue.push( {
			seat: { x: Math.round( seat.x ), y: Math.round( seat.y ), layer: 0, radius: Math.round( seat.radius ) }
		} );
		this.tick();
	}

	private ready( now: number ): boolean {
		const c = this.client();
		return this.enabled() && !this.busy && now >= this.offUntil && !!c?.inWorld();
	}

	/*
	================
	call

	One call; its answer replaces what is held. A refusal that will not
	change soon turns the board off for a while; a failure keeps what was
	read.
	================
	*/
	private async call(
		entry: { spot?: Record<string, number | string>; seat?: Record<string, number>; },
		now: number
	) {
		const c = this.client();
		if ( !c ) return;
		this.busy = true;
		this.readAt = now;
		try {
			const answer = await c.aiShared( entry );
			if ( answer.ok ) {
				const board = readBoard( answer.body, Date.now() );
				this.spots = board.spots;
				this.seats = board.seats;
				this.readOk = true;
			} else if ( OFF_CODES.has( answer.code ?? "" ) || answer.status === 404 ) {
				this.offUntil = Date.now() + OFF_MS;
				this.offWhy = answer.code ?? `HTTP ${answer.status}`;
				this.readOk = false;
				this.queue.length = 0;
			} else if ( answer.code === "RATE_LIMITED" ) {
				this.offUntil = Date.now() + BUSY_MS;
			}
		} catch {
			// No answer in time: the next read tries again.
		} finally {
			this.busy = false;
		}
	}
}
