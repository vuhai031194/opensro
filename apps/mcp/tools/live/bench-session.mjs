/*
===========================================================================

bench-session.mjs - a model plays a scenario; the numbers come back

Usage:
	SRO_ACCOUNT=... SRO_PASSWORD=... SRO_CHARACTER=... \
	node tools/live/bench-session.mjs "<scenario>" [max turns]

Runs Claude Code headless (`claude -p`) with this MCP as its only tool
server and the play skills installed beside it, gives it the scenario
(for example "Use sro-leveling to reach level 8, then end the session"),
and prints the session record the MCP's sampler saved (metrics.ts):
EXP and gold an hour, deaths, idle minutes, times stuck, tool calls.
Run the same scenario before and after a change to a skill or a tool and
compare the numbers.

SRO_BENCH_MODEL picks the model (default: Claude Code's own default).

===========================================================================
*/
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveLocalWorldRoot } from "../../../../scripts/local/worldRoot.mjs";

const APP_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), "..", ".." );
const scenario = process.argv[2];
const maxTurns = process.argv[3] ?? "200";
if ( !scenario ) {
	console.error( 'usage: node tools/live/bench-session.mjs "<scenario>" [max turns]' );
	process.exit( 2 );
}
for ( const v of [ "SRO_ACCOUNT", "SRO_PASSWORD" ] ) {
	if ( !process.env[v] ) {
		console.error( `${v} is required` );
		process.exit( 2 );
	}
}

// A scratch project: the MCP config and the skills, nothing else.
const work = mkdtempSync( path.join( tmpdir(), "sro-bench-" ) );
const skills = path.join( APP_ROOT, "dist", "skills" );
if ( existsSync( skills ) ) {
	mkdirSync( path.join( work, ".claude" ), { recursive: true } );
	cpSync( skills, path.join( work, ".claude", "skills" ), { recursive: true } );
}
const env = {
	SRO_ACCOUNT: process.env.SRO_ACCOUNT,
	SRO_PASSWORD: process.env.SRO_PASSWORD,
	SRO_LANG: process.env.SRO_LANG ?? "en",
	SRO_WATCH_PORT: process.env.SRO_WATCH_PORT ?? "7792",
	...(process.env.SRO_CHARACTER ? { SRO_CHARACTER: process.env.SRO_CHARACTER } : {}),
	...(process.env.SRO_ORIGIN ? { SRO_ORIGIN: process.env.SRO_ORIGIN } : {})
};
const config = path.join( work, "mcp.json" );
writeFileSync(
	config,
	JSON.stringify( {
		mcpServers: {
			silkroad: { command: process.execPath, args: [ path.join( APP_ROOT, "dist", "sro-mcp.mjs" ) ], env }
		}
	} )
);

const started = new Date();
const args = [
	"-p",
	`${scenario}\n\nYou are being benchmarked: play without asking questions, keep tool calls few, and always end with sro_disconnect.`,
	"--mcp-config",
	config,
	"--strict-mcp-config",
	"--allowedTools",
	"mcp__silkroad__*,Skill",
	"--max-turns",
	maxTurns,
	...(process.env.SRO_BENCH_MODEL ? [ "--model", process.env.SRO_BENCH_MODEL ] : [])
];
console.error( `bench: ${started.toISOString()} in ${work}` );
const run = spawnSync( "claude", args, { cwd: work, stdio: "inherit", shell: process.platform === "win32" } );
console.error(
	`bench: model exited with ${run.status} after ${Math.round( (Date.now() - started.getTime()) / 60000 )} min`
);

// The sampler's record of the session that began after the start.
const data = process.env.SRO_MCP_DATA ??
	path.join( resolveLocalWorldRoot( path.resolve( APP_ROOT, "..", ".." ) ), "mcp" );
const character = process.env.SRO_CHARACTER;
const file = character ? path.join( data, "sessions", `${character.replace( /[^A-Za-z0-9_-]/g, "_" )}.json` ) : "";
if ( file && existsSync( file ) ) {
	const rows = JSON.parse( readFileSync( file, "utf8" ) ).filter( r =>
		Date.parse( r.startedAt ) >= started.getTime() - 60000
	);
	console.log( JSON.stringify( rows, null, 2 ) );
} else {
	console.log( "Set SRO_CHARACTER (and SRO_MCP_DATA if the playbooks live elsewhere) to print the session record." );
}
