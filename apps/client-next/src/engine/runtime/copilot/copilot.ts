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
turning the row off instead parks the AI (setEnabled). While the AI
plays here, its pet pickup list (copilotPetPickup) narrows this window's
pet filter (experimental): the player's own Experimental slice comes
back when they take the controls or the AI leaves, and their saved
settings are never written.

Only a paired MCP is trusted. The player pastes the MCP's pairing code
here once per character (pair; kept in this browser's storage). On each
connection the MCP proves it holds the code first, then this window
proves it in turn (copilot-pairing.ts); no game state leaves and no
command is taken before that, so a process that merely squats a port
learns nothing and drives nothing. From then on every message both ways
is sealed with a sequence number and an HMAC under a key of its
direction; a message that fails its seal ends the connection.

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
import { PICKUP_KIND_EQUIPMENT, PICKUP_KIND_GOLD } from "@/engine/foundation/gameplay/ground-item";
import type { ExperimentalGameplay } from "@/engine/foundation/ui/experimental-options";
import { copilotCommand, copilotPetPickup } from "./copilot-commands";
import {
	channelKeys,
	openSealed,
	pairingCode,
	pairingProof,
	sameProof,
	sealText,
	toHex,
	type ChannelKeys
} from "./copilot-pairing";

// 2: the pairing proof (hello carries a nonce; welcome and auth carry proofs).
export const COPILOT_PROTOCOL = 2;
// The pairing codes this browser holds, by character name in lower case.
export const COPILOT_PAIRING_KEY = "sro:v1150:copilot-pairing:1";
const NONCE_BYTES = 16;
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
	"level-up",
	// The Berserk gauge the HUD's orbs draw: the AI fires it when full.
	"orb-gauge"
] );

// Catalogues left out of what is sent: the GM catalogue the AI never reads,
// and the skill catalogue (about 16 MB of reference rows on a VSRO base),
// which the MCP already holds from its own session of the same data.
const UNSENT_FIELDS: ReadonlySet<string> = new Set( [ "gmCatalog", "skillCatalog" ] );

export interface Copilot {
	observeWorld( batch: WorldBatch ): void;
	observeSession( state: SessionState ): void;
	observeTime( simulationTimeMs: number ): void;
	setEnabled( enabled: boolean ): void;
	toggleControl(): void;
	// The player pasted a pairing code for the character in the world, or
	// asked to forget it (the MCP made a new one).
	pair( text: string ): void;
	unpair(): void;
	// The AI's gameplay commands to issue this frame (none while the player plays).
	frame( now: number ): readonly GameplayCommand[];
	// The player's Experimental gameplay slice: the slice for the
	// simulation now (with the AI's pet pickup list while it plays here).
	experimental( slice: ExperimentalGameplay ): ExperimentalGameplay;
	// The slice again when the AI's list came or went since the last one
	// handed out; null when nothing changed or no slice is known yet.
	experimentalChange(): ExperimentalGameplay | null;
	view(): CopilotView;
	dispose(): void;
}

type Inbound = { readonly socket: number; readonly message: Record<string, unknown> | "open" | "close"; };

export type CopilotStorage = Pick<Storage, "getItem" | "setItem">;

/*
================
randomNonce

A fresh nonce for one connection, from the platform's CSPRNG.
================
*/
function randomNonce(): string {
	return toHex( crypto.getRandomValues( new Uint8Array( NONCE_BYTES ) ) );
}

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

openSocket is the browser's WebSocket and storage its localStorage by
default; a test passes fakes, and its own nonces.
================
*/
export function createCopilot(
	openSocket: ( url: string ) => WebSocket = url => new WebSocket( url ),
	storage: CopilotStorage | null = globalThis.localStorage ?? null,
	nonce: () => string = randomNonce
): Copilot {
	let enabled = false, aiPlays = true;
	// This connection's nonce; refused: an MCP answered without proving the code.
	let pageNonce = "", refused = false, pairError = "";
	// The proven connection's sealed messages: keys and the last sequence each way.
	let keys: ChannelKeys | null = null, sentSeq = 0, receivedSeq = 0;
	let commands: GameplayCommand[] = [];
	let socket: WebSocket | null = null, socketId = 0, welcomed = false;
	let port = COPILOT_FIRST_PORT, roundStartPort = COPILOT_FIRST_PORT, nextAttemptAt = 0;
	let lastSendAt = 0, lastTimeAt = 0, line = "";
	let session: SessionState | null = null, sessionDirty = false, simTimeMs = 0;
	let gameplay: GameplayState | null = null;
	let outbox: WorldEvent[] = [], needSnapshot = false, berserk = 0;
	// The AI's pet pickup list (type keys) for this connection, the
	// player's own Experimental slice, and the list last applied to it.
	let aiPickup: readonly number[] | null = null;
	let playerSlice: ExperimentalGameplay | null = null, appliedPickup: readonly number[] | null = null;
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
			case "orb-gauge":
				berserk = event.value;
				return;
			default:
				return;
		}
	}

	function send( message: Record<string, unknown> ) {
		const text = copilotJson( message );
		socket?.send( keys ? sealText( keys.page, ++sentSeq, text ) : text );
	}

	/*
	================
	pairings

	The stored codes; a damaged record reads as none.
	================
	*/
	function pairings(): Record<string, string> {
		try {
			const value: unknown = JSON.parse( storage?.getItem( COPILOT_PAIRING_KEY ) ?? "{}" );
			return value && typeof value === "object" && !Array.isArray( value ) ? value as Record<string, string> : {};
		} catch {
			return {};
		}
	}

	function characterKey(): string {
		return (session?.character ?? "").toLowerCase();
	}

	function codeFor(): string | null {
		const code = pairings()[characterKey()];
		return typeof code === "string" ? pairingCode( code ) : null;
	}

	function storeCode( code: string | null ) {
		const all = pairings();
		if ( code ) all[characterKey()] = code;
		else delete all[characterKey()];
		storage?.setItem( COPILOT_PAIRING_KEY, JSON.stringify( all ) );
	}

	/*
	================
	restartSearch

	From the first port again, at once: the code just changed.
	================
	*/
	function restartSearch() {
		close();
		refused = false;
		port = roundStartPort = COPILOT_FIRST_PORT;
		nextAttemptAt = 0;
	}

	/*
	================
	welcome

	The MCP's answer to hello must prove the code before anything is
	sent; then this window proves it too, and the snapshot follows.
	================
	*/
	function welcome( message: Record<string, unknown>, now: number ) {
		const code = codeFor(), character = session?.character ?? "";
		const mcpNonce = typeof message.nonce === "string" ? message.nonce : "";
		if (
			!code || !mcpNonce ||
			!sameProof( message.proof, pairingProof( code, "mcp", pageNonce, mcpNonce, character ) )
		) {
			refused = true;
			close();
			nextPort( now );
			return;
		}
		welcomed = true;
		refused = false;
		roundStartPort = port;
		send( { t: "auth", proof: pairingProof( code, "page", pageNonce, mcpNonce, character ) } );
		keys = channelKeys( code, pageNonce, mcpNonce, character );
		sentSeq = receivedSeq = 0;
		snapshot();
	}

	function snapshot() {
		send( {
			t: "snapshot",
			session,
			gameplay,
			entities: [ ...entities.values() ],
			hp: [ ...hp ],
			dead: [ ...dead ],
			berserk,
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
		keys = null;
		outbox = [];
		aiPickup = null;
	}

	/*
	================
	pickupNow / effectiveSlice

	The AI's list while it plays here (null while the player holds the
	controls or no AI is connected), and the player's slice with it: gold
	and gear by kind, the list's types besides.
	================
	*/
	function pickupNow(): readonly number[] | null {
		return enabled && welcomed && aiPlays && inWorld() ? aiPickup : null;
	}

	function effectiveSlice( slice: ExperimentalGameplay ): ExperimentalGameplay {
		appliedPickup = pickupNow();
		return appliedPickup ?
			{ ...slice, petPickupKinds: PICKUP_KIND_GOLD | PICKUP_KIND_EQUIPMENT, petPickupTypes: appliedPickup } :
			slice;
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
			pageNonce = nonce();
			send( { t: "hello", v: COPILOT_PROTOCOL, character: session?.character ?? "", nonce: pageNonce } );
			return;
		}
		if ( message === "close" ) {
			const wasWelcomed = welcomed;
			close();
			if ( wasWelcomed ) nextAttemptAt = now + COPILOT_RETRY_MS;
			else nextPort( now );
			return;
		}
		const opened = keys ? unseal( message ) : message;
		if ( !opened ) {
			// Changed, inserted or replayed on the way: trust nothing more.
			refused = true;
			close();
			nextAttemptAt = now + COPILOT_RETRY_MS;
			return;
		}
		switch ( opened.t ) {
			case "welcome":
				if ( !welcomed ) welcome( opened, now );
				return;
			case "bye":
				close();
				nextPort( now );
				return;
			case "status":
				if ( welcomed && typeof opened.line === "string" ) line = opened.line.slice( 0, COPILOT_MAX_LINE );
				return;
			case "pet-pickup": {
				// Only the pet filter's types, rebuilt and bounded
				// (copilot-commands.ts); kept for this connection only.
				const types = welcomed ? copilotPetPickup( opened.types ) : null;
				if ( types && types.join() !== aiPickup?.join() ) aiPickup = types;
				return;
			}
			case "command": {
				// Rebuilt field by field (copilot-commands.ts): only what the
				// kind allows reaches the simulation.
				const raw = opened.command;
				if ( !aiPlays || !welcomed || !raw || typeof raw !== "object" || Array.isArray( raw ) ) return;
				const command = copilotCommand( raw as Record<string, unknown>, gameplay );
				if ( command ) commands.push( command );
				return;
			}
			default:
				return;
		}
	}

	/*
	================
	unseal

	The MCP's next sealed message, or null when its sequence or HMAC is
	wrong or what it carries is not a message.
	================
	*/
	function unseal( outer: Record<string, unknown> ): Record<string, unknown> | null {
		const text = keys ? openSealed( keys.mcp, receivedSeq + 1, outer ) : null;
		if ( text === null ) return null;
		try {
			const inner: unknown = JSON.parse( text );
			if ( !inner || typeof inner !== "object" || Array.isArray( inner ) ) return null;
			receivedSeq++;
			return inner as Record<string, unknown>;
		} catch {
			return null;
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

	// A window watching with a view code plays no character an AI could take.
	function inWorld(): boolean {
		return session?.phase === "world" && !!session.character && session.keySession !== "view";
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
		pair

		A pasted code for the character in the world; anything that is not
		one is refused with a line saying so.
		================
		*/
		pair( text ) {
			if ( !inWorld() ) return;
			const code = pairingCode( text );
			if ( !code ) {
				pairError = "That is not a pairing code: it has 32 letters and digits (0-9, a-f).";
				return;
			}
			pairError = "";
			storeCode( code );
			restartSearch();
		},
		unpair() {
			if ( !inWorld() ) return;
			storeCode( null );
			restartSearch();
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
			// Unpaired, nothing is sent anywhere: the badge asks for the code.
			if ( !socket && now >= nextAttemptAt && codeFor() ) open( now );
			if ( welcomed ) flush( now );
			const due = commands;
			commands = [];
			return due;
		},
		experimental( slice ) {
			playerSlice = slice;
			return effectiveSlice( slice );
		},
		experimentalChange() {
			if ( !playerSlice || pickupNow() === appliedPickup ) return null;
			return effectiveSlice( playerSlice );
		},
		view() {
			if ( !enabled || !inWorld() ) return { mode: "off", line: "" };
			if ( !codeFor() ) return { mode: "unpaired", line: pairError };
			if ( !welcomed ) {
				return {
					mode: "searching",
					line: refused ?
						"An AI answered but did not prove this window's pairing code. If your AI has a new code, choose New code." :
						""
				};
			}
			return { mode: aiPlays ? "ai" : "player", line };
		},
		dispose() {
			close();
			inbox.length = 0;
		}
	};
}
