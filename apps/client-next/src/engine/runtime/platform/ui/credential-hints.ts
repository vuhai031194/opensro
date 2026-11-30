/*
===========================================================================

credential-hints.ts - which mirrored text edits a password manager may use

The bridge mirrors every text edit as a real input, so password managers
see them all. Only the title screen's login edits (and the port-only
Register popup's) may be saved or filled; every other edit is marked for
the managers to leave alone.

===========================================================================
*/

// The title screen's login edits, the only controls a password manager may
// save or fill. Value is the autocomplete token that identifies the field.
const LOGIN_AUTOCOMPLETE: Readonly<Record<string, string>> = {
	account: "username",
	password: "current-password",
	// Port-only (SRO_ACCOUNT_REGISTRATION): the Register popup's edits
	// (ui/title/register.ts), so a manager offers to save the new account.
	"register:id": "username",
	"register:password": "new-password",
	"register:confirm": "new-password"
};

/*
================
keepsBrowserMenu

LOCAL VSRO PATCH, port-only, not native: the login edits keep the browser's
context menu, so a long password can be pasted with the mouse. Every other
control still refuses it.
================
*/
export function keepsBrowserMenu( target: EventTarget | null ): boolean {
	if ( !(target instanceof HTMLInputElement) ) return false;
	return Object.hasOwn( LOGIN_AUTOCOMPLETE, target.dataset.uiId ?? "" );
}

/*
================
configureCredentialHints

Password managers ignore autocomplete="off", so every other edit (stat-point
inputs and the like) carries the vendor opt-outs for 1Password, LastPass,
Bitwarden and Dashlane; otherwise clicking one offers to save a login.
================
*/
export function configureCredentialHints( element: HTMLInputElement, id: string ): void {
	const token = LOGIN_AUTOCOMPLETE[id];
	if ( token ) {
		element.autocomplete = token as AutoFill;
		return;
	}
	element.autocomplete = "off";
	element.setAttribute( "data-1p-ignore", "true" );
	element.setAttribute( "data-lpignore", "true" );
	element.setAttribute( "data-bwignore", "true" );
	element.setAttribute( "data-form-type", "other" );
}
