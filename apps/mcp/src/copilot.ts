/*
===========================================================================

copilot.ts - the character passes between the headless client and the
player's game window

The AI plays a character on its own, headless. When the player signs in
to that same character in their browser, the server replaces the AI's
session with theirs (one session per character). With the window's
Experimental row "AI co-pilot" on, the window then connects here over a
loopback WebSocket on the watch port (apps/client-next runtime/copilot):
it says which character it plays, sends a snapshot and then the world as
it changes, and issues the AI's commands in that window. The AI plays on
there while the player watches the real game; the window's button hands
the controls to the player and back.

The window closing hands the character back to the AI: after a short
grace it signs in headless again and the hunt resumes. Turning the row
off instead parks the AI (the player keeps the character); a newer login
that replaces the window leaves the AI waiting, as the first one did.

Only the game's own origin may connect, only on the loopback host names,
and only for the character this process plays. Then both sides prove they
hold the character's pairing code (made here, pasted into the window once,
shown to the player through sro_copilot): this side first, with an HMAC
over both sides' nonces, then the window in turn. The code never crosses
the socket, so a local process that squats a port or poses as the page
gets neither the game state nor the controls. Every later message, both
ways, carries a sequence number and an HMAC under a key of its direction
derived from the code and both nonces (sealed): a process that relays
the handshake between a real window and a real MCP can still read the
stream, but cannot change, insert, replay or reorder a message without
the connection closing. What the window sends is the game's state, read
as data.

===========================================================================
*/
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { GameplayState } from "@/engine/contracts/gameplay";
import type { SessionState } from "@/engine/contracts/session";
import type { EntityState, WorldEvent } from "@/engine/contracts/world";
import { type AiEvent, BERSERK_FULL, type HeadlessClient, type WindowSnapshot } from "./client";
import type { Ctx } from "./context";
import type { Runtime } from "./runtime";
import { acceptWebSocket, CLOSE_PROTOCOL, refuseUpgrade, type WebSocketPeer } from "./websocket";
import { watchHostAllowed } from "./watch";

// 2: the pairing proof (hello carries a nonce; welcome and auth carry proofs).
export const COPILOT_PROTOCOL = 2;
// What the AI does once the player's window holds the character: wait.
// "or sro_connect takes the character back" read as an invitation, and a
// model signed in again five seconds after the owner opened the window to
// watch, throwing the owner out (playtest, 2026-11-27).
const ONLY_THE_PLAYER = "Only the player may ask the AI to take it back (sro_connect take_back=true).";
const WAIT_FOR_WINDOW =
	`The AI waits: it plays on in that window once its AI co-pilot connects (Experimental settings), or signs back in by itself when the window closes. ${ONLY_THE_PLAYER}`;
const NONCE_HEX = /^[0-9a-f]{32}$/;
const NONCE_BYTES = 16;
export const COPILOT_PATH = "/copilot";
const WINDOW_POLL_MS = 200;
const COPILOT_TICK_MS = 1000;
// The window's status line, and how many recent events it looks back on.
const LINE_LIMIT = 200;
const LINE_EVENTS = 30;
// Signing back in after the window closed: tries, and the wait between.
// A restarting game server takes minutes to accept logins again.
const RETURN_TRIES = 8;
const RETURN_RETRY_MS = 30000;
const LOOPBACK_HOSTS = [ "127.0.0.1", "localhost", "[::1]" ];

// The journal entries worth showing under "AI is playing".
const NEWS_KINDS: ReadonlySet<string> = new Set( [
	"kill",
	"loot",
	"level-up",
	"goal",
	"task",
	"task-done",
	"task-failed",
	"death",
	"revived",
	"hunt",
	"hunt-stopped",
	"unique-spawn",
	"unique-killed",
	"rule",
	"no-potion"
] );

export interface CopilotConfig {
	// The game page's origin (SRO_ORIGIN) and any others allowed to connect.
	readonly gameOrigin: string;
	readonly extraOrigins: readonly string[];
	// How long a closed window has to come back before the AI signs in.
	readonly returnGraceMs: number;
}

// parked: the player keeps the character. lost: signing back in failed and
// nobody is known to hold it, so sro_connect may try again.
type CopilotMode = "headless" | "displaced" | "window" | "returning" | "parked" | "lost";

/*
================
copilotOriginAllowed

The page origins that may open the co-pilot socket: the game's own (on
a loopback name, every loopback name of the same port), and the extras.
A page elsewhere on the web never passes, so it cannot drive the
character through this socket.
================
*/
export function copilotOriginAllowed(
	origin: string | undefined,
	gameOrigin: string,
	extra: readonly string[] = []
): boolean {
	if ( !origin ) return false;
	const allowed = new Set<string>();
	for ( const entry of [ gameOrigin, ...extra ] ) {
		let url: URL;
		try {
			url = new URL( entry );
		} catch {
			continue;
		}
		allowed.add( url.origin );
		if ( LOOPBACK_HOSTS.includes( url.hostname ) ) {
			for ( const host of LOOPBACK_HOSTS ) {
				allowed.add( `${url.protocol}//${host}${url.port ? `:${url.port}` : ""}` );
			}
		}
	}
	return allowed.has( origin );
}

/*
================
pairingProof

What a side ("mcp" or "page") sends to prove it holds the code: the
HMAC-SHA-256 over the role, both nonces and the character in lower case.
The window computes the same (apps/client-next copilot-pairing.ts).
================
*/
export function pairingProof(
	code: string,
	role: "mcp" | "page",
	pageNonce: string,
	mcpNonce: string,
	character: string
): string {
	return createHmac( "sha256", Buffer.from( code, "hex" ) ).update(
		`${role}|${pageNonce}|${mcpNonce}|${character.toLowerCase()}`
	).digest( "hex" );
}

/*
================
channelKeys

The two keys of one connection's sealed messages, one per direction,
derived from the code, both nonces and the character (the window derives
the same, copilot-pairing.ts).
================
*/
export function channelKeys(
	code: string,
	pageNonce: string,
	mcpNonce: string,
	character: string
): { page: Buffer; mcp: Buffer; } {
	const key = ( side: string ) =>
		createHmac( "sha256", Buffer.from( code, "hex" ) ).update(
			`key|${side}|${pageNonce}|${mcpNonce}|${character.toLowerCase()}`
		).digest();
	return { page: key( "page" ), mcp: key( "mcp" ) };
}

/*
================
sealText / openSealed

A sealed message: { s: sequence, m: the message's JSON text, h: HMAC of
"s|m" }. openSealed returns the text only for the expected sequence and
a matching HMAC.
================
*/
export function sealText( key: Buffer, seq: number, text: string ): string {
	return JSON.stringify( {
		s: seq,
		m: text,
		h: createHmac( "sha256", key ).update( `${seq}|${text}` ).digest( "hex" )
	} );
}

export function openSealed( key: Buffer, expectedSeq: number, outer: Record<string, unknown> ): string | null {
	const { s, m, h } = outer;
	if ( s !== expectedSeq || typeof m !== "string" ) return null;
	return sameProof( h, createHmac( "sha256", key ).update( `${s}|${m}` ).digest( "hex" ) ) ? m : null;
}

function sameProof( a: unknown, b: string ): boolean {
	return typeof a === "string" && a.length === b.length && timingSafeEqual( Buffer.from( a ), Buffer.from( b ) );
}

/*
================
showPairingCode

The code as the player reads and pastes it: eight groups of four.
================
*/
export function showPairingCode( code: string ): string {
	return code.match( /.{1,4}/g )?.join( "-" ) ?? code;
}

/*
================
copilotLine

The window's line under its title: what the AI is doing, and the latest
thing that happened.
================
*/
export function copilotLine( summary: string, events: readonly AiEvent[] ): string {
	const last = [ ...events ].reverse().find( event => NEWS_KINDS.has( event.kind ) );
	const text = `${summary.charAt( 0 ).toUpperCase()}${summary.slice( 1 )}${last ? ` · ${last.text}` : ""}`;
	return text.length > LINE_LIMIT ? `${text.slice( 0, LINE_LIMIT - 1 )}…` : text;
}

function isRecord( value: unknown ): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray( value );
}

function isEntity( value: unknown ): value is EntityState {
	return isRecord( value ) && typeof value.gid === "number" && typeof value.kind === "string" &&
		typeof value.regionId === "number" && typeof value.x === "number" && typeof value.z === "number";
}

function isEvent( value: unknown ): value is WorldEvent {
	return isRecord( value ) && typeof value.kind === "string";
}

/*
================
readSnapshot

The window's snapshot, or null when it is not one for character.
================
*/
export function readSnapshot( m: Record<string, unknown>, character: string ): WindowSnapshot | null {
	const session = m.session;
	if ( !isRecord( session ) || session.phase !== "world" ) return null;
	if ( String( session.character ?? "" ).toLowerCase() !== character.toLowerCase() ) return null;
	if ( !Array.isArray( m.entities ) ) return null;
	const hp = Array.isArray( m.hp ) ?
		m.hp.filter( ( pair ): pair is [number, number] =>
			Array.isArray( pair ) && typeof pair[0] === "number" && typeof pair[1] === "number"
		) :
		[];
	return {
		session: session as unknown as SessionState,
		gameplay: isRecord( m.gameplay ) ? m.gameplay as unknown as GameplayState : null,
		entities: m.entities.filter( isEntity ),
		hp,
		dead: Array.isArray( m.dead ) ? m.dead.filter( ( gid ): gid is number => typeof gid === "number" ) : [],
		simTimeMs: typeof m.simTimeMs === "number" ? m.simTimeMs : 0,
		berserk: Number.isInteger( m.berserk ) && (m.berserk as number) >= 0 && (m.berserk as number) <= BERSERK_FULL ?
			m.berserk as number :
			0
	};
}

/*
================
Copilot
================
*/
// The AI's tips for a player who has the controls (sro_coach).
const TIP_GAP_MS = 120000;
const TIP_SHOWN_MS = 60000;
const TIP_MAX = 200;

export class Copilot {
	private mode: CopilotMode = "headless";
	private client: HeadlessClient | null = null;
	private peer: WebSocketPeer | null = null;
	// The hello this side answered, until the window proves the code back.
	private challenge: { pageNonce: string; mcpNonce: string; code: string; character: string; } | null = null;
	private authed = false;
	// The proven window's sealed messages: keys and the next sequence each way.
	private channel: { page: Buffer; mcp: Buffer; sent: number; received: number; } | null = null;
	private attached = false;
	private parked = false;
	private returnAt = 0;
	private returnTries = 0;
	private returning = false;
	private tip: { text: string; at: number; } | null = null;
	// The client whose skill catalogue was saved (saveCatalog).
	private cataloguedClient: HeadlessClient | null = null;
	// Bumped whenever the character's link changes hands: a sign-in still
	// running from before then gives up quietly.
	private generation = 0;
	private timer: ReturnType<typeof setInterval> | null = null;

	constructor( private readonly ctx: Ctx, private readonly config: CopilotConfig ) {}

	start() {
		if ( this.timer ) return;
		this.timer = setInterval( () => this.tick(), COPILOT_TICK_MS );
		this.timer.unref();
	}

	stop() {
		if ( this.timer ) clearInterval( this.timer );
		this.timer = null;
		this.dropPeer( "the AI stopped" );
	}

	// ============================================================================
	// the socket

	/*
	================
	upgrade

	A WebSocket upgrade on the watch port. Anything but the co-pilot path,
	a loopback Host and an allowed Origin is refused before the handshake.
	================
	*/
	upgrade( req: IncomingMessage, socket: Duplex, head: Buffer, port: number ) {
		const path = (req.url ?? "").split( "?" )[0];
		if ( path !== COPILOT_PATH ) {
			refuseUpgrade( socket, 404, "Not Found" );
			return;
		}
		if ( !watchHostAllowed( req.headers.host, port ) ) {
			refuseUpgrade( socket, 403, "Forbidden" );
			return;
		}
		const origin = req.headers.origin;
		if ( !copilotOriginAllowed( origin, this.config.gameOrigin, this.config.extraOrigins ) ) {
			console.error( `[sro-mcp] co-pilot: refused a connection from origin ${JSON.stringify( origin ?? "" )}` );
			refuseUpgrade( socket, 403, "Forbidden" );
			return;
		}
		acceptWebSocket( req, socket, head, peer => ({
			message: text => this.message( peer, text ),
			closed: () => this.closed( peer )
		}) );
	}

	private message( peer: WebSocketPeer, text: string ) {
		let parsed: unknown;
		try {
			parsed = JSON.parse( text );
		} catch {
			return;
		}
		if ( !isRecord( parsed ) ) return;
		let m: Record<string, unknown> = parsed;
		this.track();
		if ( peer === this.peer && this.channel ) {
			// After the proof, only sealed messages in sequence: anything else
			// was changed, inserted or replayed on the way, and ends the link.
			const inner = openSealed( this.channel.page, this.channel.received + 1, m );
			let opened: unknown = null;
			try {
				opened = inner === null ? null : JSON.parse( inner );
			} catch {
				opened = null;
			}
			if ( !isRecord( opened ) ) {
				console.error( "[sro-mcp] co-pilot: a message failed its seal; closing the window link" );
				peer.close( CLOSE_PROTOCOL );
				return;
			}
			this.channel.received++;
			m = opened;
		} else if ( m.t === "hello" ) {
			this.hello( peer, m );
			return;
		} else {
			if ( peer === this.peer && m.t === "auth" ) this.auth( peer, m );
			return;
		}
		const c = this.ctx.session.client;
		switch ( m.t ) {
			case "snapshot":
				this.adopt( peer, m );
				return;
			case "world":
				if ( this.attached && Array.isArray( m.events ) ) {
					c?.ingestWindow( { events: m.events.filter( isEvent ) } );
				}
				return;
			case "session":
				if ( this.attached && isRecord( m.state ) ) c?.ingestWindow( { session: m.state as SessionState } );
				return;
			case "time":
				if ( this.attached && typeof m.simTimeMs === "number" ) c?.ingestWindow( { simTimeMs: m.simTimeMs } );
				return;
			case "control":
				if ( typeof m.ai === "boolean" ) this.control( m.ai );
				return;
			case "park":
				this.parked = true;
				return;
			default:
				return;
		}
	}

	/*
	================
	hello

	A window says which character it plays. Welcome it only for this
	process's character, only one proven window at a time, and only once
	the AI no longer holds the character itself: a real window signed in
	to it, which ended the AI's headless session. Any other window is told
	goodbye and tries the next port (another MCP process); a real one that
	came early is welcome on its next round. The welcome proves this side
	holds the pairing code; the window must prove it back (auth). A window
	that said hello but never proved anything does not hold the place.
	================
	*/
	private hello( peer: WebSocketPeer, m: Record<string, unknown> ) {
		const rt = this.ctx.session.runtime;
		const bye = ( why: string ) => {
			peer.send( JSON.stringify( { t: "bye", why } ) );
			peer.close();
		};
		if ( m.v !== COPILOT_PROTOCOL ) return bye( "another protocol version: refresh the game page" );
		const pageNonce = typeof m.nonce === "string" ? m.nonce : "";
		if ( !NONCE_HEX.test( pageNonce ) ) return bye( "no nonce" );
		const c = this.ctx.session.client;
		if ( !c || !rt ) return bye( "no AI is playing" );
		if ( c.link === "local" && c.inWorld() ) return bye( "the AI is playing this character itself" );
		if ( String( m.character ?? "" ).toLowerCase() !== rt.character.toLowerCase() ) {
			return bye( "this AI plays another character" );
		}
		if ( this.peer && this.peer !== peer && this.peer.isOpen() ) {
			if ( this.authed ) return bye( "another window is attached" );
			this.peer.close();
		}
		const code = this.ctx.store.copilotCode( rt.character );
		const mcpNonce = randomBytes( NONCE_BYTES ).toString( "hex" );
		this.peer = peer;
		this.challenge = { pageNonce, mcpNonce, code, character: rt.character };
		this.authed = false;
		this.channel = null;
		this.attached = false;
		this.parked = false;
		peer.send( JSON.stringify( {
			t: "welcome",
			v: COPILOT_PROTOCOL,
			nonce: mcpNonce,
			proof: pairingProof( code, "mcp", pageNonce, mcpNonce, rt.character )
		} ) );
	}

	/*
	================
	auth

	The window's proof that it holds the pairing code. Wrong, and the
	socket closes before the window can send or receive anything else.
	================
	*/
	private auth( peer: WebSocketPeer, m: Record<string, unknown> ) {
		const ch = this.challenge;
		if ( this.authed || !ch ) return;
		const expected = pairingProof( ch.code, "page", ch.pageNonce, ch.mcpNonce, ch.character );
		if ( !sameProof( m.proof, expected ) ) {
			console.error( "[sro-mcp] co-pilot: a window did not prove the pairing code" );
			peer.close( CLOSE_PROTOCOL );
			return;
		}
		this.authed = true;
		this.channel = { ...channelKeys( ch.code, ch.pageNonce, ch.mcpNonce, ch.character ), sent: 0, received: 0 };
	}

	/*
	================
	sendSealed

	One message to the proven window, sealed under this side's key.
	================
	*/
	private sendSealed( message: Record<string, unknown> ) {
		const channel = this.channel;
		if ( !channel || !this.peer ) return;
		this.peer.send( sealText( channel.mcp, ++channel.sent, JSON.stringify( message ) ) );
	}

	/*
	================
	adopt

	The window's snapshot: the character is played there from now on.
	The hunt restarts on the new feed (held, then released), walking
	back to its area if the player moved the character away.
	================
	*/
	private adopt( peer: WebSocketPeer, m: Record<string, unknown> ) {
		const c = this.ctx.session.client, rt = this.ctx.session.runtime;
		if ( !c || !rt ) return;
		const snapshot = readSnapshot( m, rt.character );
		if ( !snapshot ) {
			console.error( `[sro-mcp] co-pilot: the window's snapshot is not ${rt.character} in the world; closing` );
			peer.close( CLOSE_PROTOCOL );
			return;
		}
		this.generation++;
		rt.hold( "away" );
		c.attachWindow(
			message => {
				if ( this.peer === peer ) this.sendSealed( message );
			},
			snapshot,
			this.ctx.store.loadRecord( "catalog", rt.character )
		);
		this.ctx.store.saveRecord( "window", rt.character, { attachedAt: new Date().toISOString() } );
		this.attached = true;
		this.mode = "window";
		this.returnAt = 0;
		this.returnTries = 0;
		c.note(
			"window",
			`The player's game window joined: the AI plays ${rt.character} there while they watch.`
		);
		rt.release( "away" );
		this.present( c, rt );
	}

	/*
	================
	control

	The window's button: the player takes the controls, or hands them back.
	================
	*/
	private control( ai: boolean ) {
		const c = this.ctx.session.client, rt = this.ctx.session.runtime;
		if ( !this.attached || !c || !rt || ai !== c.heldByPlayer ) return;
		if ( ai ) {
			c.heldByPlayer = false;
			c.note( "control", "The player handed the controls back: the AI plays again." );
			rt.release( "player" );
		} else {
			rt.hold( "player" );
			c.heldByPlayer = true;
			c.note( "control", "The player took the controls in their window; the AI waits." );
		}
		this.present( c, rt );
	}

	/*
	================
	closed

	The window went away. Replaced by a newer login, the AI waits as it
	did the first time; parked, it waits for sro_connect; otherwise it
	takes the character back after the grace.
	================
	*/
	private closed( peer: WebSocketPeer ) {
		if ( peer !== this.peer ) return;
		this.peer = null;
		this.challenge = null;
		this.authed = false;
		this.channel = null;
		const wasAttached = this.attached;
		this.attached = false;
		const c = this.ctx.session.client, rt = this.ctx.session.runtime;
		if ( !wasAttached || !c || !rt || c.link !== "window" ) return;
		const replaced = c.sessionReplaced();
		rt.hold( "away" );
		rt.release( "player" );
		c.detachWindow(
			this.parked ? "The player keeps this character in their window" : "The player's window closed"
		);
		this.generation++;
		if ( replaced ) {
			this.mode = "displaced";
			c.note(
				"displaced",
				`${rt.character} was signed in from another window. ${WAIT_FOR_WINDOW}`
			);
		} else if ( this.parked ) {
			this.mode = "parked";
			c.note(
				"window",
				`The player turned the AI co-pilot off and keeps playing; the AI waits. ${ONLY_THE_PLAYER}`
			);
		} else {
			this.mode = "returning";
			this.returnAt = Date.now() + this.config.returnGraceMs;
			c.note(
				"window",
				`The player's window closed: the AI signs back in within ${
					Math.round( this.config.returnGraceMs / 1000 )
				} s and plays on.`
			);
		}
		this.present( c, rt );
	}

	private dropPeer( why: string ) {
		const peer = this.peer;
		if ( peer?.isOpen() ) {
			if ( this.channel ) this.sendSealed( { t: "bye", why } );
			else peer.send( JSON.stringify( { t: "bye", why } ) );
		}
		this.peer = null;
		this.challenge = null;
		this.authed = false;
		this.channel = null;
		this.attached = false;
		peer?.close();
	}

	/*
	================
	playerHolds

	True while the character is in the player's own window, with the
	co-pilot or without: a sign-in now would throw the player out, so
	sro_connect refuses unless the player asked to take it back.
	================
	*/
	playerHolds(): boolean {
		return this.mode === "window" || this.mode === "displaced" || this.mode === "parked";
	}

	/*
	================
	canJoin

	A window of this character was joined before and its skill catalogue is
	saved, so a new process can join it instead of signing in.
	================
	*/
	canJoin( character: string ): boolean {
		return !!this.ctx.store.loadRecord( "window", character ) &&
			!!this.ctx.store.loadRecord( "catalog", character );
	}

	/*
	================
	waitForWindow

	Wait up to ms for the player's window to join the session's client: a
	new process signing in would throw that window out (owner, 2026-11-27:
	every new AI session replaced the watched window). The window retries
	its ports every few seconds and proves the pairing code as ever. True
	once it is joined.
	================
	*/
	async waitForWindow( ms: number ): Promise<boolean> {
		const deadline = Date.now() + ms;
		while ( Date.now() < deadline ) {
			if ( this.attached && this.ctx.session.client?.link === "window" ) return true;
			await new Promise( resolve => setTimeout( resolve, WINDOW_POLL_MS ) );
		}
		return this.attached && this.ctx.session.client?.link === "window";
	}

	// The catalogue a later window join needs, saved once per signed-in client.
	private saveCatalog( c: HeadlessClient, character: string ) {
		const catalog = c.gameplay?.skillCatalog;
		if ( this.cataloguedClient === c || c.link !== "local" || !catalog?.length ) return;
		this.cataloguedClient = c;
		this.ctx.store.saveRecord( "catalog", character, catalog );
	}

	/*
	================
	renewCode

	A new pairing code for the character: every browser paired with the
	old one must be paired again, and any window connected now lets go.
	================
	*/
	renewCode( character: string ): string {
		const code = this.ctx.store.copilotCode( character, true );
		// Any window, attached or still in its handshake, holds the old code:
		// none of it may finish or stay.
		if ( this.peer ) this.dropPeer( "the pairing code changed" );
		this.challenge = null;
		return code;
	}

	// ============================================================================
	// handoff

	/*
	================
	tick

	Once a second: notice a new client (connect, disconnect), a headless
	session another login replaced, a return that is due; and tell the
	window what the AI is doing.
	================
	*/
	private tick() {
		this.track();
		const c = this.ctx.session.client, rt = this.ctx.session.runtime;
		if ( !c || !rt ) return;
		this.saveCatalog( c, rt.character );
		if ( this.mode === "headless" && c.link === "local" && c.sessionReplaced() ) {
			this.mode = "displaced";
			rt.hold( "away" );
			c.note(
				"displaced",
				`${rt.character} was signed in from another window. ${WAIT_FOR_WINDOW}`
			);
		}
		if ( this.mode === "returning" && !this.returning && Date.now() >= this.returnAt ) {
			void this.signBackIn( c, rt );
		}
		this.present( c, rt );
	}

	/*
	================
	track

	sro_connect or sro_disconnect replaced the character's client: what
	the window link knew belongs to the old one. Checked before anything
	reads the link, so a window that joins right after a connect stays.
	================
	*/
	private track() {
		const c = this.ctx.session.client;
		if ( c === this.client ) return;
		this.client = c;
		this.mode = "headless";
		this.returnAt = 0;
		this.returnTries = 0;
		this.parked = false;
		this.generation++;
		if ( this.peer ) this.dropPeer( "the AI left the character" );
	}

	/*
	================
	signBackIn

	The window is gone for good: sign in headless and play on. A window
	that comes back first wins (generation).
	================
	*/
	private async signBackIn( c: HeadlessClient, rt: Runtime ) {
		const generation = this.generation;
		this.returning = true;
		try {
			c.restartLocal();
			await c.signIn();
			if ( generation !== this.generation ) return;
			await c.enterWorld( rt.character );
			if ( generation !== this.generation ) return;
			this.mode = "headless";
			this.returnTries = 0;
			c.note( "window", "Back in the world without the window: the AI plays on." );
			rt.release( "away" );
		} catch ( error ) {
			if ( generation !== this.generation ) return;
			const why = error instanceof Error ? error.message : String( error );
			if ( ++this.returnTries >= RETURN_TRIES ) {
				this.mode = "lost";
				c.note( "window", `Could not sign back in (${why}). Call sro_connect to try again.` );
			} else {
				this.returnAt = Date.now() + RETURN_RETRY_MS;
				c.note( "window", `Could not sign back in (${why}); trying again in ${RETURN_RETRY_MS / 1000} s.` );
			}
		} finally {
			this.returning = false;
		}
	}

	/*
	================
	present

	Where the character is played, for sro_status and the watch page,
	and the AI's line for the window.
	================
	*/
	private present( c: HeadlessClient, rt: Runtime ) {
		c.presence = this.describe( c );
		if ( this.attached && this.peer ) {
			// Paused, the hunt's last news is stale: the line says only why,
			// or the AI's tip for the player who has the controls (sro_coach).
			const news = rt.held() ? [] : c.eventsSince( c.lastEventSeq() - LINE_EVENTS );
			const tip = this.tip && Date.now() - this.tip.at < TIP_SHOWN_MS && rt.held() ? this.tip.text : "";
			const line = tip ? `AI tip: ${tip}` : copilotLine( rt.huntSummary(), news );
			this.sendSealed( { t: "status", line } );
		}
	}

	/*
	================
	showTip

	A tip for the player in the window's badge (the line under the title,
	which wraps), shown while the player has the controls. At most one
	every TIP_GAP_MS; undefined when shown, else why not.
	================
	*/
	showTip( text: string, playerHasControls: boolean ): string | undefined {
		if ( !this.attached || !this.peer ) return "No game window is linked (AI co-pilot).";
		if ( !playerHasControls ) return "Tips are for when the player has taken the controls.";
		const now = Date.now();
		if ( this.tip && now - this.tip.at < TIP_GAP_MS ) {
			return `One tip every ${TIP_GAP_MS / 60000} minutes: wait ${
				Math.ceil( (TIP_GAP_MS - (now - this.tip.at)) / 1000 )
			} s.`;
		}
		this.tip = { text: text.replace( /\s+/g, " " ).trim().slice( 0, TIP_MAX ), at: now };
		return undefined;
	}

	private describe( c: HeadlessClient ): string {
		switch ( this.mode ) {
			case "window":
				return c.heldByPlayer ?
					"in the player's game window; the player has the controls and the AI waits" :
					"in the player's game window; the AI plays while the player watches";
			case "displaced":
				return "signed in from another window; the AI waits for that window's co-pilot, or for the window to close";
			case "returning":
				return `the player's window closed; signing back in ${
					Math.max( 0, Math.ceil( (this.returnAt - Date.now()) / 1000 ) )
				} s from now`;
			case "parked":
				return "with the player (co-pilot off); the AI waits";
			case "lost":
				return "signing back in failed; sro_connect tries again";
			default:
				return "headless (no game window attached)";
		}
	}
}
