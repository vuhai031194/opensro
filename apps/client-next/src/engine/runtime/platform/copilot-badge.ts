/*
===========================================================================

copilot-badge.ts - the AI co-pilot badge over the game

Port-only, not native (Experimental row "AI co-pilot"). The page shell
carries the badge hidden (index.html #ai-copilot); this owner shows it
until this window is paired with the local AI: the field the player
pastes its pairing code into, then the search for the AI, with the New
code button. Once paired the badge hides, since at the top centre it
covered the target's HP bar: the chat's AI tab (copilot-chat-hud.ts)
carries the AI's lines and the button that hands control between the AI
and the player. Each press is a one-shot action the runtime takes
(takeAction), like the platform's other triggers.

Keys typed into the code field stay in it: the game's window-wide key
handler would otherwise read them as hotkeys and swallow the letters.

Called every frame: it writes the DOM only on a change, since assigning
even an unchanged value invalidates style.

===========================================================================
*/
import type { CopilotAction, CopilotView } from "@/engine/contracts/runtime";

// The badge's words for each mode; the AI's own line follows the title.
// A mode without a title hides the badge: off, and both paired modes,
// which the chat's AI tab shows instead.
const COPILOT_TITLE = {
	off: "",
	unpaired: "Pair this window with your AI",
	searching: "AI co-pilot: looking for your AI on this computer",
	ai: "",
	player: ""
} as const;
const COPILOT_BUTTON = {
	off: "",
	unpaired: "",
	searching: "New code",
	ai: "",
	player: ""
} as const;
// Shown under the title while unpaired, unless a refusal says more.
const PAIRING_HINT = "Ask your AI for its co-pilot pairing code (sro_copilot) and paste it here. Once per browser.";

export interface CopilotBadge {
	present( view: CopilotView ): void;
	takeAction(): CopilotAction | null;
}

/*
================
createCopilotBadge

The listeners live as long as the platform (signal).
================
*/
export function createCopilotBadge( signal: AbortSignal ): CopilotBadge {
	const badge = document.getElementById( "ai-copilot" );
	const title = badge?.querySelector( "[data-copilot=title]" );
	const line = badge?.querySelector( "[data-copilot=line]" );
	const button = badge?.querySelector<HTMLButtonElement>( "[data-copilot=toggle]" );
	const form = badge?.querySelector<HTMLFormElement>( "[data-copilot=pair]" );
	const field = badge?.querySelector<HTMLInputElement>( "[data-copilot=code]" );
	let pending: CopilotAction | null = null;
	let shownMode: CopilotView["mode"] = "off", shownLine = "";
	// The one button is New code, shown only while searching.
	button?.addEventListener( "click", () => {
		if ( shownMode === "searching" ) pending = { kind: "unpair" };
	}, { signal } );
	form?.addEventListener( "submit", event => {
		event.preventDefault();
		pending = { kind: "pair", code: field?.value ?? "" };
		if ( field ) field.value = "";
	}, { signal } );
	for ( const type of [ "keydown", "keyup" ] as const ) {
		field?.addEventListener( type, event => event.stopPropagation(), { signal } );
	}
	return {
		/*
		================
		present
		================
		*/
		present( view ) {
			if ( !badge ) return;
			if ( view.mode !== shownMode ) {
				badge.hidden = !COPILOT_TITLE[view.mode];
				badge.dataset.mode = view.mode;
				if ( title ) title.textContent = COPILOT_TITLE[view.mode];
				if ( button ) {
					button.hidden = !COPILOT_BUTTON[view.mode];
					button.textContent = COPILOT_BUTTON[view.mode];
				}
				if ( form ) form.hidden = view.mode !== "unpaired";
				shownMode = view.mode;
				shownLine = "\0";
			}
			const words = view.mode === "unpaired" && !view.line ? PAIRING_HINT : view.line;
			if ( words !== shownLine ) {
				if ( line ) line.textContent = words;
				shownLine = words;
			}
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
