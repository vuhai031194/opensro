/*
===========================================================================

scenario.mjs - a long autonomous run, the way an AI would drive it

Sets a playbook (restock at the Herbalist when potions run low), a goal,
walks to a hunting field, hunts for a few minutes while reading events,
checks the watch page, and logs out properly.

Usage: SRO_ACCOUNT=... SRO_PASSWORD=... node tools/live/scenario.mjs [minutes] [fieldX] [fieldY]

===========================================================================
*/
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const minutes = Number( process.argv[2] ?? 4 );
const field = { x: Number( process.argv[3] ?? 6050 ), y: Number( process.argv[4] ?? 1085 ) };
const transport = new StdioClientTransport( {
	command: process.execPath,
	args: [ fileURLToPath( new URL( "../../dist/sro-mcp.mjs", import.meta.url ) ) ],
	env: { ...process.env },
	stderr: "inherit"
} );
const client = new Client( { name: "sro-scenario", version: "0.3.0" } );
await client.connect( transport );

async function call( name, args = {}, quiet = false ) {
	const result = await client.callTool( { name, arguments: args }, undefined, { timeout: 70000 } );
	const body = result.content.map( c => c.text ).join( "\n" );
	if ( !quiet ) console.log( `\n=== ${name} ${JSON.stringify( args )}${result.isError ? " ERROR" : ""}\n${body}` );
	return { body, error: !!result.isError };
}

try {
	const entered = await call( "sro_connect" );
	const watch = /watch live at (\S+)/.exec( entered.body )?.[1];
	await call( "sro_rules_set", {
		rules: [
			{
				name: "restock",
				when: { hp_potions_below: 3, hunting: true },
				do: { action: "restock", npc: "Herbalist", item: "Vigor Recovery Herb", quantity: 3 },
				cooldown_s: 120
			},
			{ name: "revive", when: { dead: true }, do: { action: "revive", where: "town" }, cooldown_s: 30 },
			{
				name: "strong",
				when: { strong_within: 15 },
				do: { action: "notify", text: "A strong monster is close" },
				cooldown_s: 60
			}
		]
	} );
	await call( "sro_rules" );
	await call( "sro_goal", { kind: "kills", target: 5 } );
	await call( "sro_autopotion", { hp_below: 55, mp_below: 30 } );
	await call( "sro_move", { x: field.x, y: field.y, wait: false, timeout_seconds: 240 } );
	for ( let i = 0; i < 6; i++ ) {
		const w = await call( "sro_wait", { seconds: 45, until: [ "walk" ] }, true );
		if ( /\[walk\]/.test( w.body ) ) break;
	}
	await call( "sro_look", { radius: 60, kinds: [ "monster", "player" ], limit: 8 } );
	await call( "sro_hunt_start", { radius: 55, max_level_above: 3, ranks: [ "champion" ] } );
	const deadline = Date.now() + minutes * 60000;
	while ( Date.now() < deadline ) await call( "sro_wait", { seconds: 45 } );
	if ( watch ) {
		const state = await (await fetch( `${watch}state` )).json();
		console.log(
			`\n=== watch page ${watch}: connected=${state.connected} nearby=${state.nearby?.length} events=${state.events?.length} behaviour="${state.behaviour}"`
		);
	}
	await call( "sro_goal" );
} finally {
	await call( "sro_disconnect" );
	await client.close();
}
