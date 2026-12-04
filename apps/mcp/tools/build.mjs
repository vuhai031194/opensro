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
import { copyFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serverGameDataRoot } from "../../../scripts/build/world/paths.mjs";
import { sharedCacheEnvironment } from "../../../scripts/lib/goEnvironment.mjs";
import { resolveLocalWorldRoot } from "../../../scripts/local/worldRoot.mjs";
import { bundleSkills, lintSkills, loadSkills, registeredTools } from "./skillpack.mjs";

const APP_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), ".." );
const REPOSITORY_ROOT = path.resolve( APP_ROOT, "..", ".." );
const CLIENT_SOURCE = path.join( REPOSITORY_ROOT, "apps", "client-next", "src" );
const SERVER_ROOT = path.join( REPOSITORY_ROOT, "apps", "server" );
// SRO_MCP_DIST builds elsewhere: a test run must not replace the build another
// session is playing from.
const DIST = process.env.SRO_MCP_DIST ?? path.join( APP_ROOT, "dist" );
const NAVQUERY = process.platform === "win32" ? "sro-navquery.exe" : "sro-navquery";
const QUESTDUMP = process.platform === "win32" ? "sro-questdump.exe" : "sro-questdump";
const QUESTS = "quests.json";

/*
================
bundle
================
*/
async function bundle() {
	// The play skills ride inside the bundle as data (prompts.ts); a pack
	// that does not lint clean stops the build.
	const skills = loadSkills( path.join( APP_ROOT, "skills" ) );
	const problems = lintSkills( skills, registeredTools( path.join( APP_ROOT, "src" ) ), APP_ROOT );
	if ( problems.length ) throw new Error( `skill lint: ${problems.join( "; " )}` );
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
			SRO_MCP_NAVQUERY: JSON.stringify( NAVQUERY ),
			SRO_MCP_QUESTS: JSON.stringify( QUESTS ),
			SRO_MCP_SKILLS: JSON.stringify( bundleSkills( skills ) ),
			// The one version number: package.json, whose CHANGELOG.md section pack-kit requires.
			SRO_MCP_VERSION: JSON.stringify(
				JSON.parse( readFileSync( path.join( APP_ROOT, "package.json" ), "utf8" ) ).version
			)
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

/*
================
dumpQuests

The quests the shard runs (sro-questdump loads the server's own quest
definitions) into dist/quests.json for sro_quest and sro_guide. The
definitions load the way this branch's shard runs them: on VSRO data
(LOCAL VSRO PATCH, SRO_VSRO_BASE=1) an incomplete quest is dropped.
Without Go or data the MCP runs with no quest catalogue.
================
*/
function dumpQuests() {
	const exe = path.join( DIST, QUESTDUMP );
	const built = spawnSync( "go", [ "build", "-o", exe, "./cmd/tools/sro-questdump" ], {
		cwd: SERVER_ROOT,
		env: sharedCacheEnvironment(),
		stdio: "inherit"
	} );
	if ( built.status !== 0 ) {
		console.error( "sro-questdump build failed: no quest catalogue" );
		return;
	}
	const ran = spawnSync( exe, [
		"-textdata",
		path.join( serverGameDataRoot, "textdata" ),
		"-out",
		path.join( DIST, QUESTS )
	], {
		env: { ...process.env, SRO_VSRO_BASE: process.env.SRO_VSRO_BASE ?? "1" },
		stdio: [ "ignore", "ignore", "pipe" ],
		encoding: "utf8"
	} );
	const summary = (ran.stderr ?? "").split( /\r?\n/ ).find( line => line.startsWith( "sro-questdump" ) );
	console.error(
		ran.status === 0 ? summary ?? "sro-questdump: done" : `sro-questdump failed: ${summary ?? ran.status}`
	);
}

await bundle();
// The walk lengths the area search looks up (tools/walk-map.mjs makes them).
copyFileSync( path.join( APP_ROOT, "walk-map.json" ), path.join( DIST, "walk-map.json" ) );
// The long ways a walk goes by (the server tool sro-roadmap makes them).
copyFileSync( path.join( APP_ROOT, "road-map.json" ), path.join( DIST, "road-map.json" ) );
buildNavquery();
dumpQuests();
// The game facts' server anchors, read from the source the shard is built from (dist/knowledge-anchors.json).
spawnSync( process.execPath, [ path.join( APP_ROOT, "tools", "verify-knowledge.mjs" ) ], { stdio: "inherit" } );
// The Agent Skill folders for Claude (dist/skills).
spawnSync( process.execPath, [ path.join( APP_ROOT, "tools", "build-skills.mjs" ) ], { stdio: "inherit" } );
