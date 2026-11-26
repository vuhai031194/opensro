/*
===========================================================================

restock-check.mjs - prove the playbook's supply trip end to end

A rule that fires at once (fewer than 10 potions while hunting) sends the
character to the Herbalist; the trip must buy, walk back and resume the
hunt by itself.

===========================================================================
*/
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const transport = new StdioClientTransport( {
	command: process.execPath,
	args: [ fileURLToPath( new URL( "../../dist/sro-mcp.mjs", import.meta.url ) ) ],
	env: { ...process.env, SRO_WATCH_PORT: "0" },
	stderr: "inherit"
} );
const client = new Client( { name: "sro-restock-check", version: "0.3.0" } );
await client.connect( transport );
async function call( name, args = {} ) {
	const result = await client.callTool( { name, arguments: args }, undefined, { timeout: 70000 } );
	const body = result.content.map( c => c.text ).join( "\n" );
	console.log( `\n=== ${name} ${JSON.stringify( args )}${result.isError ? " ERROR" : ""}\n${body}` );
	return body;
}
try {
	await call( "sro_connect" );
	await call( "sro_rules_set", {
		rules: [
			{
				name: "restock",
				when: { hp_potions_below: 10, hunting: true },
				do: { action: "restock", npc: "Herbalist", item: "Vigor Recovery Herb", quantity: 6 },
				cooldown_s: 600
			}
		]
	} );
	await call( "sro_hunt_start", { resume: true } );
	const deadline = Date.now() + 6 * 60000;
	while ( Date.now() < deadline ) {
		const body = await call( "sro_wait", { seconds: 45, until: [ "task-done", "task-failed" ] } );
		if ( /\[task-(done|failed)\]/.test( body ) ) break;
	}
	// The trip ends with the walk back; the hunt must start again on its own.
	const back = Date.now() + 4 * 60000;
	while ( Date.now() < back ) {
		const body = await call( "sro_wait", { seconds: 45, until: [ "hunt" ] } );
		if ( /\[hunt\] Hunt started/.test( body ) ) break;
	}
	await call( "sro_rules_set", { rules: [] } );
} finally {
	await call( "sro_disconnect" );
	await client.close();
}
