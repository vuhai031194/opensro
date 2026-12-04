/*
===========================================================================

pack-kit.mjs - one download that lets another player's computer run the MCP

	node tools/pack-kit.mjs [--out DIR] [--same-version]

A player's computer has no checkout, no Go and often no Node. The kit
carries everything the built MCP reads at run time, laid out so the
bundle finds it beside itself ("kit mode" in src/server.ts):

	node/node.exe                 this machine's Node, so nothing to install
	mcp/sro-mcp.mjs               the bundle, plus sro-navquery.exe,
	                              quests.json, knowledge-anchors.json,
	                              walk-map.json, road-map.json
	mcp/game-data/textdata        names, levels, teleports, game facts
	mcp/game-data/world-authority the route planner's movement data
	skills/                       the 25 Agent Skills for Claude
	CHANGELOG.md                  what each release changed
	RELEASE.json                  this release's notes, which the MCP tells
	                              the player once after an update
	data/                         left out: the player's account and
	                              playbooks live there and survive updates

It writes sro-ai-kit-<version>.tar.gz and kit.json (version, file name,
size, SHA-256, the release's notes and the recent history) into DIR,
which the LAN host serves at /ai/ for the installer and for installed
kits looking for updates. Older kits beyond the newest two are removed.

Every release is versioned: the package version must have its section at
the top of CHANGELOG.md (changelog.mjs), whose lines players see as "what
is new". A package version already published in DIR is refused, so changed
code gets a new number; --same-version repacks it on purpose (the same
code with new game data). Build dist first
(tools/build.mjs); the game data is asked of its owner
(scripts/build/world/paths.mjs), never spelled here.

Windows only: the kit ships node.exe and the .exe helpers. The archive
is a plain ustar stream written here (every path in the kit is under 100
bytes), gzip-compressed, so Windows' own tar.exe unpacks it and the game
data goes in straight from its owner's folder without a 740 MB copy.

===========================================================================
*/
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
	copyFileSync,
	cpSync,
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from "node:fs";
import path from "node:path";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createGzip } from "node:zlib";
import { serverGameDataRoot } from "../../../scripts/build/world/paths.mjs";
import { packageVersionOf, releaseNotes } from "./changelog.mjs";

const APP_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), ".." );
const DIST = path.join( APP_ROOT, "dist" );
const STAGE = path.join( APP_ROOT, "temp", "kit", "stage" );
const CHANGELOG = path.join( APP_ROOT, "CHANGELOG.md" );
const DEFAULT_OUT = path.join( APP_ROOT, "temp", "kit", "out" );
const KIT_PREFIX = "sro-ai-kit-";
const KEEP_KITS = 2;
const TAR_BLOCK = 512;
const TAR_NAME_BYTES = 100;

// What the bundle reads beside itself (src/server.ts, tools-knowledge.ts).
const MCP_FILES = [
	"sro-mcp.mjs",
	"sro-navquery.exe",
	"quests.json",
	"knowledge-anchors.json",
	"walk-map.json",
	"road-map.json"
];
const GAME_DATA_DIRS = [ "textdata", "world-authority" ];

/*
================
outDir
================
*/
function outDir() {
	const at = process.argv.indexOf( "--out" );
	return at > 0 && process.argv[at + 1] ? path.resolve( process.argv[at + 1] ) : DEFAULT_OUT;
}

function packageVersion() {
	return JSON.parse( readFileSync( path.join( APP_ROOT, "package.json" ), "utf8" ) ).version;
}

/*
================
version

The package version and the build minute, e.g. 0.5.0-20261130-1400.
Installed kits compare the package version, then the minute (update.ts
isNewer); the installer checks the SHA-256.
================
*/
function version( release ) {
	const now = new Date(), two = n => String( n ).padStart( 2, "0" );
	const stamp = `${now.getFullYear()}${two( now.getMonth() + 1 )}${two( now.getDate() )}-${two( now.getHours() )}${
		two( now.getMinutes() )
	}`;
	return `${release}-${stamp}`;
}

/*
================
checkRelease

The release notes for this package version, and a refusal to publish a
number again: the kit already in DIR must be an older version, or this one
with --same-version.
================
*/
function checkRelease( out, release ) {
	const notes = releaseNotes( readFileSync( CHANGELOG, "utf8" ), release );
	const current = path.join( out, "kit.json" );
	if ( existsSync( current ) && !process.argv.includes( "--same-version" ) ) {
		const published = packageVersionOf( JSON.parse( readFileSync( current, "utf8" ) ).version );
		if ( published === release ) {
			throw new Error(
				`${release} is already published in ${out}: raise "version" in package.json and add its CHANGELOG.md section, or pass --same-version to repack it`
			);
		}
	}
	return notes;
}

/*
================
checkInputs

Refuses a kit that would start without its routes, facts or skills
rather than shipping one that walks blind.
================
*/
function checkInputs() {
	if ( process.platform !== "win32" ) throw new Error( "the kit is Windows-only (node.exe and the .exe helpers)" );
	for ( const file of MCP_FILES ) {
		if ( !existsSync( path.join( DIST, file ) ) ) {
			throw new Error( `dist/${file} is missing: run tools/build.mjs first (with Go on PATH)` );
		}
	}
	const skills = path.join( DIST, "skills" );
	if ( !existsSync( skills ) || !readdirSync( skills ).length ) {
		throw new Error( "dist/skills is empty: build first" );
	}
	for ( const dir of GAME_DATA_DIRS ) {
		if ( !existsSync( path.join( serverGameDataRoot, dir ) ) ) {
			throw new Error( `game data ${dir} is missing under ${serverGameDataRoot}` );
		}
	}
}

/*
================
stage

The small part of the kit, copied; the game data is added straight from
its owner's folder by tar.
================
*/
function stage( kitVersion, notes ) {
	rmSync( STAGE, { recursive: true, force: true } );
	mkdirSync( path.join( STAGE, "node" ), { recursive: true } );
	mkdirSync( path.join( STAGE, "mcp" ), { recursive: true } );
	copyFileSync( process.execPath, path.join( STAGE, "node", "node.exe" ) );
	for ( const file of MCP_FILES ) copyFileSync( path.join( DIST, file ), path.join( STAGE, "mcp", file ) );
	cpSync( path.join( DIST, "skills" ), path.join( STAGE, "skills" ), { recursive: true } );
	copyFileSync( CHANGELOG, path.join( STAGE, "CHANGELOG.md" ) );
	writeFileSync( path.join( STAGE, "RELEASE.json" ), `${JSON.stringify( notes, null, "\t" )}\n` );
	writeFileSync(
		path.join( STAGE, "VERSION.txt" ),
		`Silkroad AI kit ${kitVersion}\r\nNode ${process.version}\r\n`
	);
}

/*
================
kitEntries

Every file of the kit as [name in the archive, file on disk], sorted: the
staged part as it lies, the game data under mcp/game-data/.
================
*/
function kitEntries() {
	const entries = [];
	const walk = ( dir, prefix ) => {
		for ( const item of readdirSync( dir, { withFileTypes: true } ) ) {
			const full = path.join( dir, item.name ), name = prefix ? `${prefix}/${item.name}` : item.name;
			if ( item.isDirectory() ) walk( full, name );
			else if ( item.isFile() ) entries.push( [ name, full ] );
		}
	};
	walk( STAGE, "" );
	for ( const dir of GAME_DATA_DIRS ) walk( path.join( serverGameDataRoot, dir ), `mcp/game-data/${dir}` );
	return entries.sort( ( a, b ) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) );
}

/*
================
tarHeader

One ustar file header: name, mode, size, mtime and the checksum over the
header with its own field read as spaces.
================
*/
function tarHeader( name, size, mtime ) {
	const nameBytes = Buffer.from( name, "utf8" );
	if ( nameBytes.length >= TAR_NAME_BYTES ) throw new Error( `kit path too long for ustar: ${name}` );
	const h = Buffer.alloc( TAR_BLOCK );
	const field = ( offset, length, text ) => h.write( text, offset, length, "ascii" );
	const octal = ( offset, length, value ) =>
		field( offset, length, `${value.toString( 8 ).padStart( length - 1, "0" )}\0` );
	nameBytes.copy( h, 0 );
	octal( 100, 8, 0o644 );
	octal( 108, 8, 0 );
	octal( 116, 8, 0 );
	octal( 124, 12, size );
	octal( 136, 12, Math.floor( mtime / 1000 ) );
	field( 148, 8, "        " );
	field( 156, 1, "0" );
	field( 257, 6, "ustar\0" );
	field( 263, 2, "00" );
	let sum = 0;
	for ( const byte of h ) sum += byte;
	field( 148, 8, `${sum.toString( 8 ).padStart( 6, "0" )}\0 ` );
	return h;
}

async function write( stream, chunk ) {
	if ( !stream.write( chunk ) ) await once( stream, "drain" );
}

/*
================
pack
================
*/
async function pack( file ) {
	const output = createWriteStream( file );
	const gzip = createGzip( { level: 6 } );
	gzip.pipe( output );
	let count = 0;
	for ( const [name, full] of kitEntries() ) {
		const data = readFileSync( full ), info = statSync( full );
		await write( gzip, tarHeader( name, data.length, info.mtimeMs ) );
		await write( gzip, data );
		const pad = (TAR_BLOCK - (data.length % TAR_BLOCK)) % TAR_BLOCK;
		if ( pad ) await write( gzip, Buffer.alloc( pad ) );
		count++;
	}
	await write( gzip, Buffer.alloc( TAR_BLOCK * 2 ) );
	gzip.end();
	await finished( output );
	return count;
}

function sha256( file ) {
	return new Promise( ( resolve, reject ) => {
		const hash = createHash( "sha256" );
		createReadStream( file ).on( "data", chunk => hash.update( chunk ) ).on(
			"end",
			() => resolve( hash.digest( "hex" ) )
		)
			.on( "error", reject );
	} );
}

/*
================
prune

Keeps the newest kits so a download in progress is never cut off by the
next pack.
================
*/
function prune( out, keep ) {
	const kits = readdirSync( out ).filter( f => f.startsWith( KIT_PREFIX ) && f.endsWith( ".tar.gz" ) )
		.map( f => ({ f, t: statSync( path.join( out, f ) ).mtimeMs }) ).sort( ( a, b ) => b.t - a.t );
	for ( const { f } of kits.slice( keep ) ) rmSync( path.join( out, f ), { force: true } );
}

checkInputs();
const out = outDir(), release = packageVersion();
const { release: notes, history } = checkRelease( out, release );
const kitVersion = version( release ), name = `${KIT_PREFIX}${kitVersion}.tar.gz`;
mkdirSync( out, { recursive: true } );
console.error( `pack-kit: staging ${kitVersion}` );
stage( kitVersion, notes );
const partial = path.join( out, `${name}.partial` );
console.error( `pack-kit: packing (game data from ${serverGameDataRoot})` );
const files = await pack( partial );
renameSync( partial, path.join( out, name ) );
const size = statSync( path.join( out, name ) ).size;
const kit = {
	version: kitVersion,
	file: name,
	size,
	sha256: await sha256( path.join( out, name ) ),
	node: process.version,
	built: new Date().toISOString(),
	release,
	date: notes.date,
	notes: notes.notes,
	history
};
writeFileSync( path.join( out, "kit.json.tmp" ), `${JSON.stringify( kit, null, "\t" )}\n` );
renameSync( path.join( out, "kit.json.tmp" ), path.join( out, "kit.json" ) );
prune( out, KEEP_KITS );
rmSync( STAGE, { recursive: true, force: true } );
console.error( `pack-kit: ${name}, ${files} files, ${(size / 1048576).toFixed( 0 )} MB, sha256 ${kit.sha256}` );
