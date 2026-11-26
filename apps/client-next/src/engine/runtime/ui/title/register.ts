/*
===========================================================================

register.ts - the title Register popup: its state and its two requests

Port-only, not native (server SRO_ACCOUNT_REGISTRATION, register.go). The
retail login window has no registration. This owner asks the Agent once
per API base whether registration is on (GET /title/register); only then
does the login row draw a Register button, so an Agent without the switch
shows the native title. It holds the popup's three drafts and posts one
registration at a time (POST /title/register): a late answer never lands
on a closed or newer popup. ui.ts routes the popup's controls, edits and
keys here; register-window.ts draws it. The account a registration
created is handed back once (takeCreated) for the login window to fill.
The ids, the view and the refusal text are foundation/ui/title-register.ts.

===========================================================================
*/
import { RELEASE_PROTOCOL, RELEASE_PROTOCOL_HEADER } from "@/engine/foundation/release/protocol";
import {
	REGISTER_CANCEL,
	REGISTER_CONFIRM,
	REGISTER_ID,
	REGISTER_OPEN,
	REGISTER_PASSWORD,
	REGISTER_PREFIX,
	REGISTER_SUBMIT,
	registerRefusalText,
	type TitleRegisterView
} from "@/engine/foundation/ui/title-register";

const ROUTE = "/title/register";
// A probe that failed (the Agent was down) asks again after this.
const PROBE_RETRY_MS = 15_000;
// How long the login window shows the created-account line.
const NOTICE_MS = 8_000;
// A draft is bounded well above any id or password the Agent accepts.
const MAX_DRAFT_CHARS = 72;

/*
================
RegisterTransport

The wire, injectable: a test answers it from a table.
================
*/
export interface RegisterTransport {
	probe( apiBase: string, signal: AbortSignal ): Promise<unknown>;
	post(
		apiBase: string,
		body: { id: string; password: string; },
		signal: AbortSignal
	): Promise<{ status: number; body: unknown; }>;
}

/*
================
fetchTransport

The Agent's route, declared with the release protocol it requires
(releaseprotocol.Require) and never carrying the login cookie.
================
*/
const fetchTransport: RegisterTransport = {
	probe( apiBase, signal ) {
		return fetch( apiBase + ROUTE, {
			headers: { [RELEASE_PROTOCOL_HEADER]: String( RELEASE_PROTOCOL ) },
			credentials: "omit",
			cache: "no-store",
			redirect: "error",
			signal
		} ).then( response => {
			if ( !response.ok ) throw Error( `Registration probe answered ${response.status}` );
			return response.json() as Promise<unknown>;
		} );
	},
	post( apiBase, body, signal ) {
		return fetch( apiBase + ROUTE, {
			method: "POST",
			headers: {
				[RELEASE_PROTOCOL_HEADER]: String( RELEASE_PROTOCOL ),
				"Content-Type": "application/json"
			},
			body: JSON.stringify( body ),
			credentials: "omit",
			cache: "no-store",
			redirect: "error",
			signal
		} ).then( response =>
			response.json().catch( () => null ).then( ( parsed: unknown ) => ({
				status: response.status,
				body: parsed
			}) )
		);
	}
};

/*
================
createTitleRegister
================
*/
export function createTitleRegister( transport: RegisterTransport = fetchTransport ) {
	// Availability: which API base was asked, whether it said on, and the
	// probe in flight or the time a failed one may be repeated.
	let probedBase: string | null = null;
	let enabled = false;
	let settled = false;
	let probe: AbortController | null = null;
	let probeAtMs = 0;
	// The popup.
	let open = false;
	let id = "", password = "", confirm = "";
	let sending: AbortController | null = null;
	let message = "", error = false;
	// The login window's line after a registration, and the account it
	// created until ui.ts takes it.
	let notice = "", noticeUntilMs = 0;
	let created: { id: string; password: string; } | null = null;
	let lastNowMs = 0;
	let changed = false;

	/*
	================
	cancelProbe
	================
	*/
	function cancelProbe() {
		const previous = probe;
		probe = null;
		previous?.abort();
	}

	/*
	================
	cancelSend

	Detach before abort: the aborted answer must not land.
	================
	*/
	function cancelSend() {
		const previous = sending;
		sending = null;
		previous?.abort();
	}

	/*
	================
	close

	Closes the popup and forgets its drafts; false when it was not open.
	================
	*/
	function close(): boolean {
		if ( !open ) return false;
		open = false;
		cancelSend();
		id =
			password =
			confirm =
			message =
				"";
		error = false;
		changed = true;
		return true;
	}

	/*
	================
	frame

	Called every frame. screen says where the player is: "away" (the
	world or loading) closes the popup and asks nothing; "title" asks
	whether registration is on; "login" also lets the popup stay open.
	Returns whether anything the title draws changed.
	================
	*/
	function frame( apiBase: string, nowMs: number, screen: "away" | "title" | "login" ): boolean {
		lastNowMs = nowMs;
		if ( screen !== "login" ) close();
		if ( notice && nowMs >= noticeUntilMs ) {
			notice = "";
			changed = true;
		}
		if ( probedBase !== apiBase ) {
			cancelProbe();
			probedBase = apiBase;
			enabled = settled = false;
			probeAtMs = 0;
			close();
			changed = true;
		}
		if ( screen !== "away" && !settled && !probe && nowMs >= probeAtMs ) {
			const controller = new AbortController();
			probe = controller;
			transport.probe( apiBase, controller.signal ).then( body => {
				if ( probe !== controller ) return;
				enabled = (body as { enabled?: unknown; } | null)?.enabled === true;
				settled = true;
				changed = true;
			} ).catch( () => {
				if ( probe !== controller ) return;
				probeAtMs = lastNowMs + PROBE_RETRY_MS;
			} ).finally( () => {
				if ( probe === controller ) probe = null;
			} );
		}
		const was = changed;
		changed = false;
		return was;
	}

	/*
	================
	requestRegistration

	Checks what only the popup knows (every field filled, the passwords
	agree) and posts; the Agent checks the rest and names the refusal.
	================
	*/
	function requestRegistration( apiBase: string ) {
		if ( !open || sending ) return;
		error = true;
		if ( !id ) message = "Enter an ID.";
		else if ( !password ) message = "Enter a password.";
		else if ( password !== confirm ) message = "The passwords do not match.";
		else {
			error = false;
			message = "Creating account…";
			const controller = new AbortController(), request = { id, password };
			sending = controller;
			transport.post( apiBase, request, controller.signal ).then( answer => {
				if ( sending !== controller ) return;
				sending = null;
				const body = answer.body as { ok?: unknown; id?: unknown; } | null;
				if ( answer.status === 200 && body?.ok === true ) {
					const stored = typeof body.id === "string" && body.id ? body.id : request.id;
					created = { id: stored, password: request.password };
					notice = `Account ${stored} created. Press Connect to log in.`;
					noticeUntilMs = lastNowMs + NOTICE_MS;
					close();
				} else {
					message = registerRefusalText( answer.body );
					error = true;
				}
				changed = true;
			}, () => {
				if ( sending !== controller ) return;
				sending = null;
				message = "The server could not be reached.";
				error = true;
				changed = true;
			} );
		}
		changed = true;
	}

	return {
		frame,
		close,
		/*
		================
		owns

		Whether a control or edit id belongs to the popup.
		================
		*/
		owns( control: string ): boolean {
			return control.startsWith( REGISTER_PREFIX );
		},
		/*
		================
		isOpen
		================
		*/
		isOpen(): boolean {
			return open;
		},
		/*
		================
		activate

		A popup control was used. True when it opened the popup (the caller
		focuses the first edit and plays the open sound).
		================
		*/
		activate( control: string, apiBase: string ): boolean {
			if ( control === REGISTER_OPEN ) {
				if ( !enabled || open ) return false;
				open = true;
				notice = message = "";
				error = false;
				changed = true;
				return true;
			}
			if ( control === REGISTER_CANCEL ) close();
			else if ( control === REGISTER_SUBMIT ) requestRegistration( apiBase );
			return false;
		},
		/*
		================
		type

		An edit's new value. Typing clears a refusal line.
		================
		*/
		type( control: string, value: string ) {
			const bounded = value.slice( 0, MAX_DRAFT_CHARS );
			if ( control === REGISTER_ID ) id = bounded;
			else if ( control === REGISTER_PASSWORD ) password = bounded;
			else if ( control === REGISTER_CONFIRM ) confirm = bounded;
			else return;
			if ( error ) message = "";
			error = false;
			changed = true;
		},
		/*
		================
		takeCreated

		The account the last registration created, once.
		================
		*/
		takeCreated(): { id: string; password: string; } | null {
			const value = created;
			created = null;
			return value;
		},
		/*
		================
		view

		The title's view, or undefined while registration is not on.
		================
		*/
		view(): TitleRegisterView | undefined {
			if ( !enabled ) return undefined;
			return { open, id, password, confirm, pending: sending !== null, message, error, notice };
		},
		/*
		================
		dispose
		================
		*/
		dispose() {
			cancelProbe();
			cancelSend();
		}
	};
}
