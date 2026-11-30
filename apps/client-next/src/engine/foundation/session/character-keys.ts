/*
===========================================================================

character-keys.ts - reading the Agent's answers about character keys

Port-only, not native (SRO_CHARACTER_KEYS; server agent key_entry.go and
agent/api character_keys.go). A key sign-in answers the character, the
key's role and the shard's route, and with a ticket kind the ticket
itself. A refusal carries a code; the messages here are what the player
reads. Answers are untrusted input: anything malformed is refused.

===========================================================================
*/
import type { CharacterKeysAction, CharacterKeysView } from "@/engine/contracts/runtime";
import type {
	CharacterKeyRole,
	CharacterKeysResult,
	ServerRecord,
	SessionCommand,
	SessionState
} from "@/engine/contracts/session";

const MAX_KEY_LENGTH = 64;
// Far above the server's viewer places: only a nonsense count is dropped.
const MAX_VIEWER_COUNT = 1000;
const MAX_TOKEN_LENGTH = 512;
const MAX_NAME_LENGTH = 64;
const MAX_URL_LENGTH = 2048;

/** A key sign-in's credential, held in memory for as long as the session. */
export interface KeyCredential {
	readonly key: string;
	readonly serverId: string;
}

export interface KeyAdmission {
	readonly characterName: string;
	readonly role: CharacterKeyRole;
	readonly divisionId: string;
	readonly transportUrl: string;
	readonly edgeRoute: boolean;
	readonly nativeServerName?: string;
	readonly nativeServerId?: number;
	readonly token?: string;
}

const REFUSALS = {
	DISABLED: "Character keys are off on this server.",
	UNKNOWN_KEY: "That key or view code is not valid. The owner may have replaced it.",
	RATE_LIMITED: "Too many attempts. Wait a moment and try again.",
	ACCOUNT_BLOCKED: "The character's account is blocked.",
	SHARD_OFFLINE: "The server is offline.",
	MAINTENANCE: "The server is under maintenance."
} as const;

// What the "Watch with a code" form says instead of sending a look-alike.
const CONTROL_KEY_NOTE = "That is a control key. It is for the AI; ask for a view code.";
const PAIRING_CODE_NOTE =
	"That is an old AI pairing code, not a view code. A view code starts with SROV-. The character's owner creates one under Character keys on the character screen.";
// The retired AI pairing code (removed at the owner's request, 2026-11-30):
// 32 hex digits, shown in dash-separated groups of four. Players took it for
// a view code. A view code starts with SROV-, so none has this shape.
const PAIRING_CODE_HEX_DIGITS = 32;

/*
================
ViewCodeEntry

What the "Watch with a code" form does with what was typed: the sign-in to
send, or none; and the note the form shows, empty to leave it as it is.
================
*/
export interface ViewCodeEntry {
	readonly action: Extract<CharacterKeysAction, { kind: "key-login"; }> | null;
	readonly note: string;
}

/*
================
oldPairingCode

The typed text is the retired AI pairing code: 32 hex digits once the
dashes and spaces it was shown or pasted with are gone.
================
*/
function oldPairingCode( typed: string ): boolean {
	const digits = typed.replace( /[\s-]/g, "" );
	return digits.length === PAIRING_CODE_HEX_DIGITS && /^[0-9a-f]+$/i.test( digits );
}

/*
================
viewCodeEntry

The form's submit. Two look-alikes never reach the server: a control key
(SROC-...) is the AI's, and pasted here it would take the character away
from it; the old AI pairing code is no key at all, and the player is told
where a view code comes from instead of reading "not valid".
================
*/
export function viewCodeEntry( typed: string, serverId: string ): ViewCodeEntry {
	if ( /^\s*sroc/i.test( typed ) ) return { action: null, note: CONTROL_KEY_NOTE };
	if ( oldPairingCode( typed ) ) return { action: null, note: PAIRING_CODE_NOTE };
	if ( !typed.trim() ) return { action: null, note: "" };
	return { action: { kind: "key-login", key: typed, serverId }, note: "" };
}

/*
================
keyInput

The typed key, trimmed; throws when it cannot be a key.
================
*/
export function keyInput( key: string ): string {
	const trimmed = key.trim();
	if ( !trimmed || trimmed.length > MAX_KEY_LENGTH ) throw new Error( "UNKNOWN_KEY" );
	return trimmed;
}

/*
================
keyRefusalMessage
================
*/
export function keyRefusalMessage( code: string ): string {
	return Object.hasOwn( REFUSALS, code ) ?
		REFUSALS[code as keyof typeof REFUSALS] :
		"The server refused the key.";
}

/*
================
readKeyAdmission

Throws the refusal's code as the error message, as the ticket mint does, so
the retry rule can tell an answered refusal from a lost answer.
================
*/
export function readKeyAdmission( httpOk: boolean, body: unknown ): KeyAdmission {
	const value = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
	if ( value.ok !== true ) {
		throw new Error( typeof value.code === "string" && value.code ? value.code : "Admission rejected" );
	}
	const text = ( field: unknown, limit: number ): field is string =>
		typeof field === "string" && field.length > 0 && field.length <= limit;
	if (
		!httpOk || !text( value.characterName, MAX_NAME_LENGTH ) || !text( value.divisionId, MAX_NAME_LENGTH ) ||
		!text( value.transportUrl, MAX_URL_LENGTH ) || value.role !== "control" && value.role !== "view" ||
		value.token !== undefined && !text( value.token, MAX_TOKEN_LENGTH ) ||
		value.nativeServerName !== undefined && typeof value.nativeServerName !== "string" ||
		value.nativeServerId !== undefined && !Number.isInteger( value.nativeServerId )
	) throw new Error( "Admission rejected" );
	return {
		characterName: value.characterName,
		role: value.role,
		divisionId: value.divisionId,
		transportUrl: value.transportUrl,
		edgeRoute: value.transportRoute === true,
		nativeServerName: value.nativeServerName as string | undefined,
		nativeServerId: value.nativeServerId as number | undefined,
		token: value.token as string | undefined
	};
}

/*
================
keyServers

The servers where keys work, kept from the last list a state carried: the
character list's states carry none.
================
*/
export function keyServers(
	previous: readonly ServerRecord[],
	servers: readonly ServerRecord[] | undefined
): readonly ServerRecord[] {
	if ( !servers ) return previous;
	return servers.filter( server => server.characterKeys === true );
}

/*
================
characterKeysView

What the keys panel shows for a session state: the key sign-in on the
title, the owner's keys on the character list, the sharing in the world.
Hidden wherever keys do not work.
================
*/
export function characterKeysView(
	state: SessionState | null,
	servers: readonly ServerRecord[]
): CharacterKeysView {
	const hidden: CharacterKeysView = { screen: "hidden", servers: [], characters: [], error: "", watching: false };
	if ( !state ) return hidden;
	const inWorld = [ "world", "entering-world", "reconnecting" ].includes( state.phase );
	if ( inWorld ) {
		const watching = state.keySession === "view";
		const mirror = state.mirror ?? (watching ? { role: "viewer" as const, paused: false, status: "" } : undefined);
		return mirror ?
			{ ...hidden, screen: "world", mirror, watching, connecting: state.phase !== "world" } :
			hidden;
	}
	if ( state.phase === "signed-out" || state.phase === "failed" ) {
		if ( !servers.length ) return hidden;
		return {
			...hidden,
			screen: "title",
			servers: servers.map( server => ({ id: server.id, name: server.name }) ),
			error: state.keyError ?? ""
		};
	}
	// The roster says so itself: a restored login lists no servers.
	if ( state.phase !== "character-select" || !state.keysOffered || !state.characters?.length ) return hidden;
	return {
		...hidden,
		screen: "characters",
		characters: state.characters.filter( row => !row.deletePending ).map( row => row.name ),
		result: state.characterKeys
	};
}

/*
================
followingCharacter

This window follows a character another session plays, in the world:
watching with a view code, or helping beside a control key. The chat's
Watch/AI tab is up then (keys-chat-hud.ts) and the keys badge is not.
================
*/
export function followingCharacter( view: CharacterKeysView ): boolean {
	const mirror = view.mirror;
	if ( view.screen !== "world" || !mirror || mirror.waiting || view.connecting ) return false;
	return view.watching || mirror.role === "cooperator" || mirror.role === "shared";
}

/*
================
keysCommand

The panel's action as a session command, against the Agent at apiBase.
================
*/
export function keysCommand( action: CharacterKeysAction, apiBase: string ): SessionCommand {
	if ( action.kind === "key-login" ) {
		return { kind: "key-login", apiBase, key: action.key, serverId: action.serverId };
	}
	if ( action.kind === "pause" ) return { kind: "mirror-pause", paused: action.paused };
	if ( action.kind === "stop" ) return { kind: "logout" };
	const { kind: _kind, ...request } = action;
	return { kind: "character-keys", ...request };
}

/*
================
viewerCount
================
*/
function viewerCount( value: unknown ): boolean {
	return Number.isInteger( value ) && (value as number) >= 0 && (value as number) <= MAX_VIEWER_COUNT;
}

/*
================
readCharacterKeys
================
*/
export function readCharacterKeys( operationId: number, httpOk: boolean, body: unknown ): CharacterKeysResult {
	const value = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
	if ( !httpOk || value.ok !== true ) {
		return { operationId, ok: false, code: typeof value.code === "string" ? value.code : "REQUEST_FAILED" };
	}
	const flag = ( field: unknown ) => field === true;
	return {
		operationId,
		ok: true,
		characterName: typeof value.characterName === "string" ?
			value.characterName.slice( 0, MAX_NAME_LENGTH ) :
			undefined,
		controlKey: flag( value.controlKey ),
		viewKey: flag( value.viewKey ),
		spendSilk: flag( value.spendSilk ),
		showPrivateChat: flag( value.showPrivateChat ),
		...(typeof value.key === "string" && value.key.length <= MAX_KEY_LENGTH ? { key: value.key } : {}),
		...(viewerCount( value.viewers ) ? { viewers: value.viewers as number } : {})
	};
}
