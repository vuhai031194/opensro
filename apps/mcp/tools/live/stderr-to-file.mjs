/*
===========================================================================

stderr-to-file.mjs - run the MCP with its stderr appended to a file

Usage:
	node tools/live/stderr-to-file.mjs <log file> <bundle> [args...]

Claude Code keeps only the tool calls of an MCP it starts, not the
server's own stderr, so traces such as SRO_MCP_NAV_DEBUG would be lost in
a headless playtest. playtest.mjs starts the MCP through this wrapper:
stdin and stdout (the MCP's JSON-RPC) pass straight through, stderr goes
to the log file, and the exit code is handed back.

===========================================================================
*/
import { spawn } from "node:child_process";
import { openSync } from "node:fs";

const [logFile, bundle, ...rest] = process.argv.slice( 2 );
if ( !logFile || !bundle ) {
	console.error( "usage: node tools/live/stderr-to-file.mjs <log file> <bundle> [args...]" );
	process.exit( 2 );
}
const child = spawn( process.execPath, [ bundle, ...rest ], {
	stdio: [ "inherit", "inherit", openSync( logFile, "a" ) ]
} );
child.on( "exit", ( code, signal ) => process.exit( code ?? (signal ? 1 : 0) ) );
