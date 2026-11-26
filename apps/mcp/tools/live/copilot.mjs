/*
===========================================================================

copilot.mjs - live handoff check: the AI hunts headless while a person
signs in to the same character in the browser with "AI co-pilot" on

The script only plays the AI's side and logs what it hears; the person
(or a browser driver) does the rest: sign in to the character with the
Experimental row on, watch the badge, take the controls and hand them
back, then close the tab and see the AI sign back in.

Usage: SRO_ACCOUNT=... SRO_PASSWORD=... [SRO_CHARACTER=...] [SRO_WATCH_PORT=...]
	node tools/live/copilot.mjs [minutes]

===========================================================================
*/
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const minutes = Number( process.argv[2] ?? 8 );
const WAIT_S = 20;
const transport = new StdioClientTransport( {
	command: process.execPath,
	args: [ fileURLToPath( new URL( "../../dist/sro-mcp.mjs", import.meta.url ) ) ],
	env: { ...process.env },
	stderr: "inherit"
} );
const client = new Client( { name: "sro-copilot-check", version: "0.1.0" } );
await client.connect( transport );

async function call( name, args = {} ) {
	const result = await client.callTool( { name, arguments: args }, undefined, { timeout: 70000 } );
	const body = result.content.map( c => c.text ).join( "\n" );
	console.log(
		`\n=== ${new Date().toLocaleTimeString()} ${name} ${JSON.stringify( args )}${
			result.isError ? " ERROR" : ""
		}\n${body}`
	);
	return body;
}

await call( "sro_connect" );
await call( "sro_hunt_start", { radius: 40, loot: true } );
const end = Date.now() + minutes * 60000;
while ( Date.now() < end ) {
	const waited = await call( "sro_wait", { seconds: WAIT_S } );
	// An answer that came back at once (an error) must not spin the loop.
	if ( /^Not connected/.test( waited ) ) await new Promise( resolve => setTimeout( resolve, 2000 ) );
	const status = await client.callTool( { name: "sro_status", arguments: {} }, undefined, { timeout: 70000 } );
	const text = status.content.map( c => c.text ).join( "\n" );
	const lines = text.split( "\n" ).filter( l => /^(Played|Behaviour|HP)/.test( l ) || status.isError );
	console.log(
		`--- ${new Date().toLocaleTimeString()} status${status.isError ? " (error)" : ""}: ${lines.join( " | " )}`
	);
}
await call( "sro_disconnect" );
await client.close();
