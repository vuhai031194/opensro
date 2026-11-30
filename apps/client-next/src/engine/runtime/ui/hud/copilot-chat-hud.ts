/*
===========================================================================

copilot-chat-hud.ts - the AI co-pilot's tab in the chat window

Port-only, not native (Experimental row "AI co-pilot"). While this window
is paired with a local AI (CopilotView mode "ai" or "player"), the chat
offers an AI tab (chat-layout.ts ChatCopilotTab): the AI's action log
and the button that hands the controls between the AI and the player.
Until then the badge over the game (copilot-badge.ts) asks for the
pairing code; once paired it hides and this tab carries the rest.

This owner keeps the log and the button's one-shot action, which the
runtime takes at the badge's call site (takeAction), so both drive the
co-pilot the same way.

The log is built from the view's line by action-log.ts: one entry per
action, at most COPILOT_LOG_MAX.

===========================================================================
*/
import type { ChatLine } from "@/engine/contracts/gameplay";
import type { CopilotAction, CopilotView } from "@/engine/contracts/runtime";
import { logActionLine } from "@/engine/foundation/ui/action-log";
import type { ChatCopilotTab } from "@/engine/foundation/ui/chat-layout";

// The log's rules live in action-log.ts, shared with keys-chat-hud.ts.
export { COPILOT_CHAT_CHANNEL, COPILOT_LOG_MAX, copilotLineKey } from "@/engine/foundation/ui/action-log";

// The tab head's words and colours for each paired mode: the badge's
// green and amber dot colours.
const COPILOT_TITLE = { ai: "AI is playing", player: "You are playing; the AI waits" } as const;
const COPILOT_TITLE_COLOR = { ai: 0x6fd391, player: 0xf0b552 } as const;
const COPILOT_BUTTON = { ai: "Take control", player: "Let AI play" } as const;

/*
================
CopilotChatHud
================
*/
export interface CopilotChatHud {
	// This frame's view, and this client's clock (epoch ms); true when the
	// tab changed and the chat must be drawn again.
	observe( view: CopilotView | undefined, at: number ): boolean;
	// The AI tab, or undefined while this window is not paired.
	tab(): ChatCopilotTab | undefined;
	press(): void;
	takeAction(): CopilotAction | null;
}

/*
================
createCopilotChatHud
================
*/
export function createCopilotChatHud(): CopilotChatHud {
	let mode: "ai" | "player" | null = null;
	let log: readonly ChatLine[] = [];
	let shown: ChatCopilotTab | undefined;
	let pending: CopilotAction | null = null;

	/*
	================
	record

	One line of the AI's into the log; true when the log changed.
	================
	*/
	function record( line: string, at: number ): boolean {
		const next = logActionLine( log, line, at );
		if ( !next ) return false;
		log = next;
		return true;
	}

	return {
		/*
		================
		observe

		Unpaired, searching or off, the tab is gone; the log stays for the
		next pairing, so a dropped connection does not lose it.
		================
		*/
		observe( view, at ) {
			const next = view?.mode === "ai" || view?.mode === "player" ? view.mode : null;
			let changed = next !== mode;
			mode = next;
			if ( mode && record( view?.line ?? "", at ) ) changed = true;
			if ( !changed ) return false;
			shown = mode ?
				{
					lines: log,
					title: COPILOT_TITLE[mode],
					titleColor: COPILOT_TITLE_COLOR[mode],
					button: COPILOT_BUTTON[mode]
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

		The tab's button: hand the controls over, as the badge's did.
		================
		*/
		press() {
			if ( mode ) pending = { kind: "toggle" };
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
