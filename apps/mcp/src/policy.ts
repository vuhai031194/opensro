/*
===========================================================================

policy.ts - house rules for an AI player in a shared world

The AI plays among people, through the same commands a person has. These
rules keep it a good neighbour and keep a confused model from doing harm
a player would not do by accident:

	- the raw command tool refuses kinds that destroy, spend real money,
	  leave a guild or touch GM/debug paths, unless the owner allows them;
	- chat is rate limited, length limited and never repeats itself;
	- characters the AI creates can carry a visible name prefix.

Nothing here changes the game server; server-side marking of AI players
is the shard owner's decision.

===========================================================================
*/

// Raw gameplay kinds refused unless SRO_MCP_ALLOW_RAW names them (or "all").
const RAW_BLOCKED = new Set( [
	"gm-command",
	"gm-catalog-ack",
	"gold-drop",
	"item-drop",
	"mall-buy",
	"mall-open",
	"mall-silk-inquire",
	"premium-command",
	"premium-command-cancel",
	"guild-leave",
	"guild-master-leave",
	"guild-kick",
	"fortress-tax-collect",
	"fortress-tax-rate",
	"fortress-dismantle",
	"debug-body-visual",
	"debug-local-visible",
	"debug-weather",
	"letter-delete"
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
	if ( allowed.has( "all" ) || allowed.has( kind ) ) return undefined;
	if ( RAW_BLOCKED.has( kind ) || kind.startsWith( "debug-" ) ) {
		return `"${kind}" is blocked for AI players (it destroys items, spends money, leaves a guild or is a GM/debug path). The owner can allow it with SRO_MCP_ALLOW_RAW.`;
	}
	return undefined;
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
