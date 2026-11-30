/*
===========================================================================

verify-knowledge.mjs - check the AI's game facts against this shard

Bundles src/knowledge-cli.ts into the app's ignored temp/ and runs it with
the paths their owners give: the server module the local shard is built
from and the shard's game data. The MCP build runs it to write
dist/knowledge-anchors.json; run it by hand to read every verdict:

	node tools/verify-knowledge.mjs            write the anchors, print the facts
	node tools/verify-knowledge.mjs --strict   also fail when a fact is withheld
	node tools/verify-knowledge.mjs --pins     the pins' hashes, to review changes
	node tools/verify-knowledge.mjs --show <name>   one pinned code region

===========================================================================
*/
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serverGameDataRoot } from "../../../scripts/build/world/paths.mjs";

const APP_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), ".." );
const REPOSITORY_ROOT = path.resolve( APP_ROOT, "..", ".." );
const OUT = path.join( APP_ROOT, "temp", "knowledge-cli.mjs" );
const ANCHORS = path.join( process.env.SRO_MCP_DIST ?? path.join( APP_ROOT, "dist" ), "knowledge-anchors.json" );

await build( {
	entryPoints: [ path.join( APP_ROOT, "src", "knowledge-cli.ts" ) ],
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	outfile: OUT,
	packages: "external",
	logLevel: "warning",
	banner: {
		js: "import { createRequire as __sroRequire } from 'node:module'; const require = __sroRequire(import.meta.url);"
	}
} );
mkdirSync( path.dirname( ANCHORS ), { recursive: true } );
const result = spawnSync( process.execPath, [
	OUT,
	"--server",
	path.join( REPOSITORY_ROOT, "apps", "server" ),
	"--textdata",
	path.join( serverGameDataRoot, "textdata" ),
	"--out",
	ANCHORS,
	...process.argv.slice( 2 )
], { stdio: "inherit" } );
process.exit( result.status ?? 1 );
