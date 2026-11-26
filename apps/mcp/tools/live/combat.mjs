/*
===========================================================================

combat.mjs - live combat check: attack the nearest monster, then hunt

Usage: SRO_ACCOUNT=... SRO_PASSWORD=... node tools/live/combat.mjs [huntSeconds]

===========================================================================
*/
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const huntSeconds = Number( process.argv[2] ?? 90 );
const transport = new StdioClientTransport( {
	command: process.execPath,
	args: [ fileURLToPath( new URL( "../../dist/sro-mcp.mjs", import.meta.url ) ) ],
	env: { ...process.env },
	stderr: "inherit"
} );
const client = new Client( { name: "sro-combat", version: "0.1.0" } );
await client.connect( transport );

async function call( name, args = {} ) {
	const result = await client.callTool( { name, arguments: args }, undefined, { timeout: 70000 } );
	const body = result.content.map( c => c.text ).join( "\n" );
	console.log( `\n=== ${name} ${JSON.stringify( args )}${result.isError ? " ERROR" : ""}\n${body}` );
	return body;
}

await call( "sro_connect" );
const look = await call( "sro_look", { radius: 80, kinds: [ "monster" ], limit: 5 } );
const gid = Number( /gid (\d+)/.exec( look )?.[1] );
if ( gid ) {
	await call( "sro_attack", { gid } );
	await call( "sro_wait", { seconds: 30, until: [ "kill", "death" ] } );
}
await call( "sro_hunt_start", { radius: 60, loot: true } );
for ( let left = huntSeconds; left > 0; left -= 45 ) {
	await call( "sro_wait", { seconds: Math.min( 45, left ) } );
}
await call( "sro_hunt_stop" );
await call( "sro_inventory" );
await client.close();
