/*
===========================================================================

mirror.ts - this world session's part in a shared character

Port-only, not native (SRO_CHARACTER_KEYS; server transport/mirror.go).
The server names the part: a playing session a co-operator helps
("shared"), a co-operator, or a viewer. A sharing client is shown answers
to requests it never sent; it skips one it cannot apply and asks for the
state again, no more often than REFRESH_SPACING_MS; a viewer, who acts on
nothing it sees, no more often than VIEWER_REFRESH_SPACING_MS: each answer
makes the playing client enter again, and the viewer load. The playing
client is asked to enter again when a new follower needs a starting
snapshot.

===========================================================================
*/
import type { MirrorCommand, MirrorRole, MirrorState } from "@/engine/contracts/session";
import type { GameplayCommand } from "@/engine/contracts/gameplay";
import type { WireFrame } from "@/engine/contracts/network";
import {
	MIRROR_END_OPCODE,
	MIRROR_MOVE_MARK_OPCODE,
	MIRROR_NOBODY_PLAYING_CODE,
	MIRROR_PAUSE_OPCODE,
	MIRROR_REFRESH_OPCODE,
	MIRROR_ROLE_OPCODE,
	MIRROR_STATUS_OPCODE,
	MIRROR_SYNC_OPCODE,
	MIRROR_VIEWERS_FULL_CODE
} from "@/engine/contracts/opcodes";

// What a viewer's client may still do: the commands that change its own
// screen and send the server nothing. With every command dropped, a click on
// the pick-up pet kept showing the attack pet (owner, 2026-12-03). "navigation"
// is the client telling the server of its own loading.
const VIEWER_COMMANDS: ReadonlySet<GameplayCommand["kind"]> = new Set<GameplayCommand["kind"]>( [
	"navigation",
	"cos-select",
	"minimap-floors",
	"local-notice",
	"arena-dismiss",
	"compensation-dismiss"
] );
const ROLES: readonly MirrorRole[] = [ "alone", "shared", "cooperator", "viewer" ];
const REFRESH_SPACING_MS = 5000;
// The server's own (transport/mirror.go viewerRefreshSpacing).
const VIEWER_REFRESH_SPACING_MS = 120000;
const MAX_STATUS_LENGTH = 200;
const MAX_STATUS_BYTES = 512;

/** What a control frame asks of the world owner; a number is the playing session's newest move id. */
export type MirrorAction = "changed" | "sync" | "end" | { readonly moveMark: number; };

/*
================
createMirror
================
*/
export function createMirror( send: ( frame: WireFrame ) => void ) {
	let role: MirrorRole = "alone", paused = false, status = "";
	let waiting: MirrorState["waiting"], refreshedAt = -Infinity;
	/*
	================
	reset
	================
	*/
	function reset() {
		role = "alone";
		paused = false;
		status = "";
		waiting = undefined;
		refreshedAt = -Infinity;
	}
	return {
		reset,
		/*
		================
		receive

		Null for a frame that is not the mirror's.
		================
		*/
		receive( frame: WireFrame ): MirrorAction | null {
			const p = frame.payload;
			switch ( frame.opcode ) {
				case MIRROR_ROLE_OPCODE:
					role = ROLES[p[0] ?? 0] ?? "alone";
					waiting = undefined;
					return "changed";
				case MIRROR_PAUSE_OPCODE:
					paused = p[0] === 1;
					return "changed";
				case MIRROR_STATUS_OPCODE:
					status = new TextDecoder().decode( p.subarray( 0, MAX_STATUS_BYTES ) )
						.slice( 0, MAX_STATUS_LENGTH );
					return "changed";
				case MIRROR_SYNC_OPCODE:
					return "sync";
				case MIRROR_MOVE_MARK_OPCODE:
					return p.length === 4 ?
						{ moveMark: new DataView( p.buffer, p.byteOffset, 4 ).getUint32( 0, true ) } :
						"changed";
				case MIRROR_END_OPCODE:
					return "end";
				default:
					return null;
			}
		},
		// A co-operator or a viewer: another session plays the character.
		following: () => role === "cooperator" || role === "viewer",
		// Answers to others' requests reach this client.
		tolerant: () => role !== "alone",
		// A view code: this client only watches.
		watching: () => role === "viewer",
		// Whether a command of this client is run at all.
		admits: ( kind: GameplayCommand["kind"] ) => role !== "viewer" || VIEWER_COMMANDS.has( kind ),
		/*
		================
		missed

		This client saw an answer it could not apply.
		================
		*/
		missed( now: number ) {
			if ( now - refreshedAt < (role === "viewer" ? VIEWER_REFRESH_SPACING_MS : REFRESH_SPACING_MS) ) return;
			refreshedAt = now;
			send( { opcode: MIRROR_REFRESH_OPCODE, payload: new Uint8Array() } );
		},
		/*
		================
		refused

		True when a refused entry only means "not yet".
		================
		*/
		refused( code: number ): boolean {
			if ( code === MIRROR_NOBODY_PLAYING_CODE ) waiting = "nobody-playing";
			else if ( code === MIRROR_VIEWERS_FULL_CODE ) waiting = "viewers-full";
			else return false;
			return true;
		},
		/*
		================
		command
		================
		*/
		command( command: MirrorCommand ) {
			// The server decides whose pause and status count.
			if ( command.kind === "mirror-pause" ) {
				if ( role !== "cooperator" && role !== "shared" ) return;
				send( { opcode: MIRROR_PAUSE_OPCODE, payload: Uint8Array.of( command.paused ? 1 : 0 ) } );
				return;
			}
			if ( role === "viewer" ) return;
			const text = new TextEncoder().encode( command.text.slice( 0, MAX_STATUS_LENGTH ) );
			if ( text.length <= MAX_STATUS_BYTES ) send( { opcode: MIRROR_STATUS_OPCODE, payload: text } );
		},
		/*
		================
		state
		================
		*/
		state(): MirrorState | undefined {
			if ( role === "alone" && !waiting && !status ) return undefined;
			return { role, paused, status, ...(waiting ? { waiting } : {}) };
		}
	};
}
