/*
===========================================================================

run-tests.mjs - bundle the unit tests and run them with node:test

The sources import without extensions (as the client does), so the tests
are bundled with esbuild into the app's ignored temp/ first instead of
type-stripped. They need no game server and no game data.

SRO_TEST_CONCURRENCY=1 runs one test file at a time: node starts a process
a core otherwise, and beside live AI players that ran the machine out of
memory (2026-11-29).

===========================================================================
*/
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), ".." );
const TEST_SOURCE = path.join( APP_ROOT, "test" );
const TEST_OUT = path.join( APP_ROOT, "temp", "test" );

const tests = readdirSync( TEST_SOURCE ).filter( f => f.endsWith( ".test.ts" ) );
await build( {
	entryPoints: tests.map( f => path.join( TEST_SOURCE, f ) ),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	outdir: TEST_OUT,
	outExtension: { ".js": ".mjs" },
	packages: "external",
	logLevel: "warning"
} );
const atOnce = process.env.SRO_TEST_CONCURRENCY;
const result = spawnSync( process.execPath, [
	"--test",
	...(atOnce ? [ `--test-concurrency=${Number( atOnce )}` ] : []),
	...tests.map( f => path.join( TEST_OUT, f.replace( /\.ts$/, ".mjs" ) ) )
], {
	stdio: "inherit"
} );
process.exit( result.status ?? 1 );
