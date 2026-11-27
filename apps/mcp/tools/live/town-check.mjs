/*
===========================================================================

town-check.mjs - prove the town services a VSRO base used to leave empty

Usage: SRO_ACCOUNT=... SRO_PASSWORD=... node tools/live/town-check.mjs

Walks to the town's merchants and opens each shop (on a VSRO base every
NPC shop was empty before the price-column fix), then lists the mall's
pet shelf and silk, the teleport points (all dropped before the portal
fix), storage and the quests on offer. Reads only: nothing is bought.

===========================================================================
*/
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const MERCHANTS = [ "Blacksmith", "Protector", "Herbalist", "Accessory" ];
const CALL_TIMEOUT_MS = 70000;
const NPC_WALK_CALLS = 4;

const transport = new StdioClientTransport( {
	command: process.execPath,
	args: [ fileURLToPath( new URL( "../../dist/sro-mcp.mjs", import.meta.url ) ) ],
	env: { ...process.env, SRO_WATCH_PORT: "0" },
	stderr: "inherit"
} );
const client = new Client( { name: "sro-town-check", version: "0.1.0" } );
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

const summary = [];
try {
	const entered = await call( "sro_connect" );
	if ( !entered.ok ) process.exit( 1 );
	for ( const merchant of MERCHANTS ) {
		// A walk longer than one call stops part way and asks to be called again.
		let npc = await call( "sro_npc", { name: merchant } );
		for ( let i = 0; !npc.ok && /call again/.test( npc.body ) && i < NPC_WALK_CALLS; i++ ) {
			npc = await call( "sro_npc", { name: merchant } );
		}
		if ( !npc.ok ) {
			summary.push( `${merchant}: not reached` );
			continue;
		}
		const shop = await call( "sro_shop_open" );
		// A goods line carries its price; the bug this proves listed none, or every price 0.
		const goods = shop.body.split( "\n" ).filter( line => /— [1-9]\d* gold/.test( line ) ).length;
		summary.push( `${merchant}: ${shop.ok ? `${goods} priced goods` : "shop refused"}` );
		await call( "sro_npc_close" );
	}
	const balance = await call( "sro_mall", { action: "balance" } );
	summary.push( `mall: ${/Silk \d+/.exec( balance.body )?.[0] ?? "no balance"}` );
	const pets = await call( "sro_mall", { action: "pets" } );
	summary.push( `mall pets: ${(pets.body.match( /#\d+ /g ) ?? []).length} offers` );
	const gates = await call( "sro_teleport" );
	summary.push( `teleport: ${gates.ok ? (gates.body.match( /#\d+/g ) ?? []).length + " destinations" : "failed"}` );
	const storage = await call( "sro_storage" );
	summary.push( `storage: ${storage.ok ? "opened" : "failed"}` );
	const quests = await call( "sro_quest" );
	summary.push( `quests: ${quests.ok ? "listed" : "failed"}` );
} finally {
	console.log( `\n--- summary\n${summary.join( "\n" )}` );
	await call( "sro_disconnect" );
	await client.close();
}
