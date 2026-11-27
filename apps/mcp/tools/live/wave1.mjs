/*
===========================================================================

wave1.mjs - the first wave of play skills, end to end, without a model

Usage: SRO_ACCOUNT=... SRO_PASSWORD=... node tools/live/wave1.mjs [target level] [minutes]

Plays the way the wave-1 skills tell a model to (sro-build, sro-leveling,
sro-town-trip, sro-pet), driven by this script instead of a model, so
the tools under them are proved on the live stack:

	build set + apply -> guide hunt -> potions -> hunt -> level-ups apply
	the build -> at level 5 buy a pick-up pet with silk, summon it, hunt
	on with loot=false -> session numbers -> disconnect

===========================================================================
*/
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const target = Number( process.argv[2] ?? 6 );
const minutes = Number( process.argv[3] ?? 40 );
const deadline = Date.now() + minutes * 60000;
// Waits of 45 s for a supply trip: the runtime gives a trip at most a few minutes.
const TRIP_WAITS = 6;

const transport = new StdioClientTransport( {
	command: process.execPath,
	args: [ fileURLToPath( new URL( "../../dist/sro-mcp.mjs", import.meta.url ) ) ],
	env: { SRO_WATCH_PORT: "7791", ...process.env },
	stderr: "pipe"
} );
const client = new Client( { name: "sro-wave1", version: "0.1.0" } );
await client.connect( transport );

async function call( name, args = {}, quiet = false ) {
	const started = Date.now();
	const result = await client.callTool( { name, arguments: args } );
	const body = result.content.map( c => c.text ).join( "\n" );
	if ( !quiet || result.isError ) {
		console.log(
			`\n=== ${name} ${JSON.stringify( args )} (${Date.now() - started} ms)${
				result.isError ? " ERROR" : ""
			}\n${body}`
		);
	}
	return { ok: !result.isError, body };
}

function level( status ) {
	return Number( /Lv (\d+)/.exec( status )?.[1] ?? 0 );
}

function firstHunt( guide ) {
	// The first area whose route the planner confirmed, else the first area.
	const blocks = guide.split( /\n(?=\d+\. )/ );
	const pick = blocks.find( b => /route ok/.test( b ) ) ?? blocks.find( b => /sro_hunt_start/.test( b ) );
	const m = /center_x=(-?\d+) center_y=(-?\d+) radius=(\d+)/.exec( pick ?? "" );
	return m ? { center_x: Number( m[1] ), center_y: Number( m[2] ), radius: Number( m[3] ) } : undefined;
}

let petLooting = false;

async function huntHere( lv ) {
	const guide = await call( "sro_guide", { topic: "hunt", level: lv } );
	const area = firstHunt( guide.body );
	if ( !area ) throw new Error( "the guide found no hunting area" );
	await call( "sro_hunt_start", { ...area, loot: !petLooting } );
	return area;
}

async function ensurePet() {
	const pet = await call( "sro_pet" );
	if ( /pickup ON/.test( pet.body ) ) return true;
	if ( !/Summon item/.test( pet.body ) ) {
		const shelf = await call( "sro_mall", { action: "pets" } );
		const id = /#(\d+) [^\n]*\[(?:pet silk|SN_TAB_PET_SILK|Pet Silk)[^\]]*\]/i.exec( shelf.body )?.[1] ??
			/#(\d+) [^\n]*(Thỏ|Rabbit|Sóc|Squirrel)/.exec( shelf.body )?.[1];
		if ( !id ) {
			console.log( "No pick-up pet offer found on the shelf." );
			return false;
		}
		const bought = await call( "sro_mall", { action: "buy", offer: Number( id ) } );
		if ( !bought.ok ) return false;
	}
	await call( "sro_hunt_stop", {}, true );
	const summoned = await call( "sro_pet", { action: "summon" } );
	return summoned.ok && /pickup ON/.test( summoned.body );
}

// sro-gear: wear every upgrade the guide finds in the bag.
async function wearUpgrades() {
	const gear = await call( "sro_guide", { topic: "gear" } );
	for ( const m of gear.body.matchAll( /sro_equip slot=(\d+)( to=12)?/g ) ) {
		await call( "sro_equip", { slot: Number( m[1] ), ...(m[2] ? { to: 12 } : {}) } );
	}
}

try {
	const entered = await call( "sro_connect", { create_name: "AI_Pet03" } );
	if ( !entered.ok ) process.exit( 1 );
	await call( "sro_build", { action: "set", build: "bicheon" } );
	await call( "sro_build", { action: "apply" } );
	await wearUpgrades();
	await call( "sro_mall", { action: "balance" } );
	const potions = await call( "sro_restock", { npc: "Herbalist", item: "hp-potion", quantity: 20 } );
	// The trip runs in the background and holds the hunt until it ends (a few minutes from the field).
	for ( let i = 0; potions.ok && i < TRIP_WAITS; i++ ) {
		const w = await call( "sro_wait", { seconds: 45, until: [ "task-done", "task-failed" ] }, true );
		if ( /\[task-(done|failed)\]/.test( w.body ) ) break;
	}
	let lv = level( (await call( "sro_status" )).body );
	if ( lv >= 5 ) petLooting = await ensurePet();
	await huntHere( lv );
	while ( Date.now() < deadline && lv < target ) {
		const w = await call( "sro_wait", { seconds: 45, until: [ "level-up", "death", "hunt-stopped" ] }, true );
		const now = level( w.body );
		if ( /You died/.test( w.body ) ) {
			console.log( "Died: reviving in town." );
			await call( "sro_revive", { where: "town" } );
			await huntHere( lv );
			continue;
		}
		if ( now > lv ) {
			lv = now;
			console.log( `\n*** level ${lv} at ${new Date().toISOString()}` );
			await call( "sro_build", { action: "apply" } );
			if ( lv >= 5 && !petLooting ) {
				petLooting = await ensurePet();
				await huntHere( lv );
			}
		}
		if ( /hunt-stopped|Behaviour: idle/.test( w.body ) && lv < target ) await huntHere( lv );
	}
	await call( "sro_pet" );
	await call( "sro_session_report" );
} finally {
	await call( "sro_disconnect" );
	await client.close();
}
