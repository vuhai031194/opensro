/*
===========================================================================

policy.ts - house rules for an AI player in a shared world

The AI plays among people, through the same commands a person has. These
rules keep it a good neighbour and keep a confused model from doing harm
a player would not do by accident:

	- the raw command tool takes only kinds that act on the character
	  itself (an allowlist); anything else needs the owner's leave;
	- chat is rate limited, length limited and never repeats itself;
	- characters the AI creates can carry a visible name prefix.

Nothing here changes the game server; server-side marking of AI players
is the shard owner's decision.

===========================================================================
*/

// The raw gameplay kinds an AI may send without the owner's leave: they
// act on the character itself and its own pet, and none of them trades,
// gives away, destroys or spends anything or reaches another player. Every
// other kind (exchange, market, letters, stalls, drops, guild and fortress
// orders, GM and debug paths, ...) is refused unless SRO_MCP_ALLOW_RAW names
// it, or is "all". Deny by default: a kind the client adds later stays shut.
export const RAW_ALLOWED = new Set( [
	"select",
	"release-target",
	"select-nearest-monster",
	"pickup-nearest",
	"quest-reward",
	"quickslot-set",
	"quickslot-bind",
	"inventory-move",
	"inventory-sort",
	"avatar-move",
	"action-command",
	"mount",
	"cos-select",
	"cos-follow",
	"cos-attack",
	"cos-behavior",
	"cos-cancel",
	"cos-ride",
	"effect-cancel",
	"return-cancel",
	"gathering-cancel",
	"beginner-mark",
	"helper-mark"
] );

export const CHAT_MIN_GAP_MS = 4000;
export const CHAT_MAX_LENGTH = 120;
export const CHAT_REPEAT_WINDOW_MS = 60000;
// Native character names are at most 12 characters.
export const CHARACTER_NAME_MAX = 12;

/*
================
rawCommandRefusal

Why a raw command kind is refused, or undefined when it may go.
================
*/
export function rawCommandRefusal( kind: string, allow: string | undefined ): string | undefined {
	const allowed = new Set( (allow ?? "").split( "," ).map( s => s.trim() ).filter( Boolean ) );
	if ( RAW_ALLOWED.has( kind ) || allowed.has( "all" ) || allowed.has( kind ) ) return undefined;
	return `"${kind}" is not on the AI's raw command list (it could trade, give away, destroy or spend something, or reach another player). Use a dedicated tool; the owner can allow it with SRO_MCP_ALLOW_RAW.`;
}

/*
================
ChatGuard

One per character: spacing, length and no verbatim repeats.
================
*/
export class ChatGuard {
	private lastAt = -Infinity;
	private readonly recent = new Map<string, number>();

	check( text: string, now: number ): string | undefined {
		if ( text.length > CHAT_MAX_LENGTH ) return `Chat lines are limited to ${CHAT_MAX_LENGTH} characters.`;
		const wait = this.lastAt + CHAT_MIN_GAP_MS - now;
		if ( wait > 0 ) return `Chatting too fast: wait ${Math.ceil( wait / 1000 )} s.`;
		const key = text.trim().toLowerCase();
		const said = this.recent.get( key );
		if ( said !== undefined && now - said < CHAT_REPEAT_WINDOW_MS ) {
			return "That was just said; do not repeat chat lines.";
		}
		return undefined;
	}

	record( text: string, now: number ) {
		this.lastAt = now;
		this.recent.set( text.trim().toLowerCase(), now );
		for ( const [key, at] of this.recent ) {
			if ( now - at > CHAT_REPEAT_WINDOW_MS ) this.recent.delete( key );
		}
	}
}

/*
================
characterName

The name a new AI character is created with: the owner's prefix, cut so
the whole stays within the native limit.
================
*/
export function characterName( wanted: string, prefix: string | undefined ): string {
	const head = prefix ?? "";
	if ( !head || wanted.startsWith( head ) ) return wanted.slice( 0, CHARACTER_NAME_MAX );
	return (head + wanted).slice( 0, CHARACTER_NAME_MAX );
}
