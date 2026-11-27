/*
===========================================================================

pet-check.mjs - prove the pick-up pet: summon, pickup order, loot

Usage: SRO_ACCOUNT=... SRO_PASSWORD=... node tools/live/pet-check.mjs [minutes]

Needs a level 5+ character with a pick-up pet summon item in the bag
(wave1.mjs buys one with silk). Summons it out of battle, turns pickup
on, hunts with loot=false for a few minutes and reports what the pet
picked up.

===========================================================================
*/
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const minutes = Number( process.argv[2] ?? 3 );
const CALL_TIMEOUT_MS = 70000;

const transport = new StdioClientTransport( {
	command: process.execPath,
	args: [ fileURLToPath( new URL( "../../dist/sro-mcp.mjs", import.meta.url ) ) ],
	env: { ...process.env, SRO_WATCH_PORT: "0" },
	stderr: "inherit"
} );
const client = new Client( { name: "sro-pet-check", version: "0.1.0" } );
await client.connect( transport );

/*
================
call
================
*/
async function call( name, args = {} ) {
	const result = await client.callTool( { name, arguments: args }, undefined, { timeout: CALL_TIMEOUT_MS } );
	const body = result.content.map( c => c.text ).join( "\n" );
	console.log( `\n=== ${name} ${JSON.stringify( args )}${result.isError ? " ERROR" : ""}\n${body}` );
	return { ok: !result.isError, body };
}

try {
	const entered = await call( "sro_connect" );
	if ( !entered.ok ) process.exit( 1 );
	await call( "sro_pet" );
	const summoned = await call( "sro_pet", { action: "summon" } );
	if ( summoned.ok ) {
		const guide = await call( "sro_guide", { topic: "hunt" } );
		const m = /center_x=(-?\d+) center_y=(-?\d+) radius=(\d+)/.exec( guide.body );
		if ( m ) {
			await call( "sro_hunt_start", {
				center_x: Number( m[1] ),
				center_y: Number( m[2] ),
				radius: Number( m[3] ),
				loot: false
			} );
			const deadline = Date.now() + minutes * 60000;
			while ( Date.now() < deadline ) {
				await call( "sro_wait", { seconds: 45, until: [ "death" ] } );
			}
			await call( "sro_hunt_stop" );
		}
		await call( "sro_pet" );
		await call( "sro_inventory" );
	}
} finally {
	await call( "sro_disconnect" );
	await client.close();
}
