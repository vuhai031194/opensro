/*
===========================================================================

copilot.ts - the AI co-pilot: a local AI plays the character in this window

Port-only, not native (Experimental row "AI co-pilot", off by default).
A Silkroad MCP process (apps/mcp) plays a character on its own; when the
player signs in to that same character here, the server moves the session
to this window. With the row on, this owner then finds the MCP on this
machine (ws://127.0.0.1, ports COPILOT_FIRST_PORT onward), says which
character this window plays, mirrors what the simulation publishes and
hands the AI's gameplay commands to the simulation, so the AI keeps
playing while the player watches the real game. The player can take
control (the AI's commands are then refused here) and give it back.
When this window closes, the MCP signs the character back in itself;
turning the row off instead parks the AI (setEnabled).

The runtime hands it what it already polled from the simulation (the
world batches, session states and simulation time, observe*), and issues
the gameplay commands frame() returns at its own call site, so the frame
order stays visible in runtime.ts. It owns no timer: the frame clock
drives connection attempts and the send cadence, and the socket's
callbacks only queue for frame() to apply. Off, or out of the world, it
opens no socket and sends nothing.

===========================================================================
*/
import type { CopilotView } from "@/engine/contracts/runtime";
import type { EntityState, WorldBatch, WorldEvent } from "@/engine/contracts/world";
import type { GameplayCommand, GameplayState } from "@/engine/contracts/gameplay";
import type { SessionState } from "@/engine/contracts/session";
import { mergeGameplaySnapshots } from "@/engine/foundation/gameplay/gameplay-snapshot";

export const COPILOT_PROTOCOL = 1;
export const COPILOT_FIRST_PORT = 7788;
const COPILOT_PORT_COUNT = 10;
const COPILOT_PATH = "/copilot";
// A port that does not answer moves to the next one at once; a whole
// unanswered round waits this long before the next.
const COPILOT_RETRY_MS = 2000;
const COPILOT_NEXT_PORT_MS = 150;
// World changes leave in batches at most this often; time every second.
const COPILOT_SEND_GAP_MS = 100;
const COPILOT_TIME_GAP_MS = 1000;
// A stalled AI process must not grow the page: past this many queued
// events the queue is dropped and a fresh snapshot sent instead.
const COPILOT_MAX_QUEUED = 4096;
const COPILOT_MAX_LINE = 240;

// The world events the AI reads; presentation-only events stay here.
const FORWARDED_EVENTS: ReadonlySet<string> = new Set( [
	"spawn",
	"state",
	"despawn",
	"reset",
	"travel",
	"gameplay",
	"hp-seed",
	"hp-refresh",
	"hp-revive",
	"hp-result",
	"level-up"
] );

// The gameplay commands the AI may give this window: play, buy and sell
// at NPCs, train, party, chat and its own pet. Trades with other players,
// drops, mall purchases and GM paths never pass, whatever the AI sends.
export const COPILOT_COMMANDS: ReadonlySet<string> = new Set( [
	"select",
	"release-target",
	"select-nearest-monster",
	"attack",
	"skill",
	"move",
	"pickup",
	"pickup-nearest",
	"item-use",
	"stat-increase",
	"skill-train",
	"mastery-train",
	"rebirth",
	"npc-talk",
	"npc-choice",
	"npc-close",
	"shop-open",
	"shop-buy",
	"shop-sell",
	"shop-repair",
	"chat",
	"party-invite-named",
	"social-consent",
	"party-leave",
	"quest-reward",
	"quickslot-set",
	"quickslot-bind",
	"inventory-move",
	"inventory-sort",
	"avatar-move",
	"mount",
	"cos-select",
	"cos-follow",
	"cos-attack",
	"cos-behavior",
	"cos-cancel",
	"cos-ride",
	"effect-cancel",
	"return-cancel",
	"gathering-cancel"
] );

// Catalogues the AI never reads, left out of what is sent.
const UNSENT_FIELDS: ReadonlySet<string> = new Set( [ "gmCatalog" ] );

export interface Copilot {
	observeWorld( batch: WorldBatch ): void;
	observeSession( state: SessionState ): void;
	observeTime( simulationTimeMs: number ): void;
	setEnabled( enabled: boolean ): void;
	toggleControl(): void;
	// The AI's gameplay commands to issue this frame (none while the player plays).
	frame( now: number ): readonly GameplayCommand[];
	view(): CopilotView;
	dispose(): void;
}

type Inbound = { readonly socket: number; readonly message: Record<string, unknown> | "open" | "close"; };

/*
================
copilotJson

JSON without byte arrays (native payloads the AI does not read) and
without the catalogues it never uses.
================
*/
export function copilotJson( value: unknown ): string {
	return JSON.stringify( value, ( key, field ) => {
		if ( UNSENT_FIELDS.has( key ) ) return undefined;
		if ( ArrayBuffer.isView( field ) || field instanceof ArrayBuffer ) return undefined;
		return field;
	} );
}

/*
================
createCopilot

openSocket is the browser's WebSocket by default; a test passes a fake.
================
*/
export function createCopilot(
	openSocket: ( url: string ) => WebSocket = url => new WebSocket( url )
): Copilot {
	let enabled = false, aiPlays = true;
	let commands: GameplayCommand[] = [];
	let socket: WebSocket | null = null, socketId = 0, welcomed = false;
	let port = COPILOT_FIRST_PORT, roundStartPort = COPILOT_FIRST_PORT, nextAttemptAt = 0;
	let lastSendAt = 0, lastTimeAt = 0, line = "";
	let session: SessionState | null = null, sessionDirty = false, simTimeMs = 0;
	let gameplay: GameplayState | null = null;
	let outbox: WorldEvent[] = [], needSnapshot = false;
	const entities = new Map<number, EntityState>(), hp = new Map<number, number>(), dead = new Set<number>();
	const inbox: Inbound[] = [];

	/*
	================
	mirror

	The same fold the AI makes of the stream: entities, merged gameplay
	and the health the effective-HP events carry. Kept from the first
	batch on, so a late connection starts from a whole snapshot.
	================
	*/
	function mirror( event: WorldEvent ) {
		switch ( event.kind ) {
			case "reset":
				if ( !event.resync ) {
					entities.clear();
					hp.clear();
					dead.clear();
				}
				return;
			case "spawn":
			case "state":
				entities.set( event.entity.gid, event.entity );
				if ( event.kind === "spawn" ) dead.delete( event.entity.gid );
				return;
			case "despawn":
				entities.delete( event.gid );
				hp.delete( event.gid );
				dead.delete( event.gid );
				return;
			case "gameplay":
				gameplay = mergeGameplaySnapshots( gameplay, event.state, event.delta === true );
				return;
			case "hp-seed":
			case "hp-refresh":
				hp.set( event.gid, event.hp );
				return;
			case "hp-revive":
				dead.delete( event.gid );
				return;
			case "hp-result":
				if ( event.fatal ) dead.add( event.gid );
				return;
			default:
				return;
		}
	}

	function send( message: Record<string, unknown> ) {
		socket?.send( copilotJson( message ) );
	}

	function snapshot() {
		send( {
			t: "snapshot",
			session,
			gameplay,
			entities: [ ...entities.values() ],
			hp: [ ...hp ],
			dead: [ ...dead ],
			simTimeMs
		} );
		send( { t: "control", ai: aiPlays } );
		outbox = [];
		needSnapshot = false;
		sessionDirty = false;
	}

	/*
	================
	close

	Drop the socket; later callbacks of it are ignored by id.
	================
	*/
	function close() {
		if ( socket ) {
			socket.onopen =
				socket.onmessage =
				socket.onclose =
				socket.onerror =
					null;
			socket.close();
		}
		socket = null;
		welcomed = false;
		outbox = [];
	}

	/*
	================
	open

	One attempt at the current port; the callbacks only queue.
	================
	*/
	function open( now: number ) {
		const id = ++socketId;
		try {
			socket = openSocket( `ws://127.0.0.1:${port}${COPILOT_PATH}` );
		} catch {
			socket = null;
			nextPort( now );
			return;
		}
		socket.onopen = () => inbox.push( { socket: id, message: "open" } );
		socket.onclose = () => inbox.push( { socket: id, message: "close" } );
		socket.onerror = () => {};
		socket.onmessage = event => {
			if ( typeof event.data !== "string" ) return;
			try {
				const message = JSON.parse( event.data ) as unknown;
				if ( message && typeof message === "object" ) {
					inbox.push( { socket: id, message: message as Record<string, unknown> } );
				}
			} catch {
				// A frame that is not JSON is not from the MCP; ignore it.
			}
		};
	}

	function nextPort( now: number ) {
		port = port + 1 >= COPILOT_FIRST_PORT + COPILOT_PORT_COUNT ? COPILOT_FIRST_PORT : port + 1;
		nextAttemptAt = now + (port === roundStartPort ? COPILOT_RETRY_MS : COPILOT_NEXT_PORT_MS);
	}

	/*
	================
	apply

	One queued socket event. Commands run only while the AI plays.
	================
	*/
	function apply( entry: Inbound, now: number ) {
		if ( entry.socket !== socketId || !socket ) return;
		const message = entry.message;
		if ( message === "open" ) {
			send( { t: "hello", v: COPILOT_PROTOCOL, character: session?.character ?? "" } );
			return;
		}
		if ( message === "close" ) {
			const wasWelcomed = welcomed;
			close();
			if ( wasWelcomed ) nextAttemptAt = now + COPILOT_RETRY_MS;
			else nextPort( now );
			return;
		}
		switch ( message.t ) {
			case "welcome":
				welcomed = true;
				roundStartPort = port;
				snapshot();
				return;
			case "bye":
				close();
				nextPort( now );
				return;
			case "status":
				if ( typeof message.line === "string" ) line = message.line.slice( 0, COPILOT_MAX_LINE );
				return;
			case "command": {
				const command = message.command as { kind?: unknown; } | null;
				if ( !aiPlays || !welcomed || !command || typeof command.kind !== "string" ) return;
				if ( !COPILOT_COMMANDS.has( command.kind ) ) return;
				commands.push( command as GameplayCommand );
				return;
			}
			default:
				return;
		}
	}

	/*
	================
	flush

	The changes since the last send, at most every COPILOT_SEND_GAP_MS.
	================
	*/
	function flush( now: number ) {
		if ( needSnapshot ) {
			snapshot();
			lastSendAt = now;
			return;
		}
		if ( now - lastSendAt < COPILOT_SEND_GAP_MS ) return;
		lastSendAt = now;
		if ( outbox.length ) {
			send( { t: "world", events: outbox } );
			outbox = [];
		}
		if ( sessionDirty ) {
			send( { t: "session", state: session } );
			sessionDirty = false;
		}
		if ( now - lastTimeAt >= COPILOT_TIME_GAP_MS ) {
			send( { t: "time", simTimeMs } );
			lastTimeAt = now;
		}
	}

	function inWorld(): boolean {
		return session?.phase === "world" && !!session.character;
	}

	return {
		/*
		================
		observeWorld

		Every batch the runtime polled: mirrored always (a late connection
		starts from a whole snapshot), queued for the AI once welcomed.
		================
		*/
		observeWorld( batch ) {
			if ( !enabled ) return;
			for ( const event of batch.events ) {
				mirror( event );
				if ( welcomed && FORWARDED_EVENTS.has( event.kind ) ) outbox.push( event );
			}
			if ( outbox.length > COPILOT_MAX_QUEUED ) {
				outbox = [];
				needSnapshot = true;
			}
		},
		observeSession( state ) {
			session = state;
			sessionDirty = true;
		},
		observeTime( value ) {
			simTimeMs = value;
		},
		/*
		================
		setEnabled

		Turned off while the AI is connected, the player keeps this
		character here without it: "park" tells the MCP not to sign the
		character back in on its own. A window that just closes says
		nothing, and the AI takes the character back.
		================
		*/
		setEnabled( value ) {
			enabled = value;
			if ( enabled ) return;
			if ( welcomed ) send( { t: "park" } );
			close();
		},
		/*
		================
		toggleControl

		The player's button: take control from the AI, or give it back.
		================
		*/
		toggleControl() {
			if ( !welcomed ) return;
			aiPlays = !aiPlays;
			commands = [];
			send( { t: "control", ai: aiPlays } );
		},
		/*
		================
		frame
		================
		*/
		frame( now ) {
			if ( !enabled || !inWorld() ) {
				if ( socket ) {
					// The last word: why this window left the world. Replaced by
					// a newer login, the MCP must wait rather than sign in again.
					if ( welcomed && enabled ) send( { t: "session", state: session } );
					close();
				}
				return [];
			}
			for ( const entry of inbox.splice( 0 ) ) apply( entry, now );
			if ( !socket && now >= nextAttemptAt ) open( now );
			if ( welcomed ) flush( now );
			const due = commands;
			commands = [];
			return due;
		},
		view() {
			if ( !enabled || !inWorld() ) return { mode: "off", line: "" };
			if ( !welcomed ) return { mode: "searching", line: "" };
			return { mode: aiPlays ? "ai" : "player", line };
		},
		dispose() {
			close();
			inbox.length = 0;
		}
	};
}
