/*
===========================================================================

account.ts - the game account the AI signs in with

The credentials never reach the model. They come from the environment
(SRO_ACCOUNT / SRO_PASSWORD, as a hand-written MCP registration gives
them) or, when the environment has none, from account.json in the data
folder, which the player fills in on the watch page's /login form. That
is what lets an installer register the MCP without asking for a
password: the first sro_connect hands the player a link, the player signs
in on their own computer, and the AI plays on.

The file is plain JSON readable only by the player's own account
(mode 0600 where the platform honours it), the same trust as the MCP
registration that otherwise holds the password.

===========================================================================
*/
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ACCOUNT_FILE = "account.json";
const MAX_FIELD = 64;

export interface Account {
	readonly account: string;
	readonly password: string;
	readonly character?: string;
}

// The environment the MCP reads its credentials from (process.env) and
// where the saved file lives; set once by initAccount.
let accountEnv: NodeJS.ProcessEnv | null = null;
let accountPath = "";
// Where the credentials in accountEnv came from.
let source: "env" | "file" | "none" = "none";

/*
================
initAccount

Called once at startup. Credentials already in the environment win and
the file is not read; otherwise a valid saved account fills the
environment, so the rest of the MCP reads SRO_ACCOUNT as it always did.
================
*/
export function initAccount( dataDir: string, env: NodeJS.ProcessEnv ): string {
	accountEnv = env;
	accountPath = join( dataDir, ACCOUNT_FILE );
	if ( env.SRO_ACCOUNT && env.SRO_PASSWORD ) {
		source = "env";
		return "account: from the environment";
	}
	const saved = readAccount();
	if ( !saved ) return "account: none yet (the player signs in at /login on the watch page)";
	applyAccount( saved );
	source = "file";
	return `account: ${saved.account} (saved)`;
}

/*
================
hasAccount
================
*/
export function hasAccount(): boolean {
	return Boolean( accountEnv?.SRO_ACCOUNT && accountEnv.SRO_PASSWORD );
}

/*
================
accountName

The signed-in account id for the login page, never the password.
================
*/
export function accountName(): string {
	return accountEnv?.SRO_ACCOUNT ?? "";
}

/*
================
accountFromEnvironment

True when the registration itself carries the credentials: the login
form then cannot replace them (the environment would win at the next
start anyway), and says so.
================
*/
export function accountFromEnvironment(): boolean {
	return source === "env";
}

export type AccountProblem = "missing" | "too-long" | "control";

export const MAX_ACCOUNT_FIELD = MAX_FIELD;

/*
================
validateAccount

The fields the form sends, trimmed: the account to save, or what is
wrong with them (the page words it in the player's language).
================
*/
export function validateAccount( raw: Record<string, unknown> ): Account | AccountProblem {
	const field = ( v: unknown ) => typeof v === "string" ? v : "";
	const account = field( raw.account ).trim();
	const password = field( raw.password );
	const character = field( raw.character ).trim();
	if ( !account || !password ) return "missing";
	if ( account.length > MAX_FIELD || password.length > MAX_FIELD || character.length > MAX_FIELD ) return "too-long";
	if ( /[\x00-\x1f\x7f]/.test( account + password + character ) ) return "control";
	return character ? { account, password, character } : { account, password };
}

/*
================
saveAccount

Writes account.json and switches the running MCP to it at once, so the
next sro_connect signs in with it without a restart.
================
*/
export function saveAccount( value: Account ): void {
	if ( !accountEnv || !accountPath ) throw new Error( "the account store is not initialised" );
	mkdirSync( join( accountPath, ".." ), { recursive: true } );
	writeFileSync( `${accountPath}.tmp`, JSON.stringify( value, null, "\t" ), { mode: 0o600 } );
	renameSync( `${accountPath}.tmp`, accountPath );
	applyAccount( value );
	source = "file";
}

function readAccount(): Account | null {
	if ( !existsSync( accountPath ) ) return null;
	try {
		const value = validateAccount( JSON.parse( readFileSync( accountPath, "utf8" ) ) as Record<string, unknown> );
		return typeof value === "string" ? null : value;
	} catch {
		return null;
	}
}

function applyAccount( value: Account ) {
	if ( !accountEnv ) return;
	accountEnv.SRO_ACCOUNT = value.account;
	accountEnv.SRO_PASSWORD = value.password;
	if ( value.character ) accountEnv.SRO_CHARACTER = value.character;
	else delete accountEnv.SRO_CHARACTER;
}
