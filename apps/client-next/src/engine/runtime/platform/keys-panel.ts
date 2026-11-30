/*
===========================================================================

keys-panel.ts - character keys over the game

Port-only, not native (SRO_CHARACTER_KEYS). Shown only where the server
offers keys: on the title, a button that opens the view-code sign-in; on
the character list, the owner's keys for a character (issue, show again,
revoke, the two switches, a key with Copy, and how many watch); in the world, a badge
while the character is shared but not followed yet (nobody plays, the places
are full, still loading). Once followed, the chat's Watch/AI tab carries the
status line and the button (keys-chat-hud.ts).

The view arrives only when the session changes, so each present rebuilds
the panel's contents; typed text and the chosen character are kept. Keys
typed into the panel stay in it: the game's window-wide key handler would
otherwise read them as hotkeys.

===========================================================================
*/
import type { CharacterKeysAction, CharacterKeysView } from "@/engine/contracts/runtime";
import { followingCharacter } from "@/engine/foundation/session/character-keys";

export interface KeysPanel {
	present( view: CharacterKeysView ): void;
	takeAction(): CharacterKeysAction | null;
}

const OPEN_LABEL = { title: "Watch with a code", characters: "Character keys" } as const;
const PANEL_TITLE = { title: "Watch a character", characters: "Character keys" } as const;
const WAITING_TEXT = {
	"nobody-playing": "Nobody is playing this character. Waiting for them.",
	"viewers-full": "The viewer places are full. Waiting for one."
} as const;
const REFUSAL_TEXT: Readonly<Record<string, string>> = {
	DISABLED: "Character keys are off on this server.",
	UNKNOWN_CHARACTER: "That character is not on this account.",
	NOT_ISSUED: "There is no such key any more.",
	NOT_STORED: "This key was made before keys could be shown again. Replace it to get one you can show.",
	NO_SESSION: "Sign in again to manage keys."
};

/*
================
element
================
*/
function element<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className: string,
	text = ""
): HTMLElementTagNameMap[K] {
	const node = document.createElement( tag );
	if ( className ) node.className = className;
	if ( text ) node.textContent = text;
	return node;
}

/*
================
createKeysPanel

The listeners live as long as the platform (signal).
================
*/
export function createKeysPanel( signal: AbortSignal ): KeysPanel {
	const root = element( "div", "sro-keys" );
	const opener = element( "button", "sro-keys__open" );
	const panel = element( "section", "sro-keys__panel" );
	const badge = element( "div", "sro-keys__badge" );
	opener.type = "button";
	panel.setAttribute( "role", "dialog" );
	root.hidden = true;
	root.append( opener, panel, badge );
	document.body.append( root );
	let view: CharacterKeysView | null = null, pending: CharacterKeysAction | null = null;
	let open = false, typedKey = "", server = "", character = "", operation = 0;
	for ( const type of [ "keydown", "keyup", "keypress" ] as const ) {
		root.addEventListener( type, event => event.stopPropagation(), { signal } );
	}
	signal.addEventListener( "abort", () => root.remove(), { once: true } );
	opener.addEventListener( "click", () => {
		open = !open;
		if ( open && view?.screen === "characters" ) askStatus();
		render();
	}, { signal } );

	/*
	================
	askStatus
	================
	*/
	function askStatus() {
		if ( character ) {
			pending = { kind: "manage", operationId: ++operation, characterName: character, action: "status" };
		}
	}

	/*
	================
	button

	A button whose press is one action.
	================
	*/
	function button( label: string, act: () => void ) {
		const node = element( "button", "sro-keys__button", label );
		node.type = "button";
		// The element is replaced on the next render, which drops its listener.
		node.onclick = act;
		return node;
	}

	/*
	================
	signIn
	================
	*/
	function signIn( shown: CharacterKeysView ) {
		const form = element( "form", "sro-keys__form" );
		const field = element( "input", "sro-keys__field" );
		field.type = "text";
		field.autocomplete = "off";
		field.spellcheck = false;
		field.maxLength = 64;
		field.placeholder = "View code (SROV-...)";
		field.setAttribute( "aria-label", "View code" );
		field.value = typedKey;
		field.oninput = () => {
			typedKey = field.value;
		};
		form.append( field );
		if ( !shown.servers.some( row => row.id === server ) ) server = shown.servers[0]?.id ?? "";
		if ( shown.servers.length > 1 ) {
			const select = element( "select", "sro-keys__field" );
			select.setAttribute( "aria-label", "Server" );
			for ( const row of shown.servers ) select.append( new Option( row.name, row.id ) );
			select.value = server;
			select.onchange = () => {
				server = select.value;
			};
			form.append( select );
		}
		const watch = element( "button", "sro-keys__button", "Watch" );
		watch.type = "submit";
		form.append( watch );
		form.onsubmit = event => {
			event.preventDefault();
			// A control key is the program's: pasted here it would take the
			// character away from it.
			if ( /^\s*sroc/i.test( typedKey ) ) {
				note.textContent = "That is a control key. It is for the AI; ask for a view code.";
				return;
			}
			if ( typedKey.trim() ) pending = { kind: "key-login", key: typedKey, serverId: server };
		};
		const note = element( "p", "sro-keys__note sro-keys__note--error", shown.error );
		panel.append( form, note );
	}

	/*
	================
	keyRow
	================
	*/
	function keyRow( label: string, role: "control" | "view", issued: boolean, watching?: number ) {
		const row = element( "div", "sro-keys__row" );
		const name = element( "span", "sro-keys__label", label );
		const counted = issued && watching !== undefined ? `, ${watching} watching` : "";
		const state = element( "span", "sro-keys__state", issued ? `issued${counted}` : "none" );
		const act = ( action: "issue" | "revoke" | "reveal" ) => () => {
			pending = { kind: "manage", operationId: ++operation, characterName: character, action, role };
		};
		row.append( name, state );
		if ( issued ) row.append( button( "Show", act( "reveal" ) ) );
		row.append( button( issued ? "Replace" : "Create", act( "issue" ) ) );
		if ( issued ) row.append( button( "Revoke", act( "revoke" ) ) );
		return row;
	}

	/*
	================
	toggle
	================
	*/
	function toggle( label: string, on: boolean, name: "spendSilk" | "showPrivateChat" ) {
		const wrapper = element( "label", "sro-keys__toggle" );
		const box = element( "input", "" );
		box.type = "checkbox";
		box.checked = on;
		box.onchange = () => {
			pending = {
				kind: "manage",
				operationId: ++operation,
				characterName: character,
				action: "options",
				[name]: box.checked
			};
		};
		wrapper.append( box, document.createTextNode( label ) );
		return wrapper;
	}

	/*
	================
	manage
	================
	*/
	function manage( shown: CharacterKeysView ) {
		const select = element( "select", "sro-keys__field" );
		select.setAttribute( "aria-label", "Character" );
		for ( const name of shown.characters ) select.append( new Option( name, name ) );
		select.value = character;
		select.onchange = () => {
			character = select.value;
			askStatus();
		};
		panel.append( select );
		const result = shown.result;
		if ( !result || result.ok && result.characterName?.toLowerCase() !== character.toLowerCase() ) {
			panel.append( element( "p", "sro-keys__note", "Reading the keys..." ) );
			return;
		}
		if ( !result.ok ) {
			const why = REFUSAL_TEXT[result.code ?? ""] ?? "The server refused the request.";
			panel.append(
				element( "p", "sro-keys__note sro-keys__note--error", why ),
				button( "Back to the keys", askStatus )
			);
			return;
		}
		panel.append(
			keyRow( "Control key (AI plays)", "control", result.controlKey === true ),
			keyRow( "View code (watch only)", "view", result.viewKey === true, result.viewers ),
			toggle( "The AI may spend silk", result.spendSilk === true, "spendSilk" ),
			toggle( "Viewers see private chat", result.showPrivateChat === true, "showPrivateChat" ),
			// The count is read when asked: nothing pushes it.
			button( "Refresh", askStatus )
		);
		if ( !result.key ) return;
		const issued = element( "div", "sro-keys__issued" );
		const code = element( "code", "sro-keys__code", result.key );
		const copy = button( "Copy", () => {
			void navigator.clipboard?.writeText( result.key! ).then(
				() => {
					copy.textContent = "Copied";
				},
				() => getSelection()?.selectAllChildren( code )
			);
		} );
		issued.append(
			code,
			copy,
			element(
				"p",
				"sro-keys__note",
				/^SROC/.test( result.key ) ?
					"Keep it secret: it plays this character. Show brings it up again." :
					"Anyone with this code can watch this character. Show brings it up again."
			)
		);
		panel.append( issued );
	}

	/*
	================
	world
	================
	*/
	function world( shown: CharacterKeysView ) {
		const mirror = shown.mirror;
		if ( !mirror ) return;
		// Once following, the chat's Watch/AI tab carries the status line and
		// the button (keys-chat-hud.ts, owner 2026-11-30); the badge is left for
		// the wait before it.
		if ( followingCharacter( shown ) ) return;
		const helper = mirror.role === "cooperator" || mirror.role === "shared";
		let title = "";
		if ( mirror.waiting ) title = WAITING_TEXT[mirror.waiting];
		else if ( shown.watching ) title = shown.connecting ? "Waiting for the character..." : "Watching";
		else if ( helper ) title = mirror.paused ? "You have the controls" : "The AI is playing";
		const text = element( "div", "sro-keys__text" );
		text.append( element( "strong", "", title ), element( "span", "", mirror.status ) );
		badge.append( text );
		if ( helper && !mirror.waiting ) {
			badge.append( button( mirror.paused ? "Let the AI play" : "Take the controls", () => {
				pending = { kind: "pause", paused: !mirror.paused };
			} ) );
		}
		if ( shown.watching ) {
			badge.append( button( "Stop watching", () => {
				pending = { kind: "stop" };
			} ) );
		}
		badge.hidden = !title;
	}

	/*
	================
	render
	================
	*/
	function render() {
		panel.replaceChildren();
		badge.replaceChildren();
		badge.hidden = true;
		const shown = view;
		root.hidden = !shown || shown.screen === "hidden";
		if ( !shown || shown.screen === "hidden" ) return;
		if ( shown.screen === "world" ) {
			opener.hidden = true;
			panel.hidden = true;
			world( shown );
			return;
		}
		opener.hidden = false;
		opener.textContent = open ? "Close" : OPEN_LABEL[shown.screen];
		opener.setAttribute( "aria-expanded", String( open ) );
		panel.hidden = !open;
		if ( !open ) return;
		panel.setAttribute( "aria-label", PANEL_TITLE[shown.screen] );
		panel.append( element( "h2", "sro-keys__title", PANEL_TITLE[shown.screen] ) );
		if ( shown.screen === "title" ) signIn( shown );
		else manage( shown );
	}

	return {
		/*
		================
		present
		================
		*/
		present( next ) {
			const screenChanged = view?.screen !== next.screen;
			view = next;
			// A refused code reopens the panel with the reason.
			if ( screenChanged ) open = next.screen === "title" && !!next.error;
			if ( next.screen === "characters" && !next.characters.includes( character ) ) {
				character = next.characters[0] ?? "";
				if ( open ) askStatus();
			}
			render();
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
