/*
===========================================================================

copilot-badge.ts - the AI co-pilot badge over the game

Port-only, not native (Experimental row "AI co-pilot"). The page shell
carries the badge hidden (index.html #ai-copilot); this owner shows what
the local AI is doing and the one button that hands control between the
AI and the player. The button press is a one-shot the runtime consumes
(takeToggle), like the platform's other triggers.

Called every frame: it writes the DOM only on a change, since assigning
even an unchanged value invalidates style.

===========================================================================
*/
import type { CopilotView } from "@/engine/contracts/runtime";

// The badge's words for each mode; the AI's own line follows the title.
const COPILOT_TITLE = {
	off: "",
	searching: "AI co-pilot: looking for your AI on this computer",
	ai: "AI is playing",
	player: "You are playing; the AI waits"
} as const;
const COPILOT_BUTTON = {
	off: "",
	searching: "",
	ai: "Take control",
	player: "Let AI play"
} as const;

export interface CopilotBadge {
	present( view: CopilotView ): void;
	takeToggle(): boolean;
}

/*
================
createCopilotBadge

The listener lives as long as the platform (signal).
================
*/
export function createCopilotBadge( signal: AbortSignal ): CopilotBadge {
	const badge = document.getElementById( "ai-copilot" );
	const title = badge?.querySelector( "[data-copilot=title]" );
	const line = badge?.querySelector( "[data-copilot=line]" );
	const button = badge?.querySelector<HTMLButtonElement>( "[data-copilot=toggle]" );
	let pressed = false;
	let shownMode: CopilotView["mode"] = "off", shownLine = "";
	button?.addEventListener( "click", () => {
		pressed = true;
	}, { signal } );
	return {
		/*
		================
		present
		================
		*/
		present( view ) {
			if ( !badge ) return;
			if ( view.mode !== shownMode ) {
				badge.hidden = view.mode === "off";
				badge.dataset.mode = view.mode;
				if ( title ) title.textContent = COPILOT_TITLE[view.mode];
				if ( button ) {
					button.hidden = !COPILOT_BUTTON[view.mode];
					button.textContent = COPILOT_BUTTON[view.mode];
				}
				shownMode = view.mode;
			}
			if ( view.line !== shownLine ) {
				if ( line ) line.textContent = view.line;
				shownLine = view.line;
			}
		},
		/*
		================
		takeToggle
		================
		*/
		takeToggle() {
			const was = pressed;
			pressed = false;
			return was;
		}
	};
}
