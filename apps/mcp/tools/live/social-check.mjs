/*
===========================================================================

social-check.mjs - two AI players at once: LAN, party, follow, chat, NPCs

A plays through the local edge; B plays through the HTTPS LAN edge with
its self-signed certificate. A invites B, B accepts and follows A, A
speaks and B hears it; then A talks to an NPC and repairs at the smith.

Usage: SRO_ACCOUNT, SRO_PASSWORD (A) and SRO_ACCOUNT_B, SRO_PASSWORD_B (B) set,
       node tools/live/social-check.mjs

===========================================================================
*/
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

function need( name ) {
	const value = process.env[name];
	if ( !value ) {
		console.error( `${name} is not set` );
		process.exit( 2 );
	}
	return value;
}

async function player( tag, env ) {
	const transport = new StdioClientTransport( {
		command: process.execPath,
		args: [ fileURLToPath( new URL( "../../dist/sro-mcp.mjs", import.meta.url ) ) ],
		env: { ...process.env, ...env },
		stderr: "ignore"
	} );
	const client = new Client( { name: `sro-${tag}`, version: "0.3.0" } );
	await client.connect( transport );
	return async ( name, args = {} ) => {
		const result = await client.callTool( { name, arguments: args }, undefined, { timeout: 70000 } );
		const body = result.content.map( c => c.text ).join( "\n" );
		console.log( `\n=== ${tag}: ${name} ${JSON.stringify( args )}${result.isError ? " ERROR" : ""}\n${body}` );
		return { body, error: !!result.isError, close: () => client.close() };
	};
}

const a = await player( "A", {
	SRO_ACCOUNT: need( "SRO_ACCOUNT" ),
	SRO_PASSWORD: need( "SRO_PASSWORD" ),
	SRO_WATCH_PORT: "0"
} );
const b = await player( "B", {
	SRO_ACCOUNT: need( "SRO_ACCOUNT_B" ),
	SRO_PASSWORD: need( "SRO_PASSWORD_B" ),
	SRO_ORIGIN: "https://127.0.0.1:5181",
	SRO_TLS_INSECURE: "1",
	SRO_AI_NAME_PREFIX: "AI_",
	SRO_WATCH_PORT: "0"
} );
const nameOf = r => /^(\S+) — Lv/m.exec( r.body )?.[1] ?? "";
const status = ( r ) => /Position \(([-\d]+), ([-\d]+)\)/.exec( r.body );
try {
	const aName = nameOf( await a( "sro_connect" ) );
	const bName = nameOf( await b( "sro_connect", { create_name: "Buddy" } ) );
	// Meet: B walks to A.
	const aPos = status( await a( "sro_status" ) );
	await b( "sro_move", { x: Number( aPos[1] ) + 3, y: Number( aPos[2] ), timeout_seconds: 50 } );
	await b( "sro_move", { x: Number( aPos[1] ) + 3, y: Number( aPos[2] ), timeout_seconds: 50 } );
	await a( "sro_party", { action: "invite", name: bName } );
	await b( "sro_wait", { seconds: 5 } );
	await b( "sro_party" );
	await b( "sro_party", { action: "accept" } );
	await a( "sro_wait", { seconds: 3 } );
	await a( "sro_party" );
	await b( "sro_follow", { name: aName, distance: 4 } );
	await a( "sro_chat", { text: "Hello from the AI test, party up!" } );
	await b( "sro_wait", { seconds: 4, until: [ "chat" ] } );
	await a( "sro_npc", { name: "Blacksmith" } );
	await b( "sro_wait", { seconds: 8 } );
	await a( "sro_shop_open" );
	await a( "sro_npc_close" );
	await a( "sro_repair" );
	await a( "sro_wait", { seconds: 30, until: [ "task-done", "task-failed" ] } );
	await a( "sro_npc", { name: "Sonhyeon" } );
	await a( "sro_npc_talk" );
	await a( "sro_quests" );
	await b( "sro_party", { action: "leave" } );
} finally {
	await a( "sro_disconnect" );
	const last = await b( "sro_disconnect" );
	await last.close();
}
process.exit( 0 );
