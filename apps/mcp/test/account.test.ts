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
import { originAllowed } from "../src/login";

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
