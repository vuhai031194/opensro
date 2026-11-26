/*
===========================================================================

title-register.ts - the title Register popup's ids, view and refusal text

Port-only, not native (server SRO_ACCOUNT_REGISTRATION, register.go). The
shapes the popup's owner (runtime/ui/title/register.ts), its drawing
(register-window.ts) and ui.ts's routing share: the control and edit ids,
the view the title draws, and the line a refused registration shows.

===========================================================================
*/

export const REGISTER_OPEN = "register:open";
export const REGISTER_SUBMIT = "register:submit";
export const REGISTER_CANCEL = "register:cancel";
export const REGISTER_ID = "register:id";
export const REGISTER_PASSWORD = "register:password";
export const REGISTER_CONFIRM = "register:confirm";
// Every popup id starts with this.
export const REGISTER_PREFIX = "register:";

// A server message longer than this is replaced by the code's own text.
const MAX_MESSAGE_CHARS = 120;

// The Agent's stable refusal codes, for an answer without a usable message.
const CODE_TEXT = {
	ACCOUNT_EXISTS: "That ID is already taken.",
	ACCOUNT_ID_INVALID: "The ID must be 4 to 16 letters, digits or _.",
	PASSWORD_INVALID: "The password must be 8 to 72 characters.",
	RATE_LIMITED: "Too many registrations. Try again later.",
	REGISTRATION_DISABLED: "Registration is not available on this server."
} as const;

/*
================
TitleRegisterView

What the title draws: the popup's drafts and status line, and the login
window's line after a registration. Absent (not this) while the Agent has
not said registration is on.
================
*/
export interface TitleRegisterView {
	readonly open: boolean;
	readonly id: string;
	readonly password: string;
	readonly confirm: string;
	readonly pending: boolean;
	readonly message: string;
	readonly error: boolean;
	readonly notice: string;
}

/*
================
registerRefusalText

The line a refused registration shows: the Agent's own message when it
sent a short one, else the code's text, else a generic line.
================
*/
export function registerRefusalText( body: unknown ): string {
	const answer = body as { code?: unknown; message?: unknown; } | null;
	if ( typeof answer?.message === "string" && answer.message && answer.message.length <= MAX_MESSAGE_CHARS ) {
		return answer.message;
	}
	const code = typeof answer?.code === "string" ? answer.code : "";
	if ( Object.hasOwn( CODE_TEXT, code ) ) return CODE_TEXT[code as keyof typeof CODE_TEXT];
	return "The account could not be created.";
}
