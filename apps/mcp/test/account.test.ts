/*
===========================================================================

account.test.ts - the AI's game account: environment first, else the
account the player saved at /login; and who may post that form.
No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	accountFromEnvironment,
	accountName,
	hasAccount,
	initAccount,
	saveAccount,
	validateAccount
} from "../src/account";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Ctx } from "../src/context";
import { handleLogin, originAllowed } from "../src/login";

function scratch(): string {
	return mkdtempSync( path.join( tmpdir(), "sro-account-" ) );
}

test("The form's fields are trimmed and checked", () => {
	assert.deepEqual( validateAccount( { account: " hero ", password: "pw 1", character: "" } ), {
		account: "hero",
		password: "pw 1"
	} );
	assert.deepEqual( validateAccount( { account: "hero", password: "pw", character: " Ann " } ), {
		account: "hero",
		password: "pw",
		character: "Ann"
	} );
	assert.equal( validateAccount( { account: "hero", password: "" } ), "missing" );
	assert.equal( validateAccount( { account: 5, password: "pw" } ), "missing" );
	assert.equal( validateAccount( { account: "x".repeat( 65 ), password: "pw" } ), "too-long" );
	assert.equal( validateAccount( { account: "he\nro", password: "pw" } ), "control" );
});

test("With no account anywhere, the AI has none until the player saves one", () => {
	const dir = scratch();
	try {
		const env: NodeJS.ProcessEnv = {};
		initAccount( dir, env );
		assert.equal( hasAccount(), false );
		saveAccount( { account: "hero", password: "secret", character: "Ann" } );
		assert.equal( hasAccount(), true );
		assert.equal( env.SRO_ACCOUNT, "hero" );
		assert.equal( env.SRO_PASSWORD, "secret" );
		assert.equal( env.SRO_CHARACTER, "Ann" );
		assert.equal( accountName(), "hero" );
		assert.equal( accountFromEnvironment(), false );
		// A restart reads it back.
		const again: NodeJS.ProcessEnv = {};
		initAccount( dir, again );
		assert.equal( again.SRO_ACCOUNT, "hero" );
		assert.equal( again.SRO_CHARACTER, "Ann" );
		// Saving without a character forgets the old one.
		saveAccount( { account: "hero2", password: "s2" } );
		assert.equal( again.SRO_CHARACTER, undefined );
		assert.deepEqual( JSON.parse( readFileSync( path.join( dir, "account.json" ), "utf8" ) ), {
			account: "hero2",
			password: "s2"
		} );
	} finally {
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("Credentials in the registration win over a saved account", () => {
	const dir = scratch();
	try {
		writeFileSync( path.join( dir, "account.json" ), JSON.stringify( { account: "saved", password: "pw" } ) );
		const env: NodeJS.ProcessEnv = { SRO_ACCOUNT: "fromenv", SRO_PASSWORD: "pw" };
		initAccount( dir, env );
		assert.equal( env.SRO_ACCOUNT, "fromenv" );
		assert.equal( accountFromEnvironment(), true );
	} finally {
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("A damaged account file is not trusted", () => {
	const dir = scratch();
	try {
		writeFileSync( path.join( dir, "account.json" ), "{ not json" );
		const env: NodeJS.ProcessEnv = {};
		initAccount( dir, env );
		assert.equal( hasAccount(), false );
		assert.equal( env.SRO_ACCOUNT, undefined );
	} finally {
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("Only the watch page itself may post the login form", () => {
	assert.equal( originAllowed( "http://127.0.0.1:7788", 7788 ), true );
	assert.equal( originAllowed( "http://localhost:7788", 7788 ), true );
	assert.equal( originAllowed( undefined, 7788 ), false );
	assert.equal( originAllowed( "null", 7788 ), false );
	assert.equal( originAllowed( "http://127.0.0.1:7789", 7788 ), false );
	assert.equal( originAllowed( "https://evil.example", 7788 ), false );
});

// Fetch's "append a request Origin header": under these referrer policies a
// browser's same-origin http form POST carries its real Origin. Under
// "no-referrer" it carries "null", which originAllowed refuses, and no
// player could sign the AI in (ZSro bug report, 2026-11-30).
const POLICIES_KEEPING_ORIGIN = [
	"same-origin",
	"origin",
	"origin-when-cross-origin",
	"strict-origin",
	"strict-origin-when-cross-origin",
	"no-referrer-when-downgrade",
	"unsafe-url"
];

test("The login page lets the browser post its own Origin back", () => {
	const headers = new Map<string, string>();
	const res = {
		setHeader( name: string, value: string ) {
			headers.set( name.toLowerCase(), value );
		},
		writeHead() {
			return res;
		},
		end() {}
	};
	const req = { method: "GET", headers: {} } as unknown as IncomingMessage;
	handleLogin( { env: {} } as unknown as Ctx, req, res as unknown as ServerResponse, 7788 );
	const policy = headers.get( "referrer-policy" ) ?? "";
	assert.ok(
		POLICIES_KEEPING_ORIGIN.includes( policy ),
		`referrer-policy "${policy}" makes the form post Origin: null`
	);
});
