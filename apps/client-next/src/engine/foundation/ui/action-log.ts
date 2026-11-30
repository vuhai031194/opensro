/*
===========================================================================

action-log.ts - an AI's status lines kept as a short chat log

Port-only, not native. A followed character's Watch/AI tab
(keys-chat-hud.ts) shows the status line the playing client keeps
rewriting as a log: one entry per action. A line that differs from the
last only in its numbers (the running clock and tallies of "Hunting (1.2
min, 3 kills, ...)") is the same action and refreshes the last entry; any
other line is a new entry, stamped with this client's clock as a live
chat line is. At most ACTION_LOG_MAX entries are kept.

===========================================================================
*/
import type { ChatLine } from "@/engine/contracts/gameplay";

export const ACTION_LOG_MAX = 100;
// The log's lines are filed under a channel outside the wire's one-byte
// chat types, so no native rule (colour, tab, sender) ever takes them
// for a player's line.
export const ACTION_LOG_CHANNEL = 0x100;

/*
================
actionLineKey

What makes two of the AI's lines the same action: everything but their
numbers.
================
*/
export function actionLineKey( line: string ): string {
	return line.replace( /\d+(?:[.,]\d+)*/g, "#" );
}

/*
================
logActionLine

One status line into an action log: the log with it, or null when it
changes nothing.
================
*/
export function logActionLine( log: readonly ChatLine[], line: string, at: number ): readonly ChatLine[] | null {
	if ( !line ) return null;
	const last = log.at( -1 );
	if ( last && actionLineKey( last.text ) === actionLineKey( line ) ) {
		return last.text === line ? null : [ ...log.slice( 0, -1 ), { ...last, text: line } ];
	}
	const entry: ChatLine = { channel: ACTION_LOG_CHANNEL, name: "", text: line, outgoing: false, sentAt: at };
	return [ ...log.slice( Math.max( 0, log.length - ACTION_LOG_MAX + 1 ) ), entry ];
}
