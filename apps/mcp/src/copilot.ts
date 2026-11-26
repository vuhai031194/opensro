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
and only for the character this process plays. What the window sends is
the game's state, read as data.

===========================================================================
*/
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { GameplayState } from "@/engine/contracts/gameplay";
import type { SessionState } from "@/engine/contracts/session";
import type { EntityState, WorldEvent } from "@/engine/contracts/world";
import type { AiEvent, HeadlessClient, WindowSnapshot } from "./client";
import type { Ctx } from "./context";
import type { Runtime } from "./runtime";
import { acceptWebSocket, CLOSE_PROTOCOL, refuseUpgrade, type WebSocketPeer } from "./websocket";
import { watchHostAllowed } from "./watch";

export const COPILOT_PROTOCOL = 1;
export const COPILOT_PATH = "/copilot";
const COPILOT_TICK_MS = 1000;
// The window's status line, and how many recent events it looks back on.
const LINE_LIMIT = 200;
const LINE_EVENTS = 30;
// Signing back in after the window closed: tries, and the wait between.
const RETURN_TRIES = 3;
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

type CopilotMode = "headless" | "displaced" | "window" | "returning" | "parked";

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
		simTimeMs: typeof m.simTimeMs === "number" ? m.simTimeMs : 0
	};
}

/*
================
Copilot
================
*/
export class Copilot {
	private mode: CopilotMode = "headless";
	private client: HeadlessClient | null = null;
	private peer: WebSocketPeer | null = null;
	private attached = false;
	private parked = false;
	private returnAt = 0;
	private returnTries = 0;
	private returning = false;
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
		let m: unknown;
		try {
			m = JSON.parse( text );
		} catch {
			return;
		}
		if ( !isRecord( m ) ) return;
		this.track();
		if ( m.t === "hello" ) {
			this.hello( peer, m );
			return;
		}
		// Only the welcomed window speaks after hello.
		if ( peer !== this.peer ) return;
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
	process's character, only one window at a time, and only once the AI
	no longer holds the character itself: a real window signed in to it,
	which ended the AI's headless session. A local process that merely
	claims to be the page cannot take a character the AI is playing. Any
	other window is told goodbye and tries the next port (another MCP
	process); a real one that came early is welcome on its next round.
	================
	*/
	private hello( peer: WebSocketPeer, m: Record<string, unknown> ) {
		const rt = this.ctx.session.runtime;
		const bye = ( why: string ) => {
			peer.send( JSON.stringify( { t: "bye", why } ) );
			peer.close();
		};
		if ( m.v !== COPILOT_PROTOCOL ) return bye( "another protocol version" );
		const c = this.ctx.session.client;
		if ( !c || !rt ) return bye( "no AI is playing" );
		if ( c.link === "local" && c.inWorld() ) return bye( "the AI is playing this character itself" );
		if ( String( m.character ?? "" ).toLowerCase() !== rt.character.toLowerCase() ) {
			return bye( "this AI plays another character" );
		}
		if ( this.peer && this.peer !== peer && this.peer.isOpen() ) return bye( "another window is attached" );
		this.peer = peer;
		this.attached = false;
		this.parked = false;
		peer.send( JSON.stringify( { t: "welcome", v: COPILOT_PROTOCOL } ) );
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
			peer.close( CLOSE_PROTOCOL );
			return;
		}
		this.generation++;
		rt.hold( "away" );
		c.attachWindow( message => peer.send( JSON.stringify( message ) ), snapshot );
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
				`${rt.character} was signed in from another window. The AI waits for that window's co-pilot, or sro_connect takes the character back.`
			);
		} else if ( this.parked ) {
			this.mode = "parked";
			c.note(
				"window",
				"The player turned the AI co-pilot off and keeps playing; the AI waits. sro_connect takes the character back."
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
		this.peer = null;
		this.attached = false;
		if ( peer?.isOpen() ) {
			peer.send( JSON.stringify( { t: "bye", why } ) );
			peer.close();
		}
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
		if ( this.mode === "headless" && c.link === "local" && c.sessionReplaced() ) {
			this.mode = "displaced";
			rt.hold( "away" );
			c.note(
				"displaced",
				`${rt.character} was signed in from another window. The AI waits: it plays on in that window once its AI co-pilot connects (Experimental settings), or sro_connect takes the character back.`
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
				this.mode = "parked";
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
			// Paused, the hunt's last news is stale: the line says only why.
			const news = rt.held() ? [] : c.eventsSince( c.lastEventSeq() - LINE_EVENTS );
			const line = copilotLine( rt.huntSummary(), news );
			this.peer.send( JSON.stringify( { t: "status", line } ) );
		}
	}

	private describe( c: HeadlessClient ): string {
		switch ( this.mode ) {
			case "window":
				return c.heldByPlayer ?
					"in the player's game window; the player has the controls and the AI waits" :
					"in the player's game window; the AI plays while the player watches";
			case "displaced":
				return "signed in from another window; the AI waits for that window's co-pilot (or sro_connect)";
			case "returning":
				return `the player's window closed; signing back in ${
					Math.max( 0, Math.ceil( (this.returnAt - Date.now()) / 1000 ) )
				} s from now`;
			case "parked":
				return "with the player (co-pilot off, or signing back in failed); sro_connect takes it back";
			default:
				return "headless (no game window attached)";
		}
	}
}
