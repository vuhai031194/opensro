/*
===========================================================================

key-play.ts - playing with a character's control key

Port-only, not native (SRO_CHARACTER_KEYS). Signed in with the key, the AI
plays the character the server knows it by, and people share it through the
server: viewers watch, and the owner joins with their own sign-in. This
owner does the AI's side of that sharing: it waits while the owner holds
the controls, and sends the line the others read in their Watch tab - what
the AI is doing, or its tip for the owner (sro_coach).

===========================================================================
*/
import type { AiEvent } from "./client";
import type { Ctx } from "./context";

const KEY_TICK_MS = 1000;
// The status line's longest text.
const LINE_LIMIT = 200;
// The journal entries worth showing in the status line.
const NEWS_KINDS: ReadonlySet<string> = new Set( [
	"kill",
	"loot",
	"level-up",
	"goal",
	"task",
	"route",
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
// The status line goes out when it changes, no more often than this, and
// again after this long so a viewer who just joined reads one.
const STATUS_GAP_MS = 3000;
const STATUS_REPEAT_MS = 15000;
// How many recent events the line looks back on.
const LINE_EVENTS = 30;
const TIP_GAP_MS = 120000;
const TIP_SHOWN_MS = 60000;
const TIP_MAX = 200;

/*
================
KeyPlay
================
*/
export class KeyPlay {
	private timer: ReturnType<typeof setInterval> | null = null;
	private sent = "";
	private sentAt = 0;
	private tip: { text: string; at: number; } | null = null;

	constructor( private readonly ctx: Ctx ) {}

	start() {
		this.timer = setInterval( () => this.tick(), KEY_TICK_MS );
		this.timer.unref?.();
	}

	stop() {
		if ( this.timer ) clearInterval( this.timer );
		this.timer = null;
	}

	/*
	================
	tick

	Follow the owner's hand on the controls, then tell the others what the
	AI is doing.
	================
	*/
	tick( now = Date.now() ) {
		const c = this.ctx.session.client, rt = this.ctx.session.runtime;
		if ( !c || !rt || c.session?.keySession !== "control" || c.session.phase !== "world" ) return;
		const paused = c.session.mirror?.paused === true;
		if ( paused !== c.heldByPlayer ) {
			if ( paused ) {
				rt.hold( "player" );
				c.heldByPlayer = true;
				c.note( "control", "The owner took the controls; the AI waits." );
			} else {
				c.heldByPlayer = false;
				c.note( "control", "The owner handed the controls back: the AI plays again." );
				rt.release( "player" );
			}
		}
		// While the owner plays, the hunt's last news is stale: the line says
		// only why the AI waits, or its tip.
		const news = rt.held() ? [] : c.eventsSince( c.lastEventSeq() - LINE_EVENTS );
		const tip = this.tip && now - this.tip.at < TIP_SHOWN_MS && c.heldByPlayer ? this.tip.text : "";
		const line = tip ? `AI tip: ${tip}` : statusLine( rt.huntSummary(), news );
		const since = now - this.sentAt;
		if ( since < STATUS_GAP_MS || line === this.sent && since < STATUS_REPEAT_MS ) return;
		this.sent = line;
		this.sentAt = now;
		c.sessionCommand( { kind: "mirror-status", text: line } );
	}

	/*
	================
	showTip

	A tip for the owner, shown while they hold the controls. At most one
	every TIP_GAP_MS; undefined when shown, else why not.
	================
	*/
	showTip( text: string, playerHasControls: boolean, now = Date.now() ): string | undefined {
		if ( !playerHasControls ) return "Tips are for when the player has taken the controls.";
		if ( this.tip && now - this.tip.at < TIP_GAP_MS ) {
			return `One tip every ${TIP_GAP_MS / 60000} minutes: wait ${
				Math.ceil( (TIP_GAP_MS - (now - this.tip.at)) / 1000 )
			} s.`;
		}
		this.tip = { text: text.replace( /\s+/g, " " ).trim().slice( 0, TIP_MAX ), at: now };
		return undefined;
	}
}

/*
================
statusLine

The line viewers and the owner read: what the AI is doing, and the latest
thing that happened.
================
*/
export function statusLine( summary: string, events: readonly AiEvent[] ): string {
	const last = [ ...events ].reverse().find( event => NEWS_KINDS.has( event.kind ) );
	const text = `${summary.charAt( 0 ).toUpperCase()}${summary.slice( 1 )}${last ? ` · ${last.text}` : ""}`;
	return text.length > LINE_LIMIT ? `${text.slice( 0, LINE_LIMIT - 1 )}…` : text;
}
