/*
===========================================================================

party-check.mjs - two AI characters form a party and travel together

A (level 5 or more: the game's rule for forming a party) invites B; B
accepts and follows A while A walks; both leave the party and log out.

Usage: SRO_ACCOUNT, SRO_PASSWORD (A) and SRO_ACCOUNT_B, SRO_PASSWORD_B (B) set,
       node tools/live/party-check.mjs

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
		env: { ...process.env, SRO_WATCH_PORT: "0", ...env },
		stderr: "ignore"
	} );
	const client = new Client( { name: `sro-${tag}`, version: "0.3.0" } );
	await client.connect( transport );
	const call = async ( name, args = {} ) => {
		const result = await client.callTool( { name, arguments: args }, undefined, { timeout: 70000 } );
		const body = result.content.map( c => c.text ).join( "\n" );
		console.log( `\n=== ${tag}: ${name} ${JSON.stringify( args )}${result.isError ? " ERROR" : ""}\n${body}` );
		return body;
	};
	call.close = () => client.close();
	return call;
}

const where = body => {
	const m = /Position \(([-\d]+), ([-\d]+)\)/.exec( body );
	return m ? { x: Number( m[1] ), y: Number( m[2] ) } : null;
};

const nameOf = body => /^(\S+) — Lv/m.exec( body )?.[1] ?? "";

const a = await player( "A", { SRO_ACCOUNT: need( "SRO_ACCOUNT" ), SRO_PASSWORD: need( "SRO_PASSWORD" ) } );
const b = await player( "B", { SRO_ACCOUNT: need( "SRO_ACCOUNT_B" ), SRO_PASSWORD: need( "SRO_PASSWORD_B" ) } );
try {
	const aEntry = await a( "sro_connect" ), bEntry = await b( "sro_connect" );
	const aAt = where( aEntry ), aName = nameOf( aEntry ), bName = nameOf( bEntry );
	for ( let i = 0; i < 8; i++ ) {
		const r = await b( "sro_move", { x: aAt.x + 3, y: aAt.y, timeout_seconds: 50 } );
		if ( /Arrived/.test( r ) ) break;
	}
	await a( "sro_party", { action: "invite", name: bName } );
	await b( "sro_wait", { seconds: 4 } );
	await b( "sro_party" );
	await b( "sro_party", { action: "accept" } );
	await a( "sro_wait", { seconds: 3 } );
	await a( "sro_party" );
	await b( "sro_follow", { name: aName, distance: 4 } );
	await a( "sro_move", { dx: -40, dy: 0, timeout_seconds: 40 } );
	await b( "sro_wait", { seconds: 6 } );
	const aEnd = where( await a( "sro_status" ) ), bEnd = where( await b( "sro_status" ) );
	console.log(
		`\nA at ${JSON.stringify( aEnd )}, B at ${JSON.stringify( bEnd )}, gap ${
			Math.hypot( aEnd.x - bEnd.x, aEnd.y - bEnd.y ).toFixed( 1 )
		} units`
	);
	await b( "sro_party", { action: "leave" } );
} finally {
	await a( "sro_disconnect" );
	await b( "sro_disconnect" );
	await a.close();
	await b.close();
}
process.exit( 0 );
