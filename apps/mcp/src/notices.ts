/*
===========================================================================

notices.ts - which of the game's notices are new

The client keeps only its last 100 notices, so their count stops rising;
each carries a rising sequence number. A reader marks the newest one
before a command and reads those after the mark. Counting the list lost
every EXP gain and refusal after the hundredth notice (play, 2026-11-28).

===========================================================================
*/
import type { SystemNotice } from "@/engine/foundation/gameplay/system-notices";
import type { HeadlessClient } from "./client";

export type NumberedNotice = SystemNotice & { readonly sequence: number; };

/*
================
newestSequence

The sequence of the newest notice in a list, 0 for an empty one.
================
*/
export function newestSequence( notices: readonly unknown[] | undefined ): number {
	return (notices?.at( -1 ) as NumberedNotice | undefined)?.sequence ?? 0;
}

export function noticeMark( c: HeadlessClient ): number {
	return newestSequence( c.gameplay?.notices );
}

export function noticesSince( c: HeadlessClient, mark: number ): NumberedNotice[] {
	return ((c.gameplay?.notices ?? []) as readonly NumberedNotice[]).filter( n => n.sequence > mark );
}
