/*
===========================================================================

login.ts - the watch page's /login form: the player gives the AI an account

An installed kit registers the MCP without a password. The first
sro_connect sends the player here (http://127.0.0.1:<watch port>/login),
the player types the game account on their own computer, and account.ts
saves it. The model only ever sees the link.

Who may post: the watch server already admits only a loopback Host
(DNS rebinding). On top of that the form demands its own Origin (a page
on another site cannot post into it) and a token minted per process and
embedded in the page it served. The page may not be framed.

===========================================================================
*/
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type AccountProblem,
	accountFromEnvironment,
	accountName,
	MAX_ACCOUNT_FIELD,
	saveAccount,
	validateAccount
} from "./account";
import type { Ctx } from "./context";

const MAX_BODY = 4096;
const FORM_TOKEN = randomBytes( 16 ).toString( "hex" );
const LOGIN_REFERRER_POLICY = "same-origin";

type Lang = "vi" | "en";

const WORDS = {
	vi: {
		title: "Đăng nhập Silkroad cho AI",
		lead: "AI dùng tài khoản này để vào game. Mật khẩu chỉ lưu trên máy này; AI không bao giờ nhìn thấy nó.",
		account: "Tài khoản",
		password: "Mật khẩu",
		character: "Nhân vật",
		characterHint: "Không bắt buộc. Để trống thì AI chơi nhân vật đầu tiên của tài khoản.",
		save: "Lưu tài khoản",
		current: "Đang dùng tài khoản",
		none: "Chưa có tài khoản nào.",
		register: "Chưa có tài khoản? Mở game và bấm Register ở màn hình đăng nhập:",
		saved: "Đã lưu tài khoản",
		back: "Quay lại Claude và nói: “vào game”.",
		switchNote: "AI đang chơi bằng tài khoản cũ. Nói với AI “thoát game rồi vào lại” để đổi sang tài khoản này.",
		fromEnv:
			"Tài khoản đang được đặt trong cấu hình MCP (SRO_ACCOUNT, SRO_PASSWORD). Cấu hình đó luôn được ưu tiên, nên trang này không thay được nó.",
		missing: "Hãy nhập cả tài khoản và mật khẩu.",
		"too-long": `Mỗi ô tối đa ${MAX_ACCOUNT_FIELD} ký tự.`,
		control: "Các ô không được chứa ký tự điều khiển.",
		refused: "Trang này đã cũ hoặc không đến từ máy này. Hãy tải lại trang rồi thử lại.",
		again: "Nhập lại"
	},
	en: {
		title: "Sign the AI in to Silkroad",
		lead: "The AI enters the game with this account. The password stays on this computer; the AI never sees it.",
		account: "Account",
		password: "Password",
		character: "Character",
		characterHint: "Optional. Leave it empty and the AI plays the account's first character.",
		save: "Save account",
		current: "Signed in as",
		none: "No account yet.",
		register: "No account? Open the game and press Register on its login screen:",
		saved: "Saved the account",
		back: "Go back to Claude and say: “enter the game”.",
		switchNote: "The AI is playing on the old account. Tell it to log out and enter again to switch.",
		fromEnv:
			"The account is set in the MCP registration (SRO_ACCOUNT, SRO_PASSWORD). That always wins, so this page cannot replace it.",
		missing: "Enter both the account and the password.",
		"too-long": `Each field holds at most ${MAX_ACCOUNT_FIELD} characters.`,
		control: "The fields cannot hold control characters.",
		refused: "This page is out of date or did not come from this computer. Reload it and try again.",
		again: "Try again"
	}
} as const;

type Words = typeof WORDS[Lang];

/*
================
handleLogin

GET draws the form; POST saves the account. Anything else is refused.
================
*/
export function handleLogin( ctx: Ctx, req: IncomingMessage, res: ServerResponse, port: number ) {
	const lang: Lang = ctx.env.SRO_LANG === "vi" ? "vi" : "en";
	const words = WORDS[lang];
	res.setHeader( "cache-control", "no-store" );
	res.setHeader( "x-frame-options", "DENY" );
	res.setHeader(
		"content-security-policy",
		"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"
	);
	// Never "no-referrer": under it the browser sends "Origin: null" on the
	// form's own POST (Fetch, "append a request Origin header"), and
	// originAllowed refuses every real sign-in. "same-origin" keeps the
	// page's address from other sites and its real Origin on the POST.
	res.setHeader( "referrer-policy", LOGIN_REFERRER_POLICY );
	if ( req.method === "GET" ) {
		page( res, 200, lang, formBody( ctx, words, "" ) );
		return;
	}
	if ( req.method !== "POST" ) {
		res.writeHead( 405, { allow: "GET, POST", "content-type": "text/plain" } );
		res.end( "method not allowed" );
		return;
	}
	if ( !originAllowed( req.headers.origin, port ) ) {
		page( res, 403, lang, formBody( ctx, words, words.refused ) );
		return;
	}
	readForm( req ).then( fields => {
		if ( !fields || !tokenMatches( fields.get( "token" ) ) ) {
			page( res, 403, lang, formBody( ctx, words, words.refused ) );
			return;
		}
		const value = validateAccount( Object.fromEntries( fields ) );
		if ( typeof value === "string" ) {
			page( res, 400, lang, formBody( ctx, words, words[value as AccountProblem] ) );
			return;
		}
		if ( accountFromEnvironment() ) {
			page( res, 409, lang, formBody( ctx, words, words.fromEnv ) );
			return;
		}
		saveAccount( value );
		console.error( `[sro-mcp] login: account ${value.account} saved from the watch page` );
		page( res, 200, lang, savedBody( ctx, words, value.account ) );
	}, () => {
		res.writeHead( 413, { "content-type": "text/plain" } );
		res.end( "too large" );
	} );
}

/*
================
originAllowed

The form posts to itself: its Origin is this server's own loopback
origin. A browser always sends Origin on a cross-site POST, so a missing
one is refused too.
================
*/
export function originAllowed( origin: string | undefined, port: number ): boolean {
	return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

function tokenMatches( token: string | null | undefined ): boolean {
	if ( !token || token.length !== FORM_TOKEN.length ) return false;
	return timingSafeEqual( Buffer.from( token ), Buffer.from( FORM_TOKEN ) );
}

function readForm( req: IncomingMessage ): Promise<URLSearchParams | null> {
	return new Promise( ( resolve, reject ) => {
		if ( !/^application\/x-www-form-urlencoded\b/i.test( req.headers["content-type"] ?? "" ) ) {
			resolve( null );
			return;
		}
		const chunks: Buffer[] = [];
		let size = 0;
		req.on( "data", ( chunk: Buffer ) => {
			size += chunk.length;
			if ( size > MAX_BODY ) {
				req.destroy();
				reject( new Error( "body too large" ) );
				return;
			}
			chunks.push( chunk );
		} );
		req.on( "end", () => resolve( new URLSearchParams( Buffer.concat( chunks ).toString( "utf8" ) ) ) );
		req.on( "error", reject );
	} );
}

// ============================================================================
// the page

function escapeHtml( text: string ): string {
	return text.replace(
		/[&<>"']/g,
		ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!
	);
}

function gameOrigin( ctx: Ctx ): string {
	const origin = ctx.env.SRO_ORIGIN ?? "http://127.0.0.1:5180";
	return /^https?:\/\/[A-Za-z0-9.:\-\[\]]+$/.test( origin ) ? origin : "";
}

function formBody( ctx: Ctx, w: Words, problem: string ): string {
	const name = accountName(), origin = gameOrigin( ctx );
	return `
<p class="lead">${escapeHtml( w.lead )}</p>
<p class="current">${name ? `${escapeHtml( w.current )}: <b>${escapeHtml( name )}</b>` : escapeHtml( w.none )}</p>
${problem ? `<p class="problem" role="alert">${escapeHtml( problem )}</p>` : ""}
<form method="post" action="/login" autocomplete="on">
	<input type="hidden" name="token" value="${FORM_TOKEN}">
	<label for="account">${escapeHtml( w.account )}</label>
	<input id="account" name="account" required maxlength="${MAX_ACCOUNT_FIELD}" autocomplete="username" autofocus>
	<label for="password">${escapeHtml( w.password )}</label>
	<input id="password" name="password" type="password" required maxlength="${MAX_ACCOUNT_FIELD}" autocomplete="current-password">
	<label for="character">${escapeHtml( w.character )}</label>
	<input id="character" name="character" maxlength="${MAX_ACCOUNT_FIELD}" autocomplete="off">
	<p class="hint">${escapeHtml( w.characterHint )}</p>
	<button type="submit">${escapeHtml( w.save )}</button>
</form>
${
		origin ?
			`<p class="hint">${escapeHtml( w.register )} <a href="${
				escapeHtml( origin )
			}" target="_blank" rel="noopener">${escapeHtml( origin )}</a></p>` :
			""
	}`;
}

function savedBody( ctx: Ctx, w: Words, account: string ): string {
	const playing = ctx.session.client?.inWorld() ?? false;
	return `
<p class="ok">${escapeHtml( w.saved )} <b>${escapeHtml( account )}</b>.</p>
<p class="lead">${escapeHtml( playing ? w.switchNote : w.back )}</p>
<p><a href="/login">${escapeHtml( w.again )}</a></p>`;
}

function page( res: ServerResponse, status: number, lang: Lang, body: string ) {
	res.writeHead( status, { "content-type": "text/html; charset=utf-8" } );
	res.end( `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml( WORDS[lang].title )}</title>
<style>
:root { --bg: #10141c; --panel: #171d28; --line: #263042; --fg: #e6ebf2; --muted: #8d9bb0; --gold: #e2b85c; --ok: #59c48b; --bad: #e0565b; font-family: "Segoe UI", system-ui, sans-serif; color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font-size: 17px; line-height: 1.55; display: grid; place-items: start center; padding: 48px 16px; }
main { width: min(100%, 480px); background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 28px 28px 24px; display: grid; gap: 14px; }
h1 { margin: 0; font-size: 26px; color: var(--gold); line-height: 1.25; }
p { margin: 0; }
.lead { color: var(--fg); }
.current, .hint { color: var(--muted); font-size: 15px; }
.problem { color: var(--bad); border: 1px solid var(--bad); border-radius: 8px; padding: 10px 12px; overflow-wrap: anywhere; }
.ok { color: var(--ok); font-size: 19px; }
form { display: grid; gap: 6px; margin-top: 4px; }
label { font-weight: 600; margin-top: 8px; }
input { font: inherit; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 11px 12px; width: 100%; }
input:focus { outline: 2px solid var(--gold); outline-offset: 1px; }
button { margin-top: 14px; font: inherit; font-weight: 600; color: #1a1406; background: var(--gold); border: 0; border-radius: 8px; padding: 12px 16px; cursor: pointer; }
button:focus-visible { outline: 2px solid var(--fg); outline-offset: 2px; }
a { color: var(--gold); overflow-wrap: anywhere; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml( WORDS[lang].title )}</h1>
${body}
</main>
</body>
</html>` );
}
