/*
===========================================================================

walk-map.mjs - make walk-map.json, the walk lengths the area search looks up

	node tools/walk-map.mjs <atlas.json> [--navquery EXE] [--jobs N] [--count]

Run it again when the shard's spawn atlas or the world's navigation data
changes; the result is apps/mcp/walk-map.json, which tools/build.mjs puts
beside the bundle (src/walk-map.ts reads it). The atlas is the file the shard
publishes with a world session (session.huntingGuide.url). It takes the
machine's idle processors for some hours, the short walks first: jobs is the
number of route helpers asked at once (8). A stopped run goes on where it was.

===========================================================================
*/
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serverGameDataRoot } from "../../../scripts/build/world/paths.mjs";

const APP_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), ".." );
const args = process.argv.slice( 2 );
const option = ( name, otherwise ) => args.includes( name ) ? args[args.indexOf( name ) + 1] : otherwise;
const atlas = args[0];
if ( !atlas || atlas.startsWith( "--" ) ) {
	console.error( "usage: node tools/walk-map.mjs <atlas.json> [--navquery EXE] [--jobs N] [--count]" );
	process.exit( 2 );
}
const dir = mkdtempSync( path.join( os.tmpdir(), "walk-map-" ) ), bundle = path.join( dir, "walk-map-main.mjs" );
await build( {
	entryPoints: [ path.join( APP_ROOT, "tools", "walk-map", "main.ts" ) ],
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	outfile: bundle,
	alias: { "@": path.resolve( APP_ROOT, "..", "client-next", "src" ) },
	define: { "import.meta.env": JSON.stringify( { DEV: false, PROD: true, MODE: "production" } ) },
	banner: {
		js: "import { createRequire as __sroRequire } from 'node:module'; const require = __sroRequire(import.meta.url);"
	},
	logLevel: "warning"
} );
// Hours of every processor: anything else on the machine (a game server) goes
// first. The helpers take it over from here.
os.setPriority( os.constants.priority.PRIORITY_LOW );
const exe = process.platform === "win32" ? "sro-navquery.exe" : "sro-navquery";
const ran = spawnSync( process.execPath, [
	bundle,
	path.join( serverGameDataRoot, "textdata" ),
	path.join( serverGameDataRoot, "world-authority" ),
	path.resolve( option( "--navquery", path.join( APP_ROOT, "dist", exe ) ) ),
	path.resolve( atlas ),
	path.join( APP_ROOT, "walk-map.json" ),
	option( "--jobs", "8" ),
	...(args.includes( "--count" ) ? [ "--count" ] : [])
], { stdio: "inherit" } );
rmSync( dir, { recursive: true, force: true } );
process.exit( ran.status ?? 1 );
