/*
===========================================================================

smoke.mjs - drive Silkroad MCP through a real MCP client over stdio

Usage: SRO_ACCOUNT=... SRO_PASSWORD=... node tools/live/smoke.mjs [tool json ...]
With no arguments it runs the default tour: connect, status, look,
inventory, skills, a short walk, wait.

===========================================================================
*/
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const transport = new StdioClientTransport( {
	command: process.execPath,
	args: [ fileURLToPath( new URL( "../../dist/sro-mcp.mjs", import.meta.url ) ) ],
	env: { ...process.env },
	stderr: "inherit"
} );
const client = new Client( { name: "sro-smoke", version: "0.1.0" } );
await client.connect( transport );

const tools = await client.listTools();
console.log( `tools (${tools.tools.length}): ${tools.tools.map( t => t.name ).join( ", " )}` );

const steps = process.argv.slice( 2 ).map( a => JSON.parse( a ) );
const tour = steps.length ? steps : [
	[ "sro_connect", { create_name: "AIHunter01" } ],
	[ "sro_status", {} ],
	[ "sro_look", { radius: 150 } ],
	[ "sro_inventory", {} ],
	[ "sro_skills", {} ],
	[ "sro_move", { dx: 20, dy: 0 } ],
	[ "sro_wait", { seconds: 3 } ]
];
for ( const [name, args] of tour ) {
	const started = Date.now();
	const result = await client.callTool( { name, arguments: args } );
	const body = result.content.map( c => c.text ).join( "\n" );
	console.log(
		`\n=== ${name} ${JSON.stringify( args )} (${Date.now() - started} ms)${result.isError ? " ERROR" : ""}\n${body}`
	);
}
await client.close();
