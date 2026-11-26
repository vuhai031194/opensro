/*
===========================================================================

grind.mjs - a long unattended run: level up, then learn and use a skill

The playbook keeps the character supplied and alive; a level goal times
the grind. On reaching it the script spends stat points, raises the
sword mastery, learns the first sword skill and hunts with it.

Usage: SRO_ACCOUNT=... SRO_PASSWORD=... node tools/live/grind.mjs [level] [maxMinutes]

===========================================================================
*/
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const targetLevel = Number( process.argv[2] ?? 5 );
const maxMinutes = Number( process.argv[3] ?? 35 );
const transport = new StdioClientTransport( {
	command: process.execPath,
	args: [ fileURLToPath( new URL( "../../dist/sro-mcp.mjs", import.meta.url ) ) ],
	env: { ...process.env },
	stderr: "inherit"
} );
const client = new Client( { name: "sro-grind", version: "0.3.0" } );
await client.connect( transport );

async function call( name, args = {}, quiet = false ) {
	const result = await client.callTool( { name, arguments: args }, undefined, { timeout: 70000 } );
	const body = result.content.map( c => c.text ).join( "\n" );
	if ( !quiet || result.isError ) {
		console.log( `\n=== ${name} ${JSON.stringify( args )}${result.isError ? " ERROR" : ""}\n${body}` );
	}
	return { body, error: !!result.isError };
}

try {
	await call( "sro_connect" );
	await call( "sro_rules_set", {
		rules: [
			{
				name: "restock",
				when: { hp_potions_below: 3, hunting: true },
				do: { action: "restock", npc: "Herbalist", item: "Vigor Recovery Herb", quantity: 10 },
				cooldown_s: 300
			},
			{ name: "revive", when: { dead: true }, do: { action: "revive", where: "town" }, cooldown_s: 30 },
			{
				name: "back to work",
				when: { event: "revived", hunting: false },
				do: { action: "resume_hunt" },
				cooldown_s: 60
			}
		]
	} );
	await call( "sro_autopotion", { hp_below: 55, mp_below: 30 } );
	await call( "sro_goal", { kind: "level", target: targetLevel } );
	await call( "sro_hunt_start", {
		center_x: 6000,
		center_y: 1050,
		radius: 70,
		max_level_above: 3,
		ranks: [ "champion" ]
	} );
	const deadline = Date.now() + maxMinutes * 60000;
	let reached = false;
	while ( Date.now() < deadline && !reached ) {
		const w = await call( "sro_wait", { seconds: 45, until: [ "goal", "death" ] }, true );
		const status = /— Lv (\d+) \| EXP ([\d.]+%)/.exec( w.body );
		const doing = /Behaviour: ([^|]+)/.exec( w.body )?.[1]?.trim();
		const notable = w.body.split( "\n" ).filter( l =>
			/\[(goal|death|level-up|task-done|task-failed|rule|hunt-stopped)\]/.test( l )
		);
		console.log(
			`[${new Date().toLocaleTimeString( "en-GB" )}] Lv ${status?.[1]} ${status?.[2]} | ${doing}${
				notable.length ? `\n  ${notable.join( "\n  " )}` : ""
			}`
		);
		if ( /\[goal\]/.test( w.body ) ) reached = true;
		if ( /\[death\]/.test( w.body ) ) await call( "sro_wait", { seconds: 10 } );
	}
	await call( "sro_hunt_stop" );
	if ( reached ) {
		await call( "sro_raise_stat", { stat: "str", points: 50 } );
		for ( let i = 0; i < targetLevel; i++ ) await call( "sro_train", { mastery: "Bicheon" }, true );
		await call( "sro_train" );
		await call( "sro_train", { skill: 3 } );
		await call( "sro_skills" );
		await call( "sro_hunt_start", { resume: false, center_x: 6000, center_y: 1050, radius: 70, skills: [ 3 ] } );
		for ( let i = 0; i < 2; i++ ) await call( "sro_wait", { seconds: 45 } );
		await call( "sro_hunt_stop" );
	}
	await call( "sro_goal" );
} finally {
	await call( "sro_disconnect" );
	await client.close();
}
