/*
===========================================================================

keys-chat-hud.ts - a shared character's tab in the chat window

Port-only, not native (SRO_CHARACTER_KEYS). While this window follows a
character another session plays - watching with a view code, or helping
beside a control key - the chat offers that character's tab where the AI
co-pilot's tab sits (chat-layout.ts ChatCopilotTab): the playing client's
status lines, under a head that says what this window is and carries its
one button (stop watching, or take or return the controls). The owner
asked for it there instead of the banner over the game (2026-11-30).

Before following starts (nobody plays, the places are full, the world is
still loading) the keys panel's badge says so (keys-panel.ts): the chat is
not up yet. The co-pilot's own tab, when this window has one, comes first
(the ui's call site).

The log is the co-pilot tab's (action-log.ts): one entry per action, at
most COPILOT_LOG_MAX.

===========================================================================
*/
import type { ChatLine } from "@/engine/contracts/gameplay";
import type { CharacterKeysAction, CharacterKeysView } from "@/engine/contracts/runtime";
import { followingCharacter } from "@/engine/foundation/session/character-keys";
import { logActionLine } from "@/engine/foundation/ui/action-log";
import type { ChatCopilotTab } from "@/engine/foundation/ui/chat-layout";

// The co-pilot badge's green and amber, as the AI tab's head uses them.
const WATCH_COLOR = 0x6fd391;
const HELPER_COLOR = { playing: 0x6fd391, paused: 0xf0b552 } as const;

/*
================
KeysChatHud
================
*/
export interface KeysChatHud {
	// The keys view this frame and this client's clock (epoch ms); true
	// when the tab changed and the chat must be drawn again.
	observe( view: CharacterKeysView, at: number ): boolean;
	// The tab, or undefined while this window follows no character.
	tab(): ChatCopilotTab | undefined;
	press(): void;
	takeAction(): CharacterKeysAction | null;
}

/*
================
keysChatTab

The tab for a view, without its log: undefined while not following.
================
*/
export function keysChatTab(
	view: CharacterKeysView
): Omit<ChatCopilotTab, "lines"> & { readonly action: CharacterKeysAction; } | undefined {
	const mirror = view.mirror;
	if ( !mirror || !followingCharacter( view ) ) return undefined;
	if ( view.watching ) {
		return {
			caption: "Watch",
			title: "Watching",
			titleColor: WATCH_COLOR,
			button: "Stop watching",
			action: { kind: "stop" }
		};
	}
	return {
		caption: "AI",
		title: mirror.paused ? "You have the controls" : "The AI is playing",
		titleColor: mirror.paused ? HELPER_COLOR.paused : HELPER_COLOR.playing,
		button: mirror.paused ? "Let the AI play" : "Take the controls",
		action: { kind: "pause", paused: !mirror.paused }
	};
}

/*
================
createKeysChatHud
================
*/
export function createKeysChatHud(): KeysChatHud {
	let log: readonly ChatLine[] = [];
	let shown: ChatCopilotTab | undefined;
	let press: CharacterKeysAction | null = null;
	let pending: CharacterKeysAction | null = null;

	return {
		/*
		================
		observe

		Not following, the tab is gone; the log stays, so the status lines
		survive a moment of re-entry.
		================
		*/
		observe( view, at ) {
			const next = keysChatTab( view );
			const logged = next ? logActionLine( log, view.mirror?.status ?? "", at ) : null;
			if ( logged ) log = logged;
			press = next?.action ?? null;
			const changed = !!logged || !next !== !shown || !!next && !!shown &&
					(next.title !== shown.title || next.button !== shown.button || next.caption !== shown.caption);
			if ( !changed ) return false;
			shown = next ?
				{
					lines: log,
					caption: next.caption,
					title: next.title,
					titleColor: next.titleColor,
					button: next.button
				} :
				undefined;
			return true;
		},
		/*
		================
		tab
		================
		*/
		tab() {
			return shown;
		},
		/*
		================
		press

		The tab's button, as the banner's was.
		================
		*/
		press() {
			if ( shown ) pending = press;
		},
		/*
		================
		takeAction
		================
		*/
		takeAction() {
			const action = pending;
			pending = null;
			return action;
		}
	};
}
