/*
===========================================================================

build.mjs - bundle Silkroad MCP and build its route helper

The MCP compiles the client simulation straight from apps/client-next
through the client's own "@/" alias, so a client change and the MCP are
always built from the same tree. The route helper is Go inside the server
module (it needs the server's internal movement packages) and is built
from apps/server with the repository's shared Go cache flags.

Where things live is asked of the repository's owners, never spelled
here: the server game-data projection (scripts/build/world/paths.mjs)
and the local world (scripts/local/worldRoot.mjs), whose mcp/ folder
keeps the AI players' playbooks next to the characters they belong to.

===========================================================================
*/
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serverGameDataRoot } from "../../../scripts/build/world/paths.mjs";
import { sharedCacheEnvironment } from "../../../scripts/lib/goEnvironment.mjs";
import { resolveLocalWorldRoot } from "../../../scripts/local/worldRoot.mjs";

const APP_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), ".." );
const REPOSITORY_ROOT = path.resolve( APP_ROOT, "..", ".." );
const CLIENT_SOURCE = path.join( REPOSITORY_ROOT, "apps", "client-next", "src" );
const SERVER_ROOT = path.join( REPOSITORY_ROOT, "apps", "server" );
const DIST = path.join( APP_ROOT, "dist" );
const NAVQUERY = process.platform === "win32" ? "sro-navquery.exe" : "sro-navquery";

/*
================
bundle
================
*/
async function bundle() {
	await build( {
		entryPoints: [ path.join( APP_ROOT, "src", "server.ts" ) ],
		bundle: true,
		platform: "node",
		format: "esm",
		target: "node22",
		outfile: path.join( DIST, "sro-mcp.mjs" ),
		alias: { "@": CLIENT_SOURCE },
		define: {
			"import.meta.env": JSON.stringify( { DEV: false, PROD: true, MODE: "production" } ),
			SRO_MCP_GAME_DATA: JSON.stringify( serverGameDataRoot ),
			SRO_MCP_STATE: JSON.stringify( path.join( resolveLocalWorldRoot( REPOSITORY_ROOT ), "mcp" ) ),
			SRO_MCP_NAVQUERY: JSON.stringify( NAVQUERY )
		},
		banner: {
			js: "import { createRequire as __sroRequire } from 'node:module'; const require = __sroRequire(import.meta.url);"
		},
		sourcemap: "linked",
		logLevel: "warning"
	} );
	console.error( `built ${path.relative( REPOSITORY_ROOT, path.join( DIST, "sro-mcp.mjs" ) )}` );
}

/*
================
buildNavquery

Without Go the MCP still runs: walking falls back to blind steps.
================
*/
function buildNavquery() {
	const result = spawnSync( "go", [ "build", "-o", path.join( DIST, NAVQUERY ), "./cmd/tools/sro-navquery" ], {
		cwd: SERVER_ROOT,
		env: sharedCacheEnvironment(),
		stdio: "inherit"
	} );
	if ( result.status !== 0 ) {
		console.error( "sro-navquery build failed: walking will be blind" );
		return;
	}
	console.error( `built ${path.relative( REPOSITORY_ROOT, path.join( DIST, NAVQUERY ) )}` );
}

await bundle();
buildNavquery();
