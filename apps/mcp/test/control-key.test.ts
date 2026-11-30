/*
===========================================================================

control-key.test.ts - sro_connect reads or makes the character's control key

An account-signed AI plays with the character's control key, so the owner
can sign in beside it and others can watch with a view code. The key is
shown again when one exists, made when none does, and an old key that
cannot be shown is never replaced. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { CharacterKeysCommand, CharacterKeysResult } from "@/engine/contracts/session";
import { controlKeyFor, passwordPlayNote } from "../src/tools-core";

type Request = Omit<CharacterKeysCommand, "kind" | "operationId">;

function keysServer( answers: Record<string, Partial<CharacterKeysResult>> ) {
	const asked: Request[] = [];
	return {
		asked,
		client: {
			characterKeys: async ( request: Request ): Promise<CharacterKeysResult> => {
				asked.push( request );
				return { operationId: 1, ok: false, code: "UNEXPECTED", ...answers[request.action] };
			}
		}
	};
}

test("An existing control key is shown again, never replaced", async () => {
	const server = keysServer( {
		status: { ok: true, controlKey: true },
		reveal: { ok: true, key: "SROC-AAAAA" }
	} );
	assert.deepEqual( await controlKeyFor( server.client, "Sunless" ), { key: "SROC-AAAAA" } );
	assert.deepEqual( server.asked.map( r => r.action ), [ "status", "reveal" ] );
	assert.equal( server.asked[1].role, "control" );
});

test("A character without a control key gets one", async () => {
	const server = keysServer( {
		status: { ok: true, controlKey: false },
		issue: { ok: true, key: "SROC-BBBBB" }
	} );
	assert.deepEqual( await controlKeyFor( server.client, "Sunless" ), { key: "SROC-BBBBB", issued: true } );
	assert.deepEqual( server.asked.map( r => r.action ), [ "status", "issue" ] );
	assert.equal( server.asked[1].role, "control" );
});

test("An old key that cannot be shown is kept, and the AI plays with the password", async () => {
	const server = keysServer( {
		status: { ok: true, controlKey: true },
		reveal: { ok: false, code: "NOT_STORED" }
	} );
	assert.deepEqual( await controlKeyFor( server.client, "Sunless" ), { why: "NOT_STORED" } );
	assert.ok( !server.asked.some( r => r.action === "issue" ) );
	assert.match( passwordPlayNote( "NOT_STORED" ), /Replace/ );
});

test("A server without keys plays with the password and says nothing", async () => {
	const server = keysServer( { status: { ok: false, code: "DISABLED" } } );
	assert.deepEqual( await controlKeyFor( server.client, "Sunless" ), { why: "DISABLED" } );
	assert.equal( passwordPlayNote( "DISABLED" ), "" );
	assert.match( passwordPlayNote( "REQUEST_FAILED" ), /could not be read \(REQUEST_FAILED\)/ );
});
