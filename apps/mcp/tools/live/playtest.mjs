/*
===========================================================================

playtest.mjs - several AI players play at once and report what goes wrong

Usage:
	node tools/live/playtest.mjs <roster.json> [hours] [session minutes]

Each roster entry is one AI player: an account, a character, a build and
a focus (the skills it should lean on). Every player runs Claude Code
headless (`claude -p`) with this MCP as its only tool server and the play
skills installed beside it, session after session until the hours run
out, so fixes land as each new session starts.

While playing, a player writes one line per finding:

	REPORT bug: <what it did, what happened, what it expected>
	REPORT skill: <skill>: <what the skill text got wrong or left out>

This script picks those lines out of the model's stream as they appear and
appends them to <out>/reports.jsonl (and bugs.jsonl / skills.jsonl), one
JSON object a line, for the sessions that fix bugs and improve skills to
watch. Each player's raw stream is kept beside them.

Every session runs from its own copy of dist/, taken when the session
starts, so rebuilding dist/ while players run is safe: a rebuild reaches a
player at its next session.

The roster holds passwords, so it lives outside the repository (the
default output folder, <repo>/temp/playtest, is ignored by git):

	[ { "id": "p1", "account": "...", "password": "...", "character": "AI_Pet03",
	    "build": "bicheon", "focus": "...", "watchPort": 7792,
	    "create": true, "createWeapon": "sword", "createArmour": "heavy" } ]

"create" makes a missing character with that name, the weapon and armour
given (sro_connect create_weapon / create_armour) and the build set.
"goal" adds a line to the player's brief; "buildSaved" says its build is
already in the MCP's store and is not to be set again.
"env" adds variables to that player's MCP, e.g. { "SRO_MCP_NAV_DEBUG": "1" }.
The MCP runs through stderr-to-file.mjs, so its own stderr (traces such
as that one) lands beside the session's stream as session-<n>.mcp.err.

SRO_PLAYTEST_MODEL picks the players' model (default sonnet);
SRO_PLAYTEST_OUT the output folder; SRO_PLAYTEST_MAX_TURNS a session's
turn limit (default 400).

===========================================================================
*/
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), "..", ".." );
const REPO_ROOT = path.resolve( APP_ROOT, "..", ".." );
const DIST = process.env.SRO_PLAYTEST_DIST ?? path.join( APP_ROOT, "dist" );

const rosterFile = process.argv[2];
const hours = Number( process.argv[3] ?? 2 );
const sessionMinutes = Number( process.argv[4] ?? 40 );
if ( !rosterFile ) {
	console.error( "usage: node tools/live/playtest.mjs <roster.json> [hours] [session minutes]" );
	process.exit( 2 );
}
const MODEL = process.env.SRO_PLAYTEST_MODEL ?? "sonnet";
const MAX_TURNS = process.env.SRO_PLAYTEST_MAX_TURNS ?? "400";
const OUT = path.resolve( process.env.SRO_PLAYTEST_OUT ?? path.join( REPO_ROOT, "temp", "playtest" ) );
// A session that overruns its minutes by this much is stopped (it may have lost track of time).
const OVERRUN_MS = 10 * 60000;
// A dist file younger than this may still be mid-build: wait before copying it.
const SETTLE_MS = 60000;
// Pause between a player's sessions, so a crash loop cannot spin.
const BETWEEN_SESSIONS_MS = 20000;
const REPORT_LINE = /^\s*(?:[-*]\s*)?\**REPORT\s+(bug|skill)\**\s*[:\-–]\s*(.+?)\s*$/i;

const roster = JSON.parse( readFileSync( rosterFile, "utf8" ) );
const endAt = Date.now() + hours * 3600000;
mkdirSync( OUT, { recursive: true } );

// ============================================================================

/*
================
log
================
*/
function log( line ) {
	const stamped = `${new Date().toISOString().slice( 11, 19 )} ${line}`;
	console.log( stamped );
	appendFileSync( path.join( OUT, "playtest.log" ), `${stamped}\n` );
}

/*
================
snapshotDist

A copy of dist/ named by the bundle's build time, reused while the build
is unchanged. Waits while the bundle is younger than SETTLE_MS.
================
*/
async function snapshotDist() {
	const bundle = path.join( DIST, "sro-mcp.mjs" );
	for ( ;; ) {
		const age = Date.now() - statSync( bundle ).mtimeMs;
		if ( age >= SETTLE_MS ) break;
		await new Promise( done => setTimeout( done, SETTLE_MS - age ) );
	}
	const build = Math.round( statSync( bundle ).mtimeMs ).toString( 36 );
	const target = path.join( OUT, "dist", build );
	if ( !existsSync( path.join( target, "sro-mcp.mjs" ) ) ) {
		cpSync( DIST, target, { recursive: true } );
		log( `dist snapshot ${build}` );
	}
	return { build, root: target };
}

/*
================
playerPrompt
================
*/
function playerPrompt( player, session ) {
	const mates = roster.filter( p => p.id !== player.id ).map( p => `${p.character} (${p.build})` ).join( ", " );
	return [
		`You are ${player.character}, one of ${roster.length} AI players in a playtest of the Silkroad MCP on a local test server.`,
		`Your build: ${player.build}. Your focus this session: ${player.focus}`,
		`The other AI players on the server are ${mates}. They are AIs like you, owned by the same person; treat them as friendly.`,
		...(player.goal ? [ player.goal ] : []),
		`This is session ${session}. Play for about ${sessionMinutes} minutes of real time, the way the sro-* skills say (start with sro-play; enter with sro_connect${
			player.create ?
				`; if the account has no character yet, create_name=${player.character}${
					player.createWeapon ? ` create_weapon=${player.createWeapon}` : ""
				}${
					player.createArmour ?
						` create_armour=${player.createArmour}` :
						""
				}${player.buildSaved ? "" : `, then sro_build action=set build=${player.build}`}` :
				""
		}). Play to make the character stronger, not to test tools one by one.`,
		"",
		"The point of the playtest is to find what is broken or slow. Whenever you meet one, write it on a line of its own, exactly like this, then carry on playing (work around it; never wait for a fix):",
		"REPORT bug: <tool or behaviour> - what you did, what happened (quote the tool output), what you expected; where and when",
		"REPORT skill: <skill name> - what its text got wrong, left out or made slow for this situation, and what it should say instead",
		"A bug is the game, the MCP or the runtime misbehaving: an error, a wrong answer, a refusal that should not happen, getting stuck, a tool that is slow or unclear. A skill finding is advice in a sro-* skill that was wrong, missing or wasteful here. Keep each REPORT on one line, report each issue once, and include the evidence.",
		"",
		"Do not ask questions; nobody will answer. Keep tool calls few (sro_wait 45 s while hunting). End the session with sro_session_report, then sro_disconnect."
	].join( "\n" );
}

/*
================
recordReport
================
*/
const seen = new Set();
function recordReport( player, session, kind, text ) {
	const key = `${player.id}|${kind}|${text}`;
	if ( seen.has( key ) ) return;
	seen.add( key );
	const row = { at: new Date().toISOString(), player: player.id, character: player.character, session, kind, text };
	const line = `${JSON.stringify( row )}\n`;
	appendFileSync( path.join( OUT, "reports.jsonl" ), line );
	appendFileSync( path.join( OUT, kind === "bug" ? "bugs.jsonl" : "skills.jsonl" ), line );
	log( `REPORT ${kind} ${player.character}: ${text}` );
}

/*
================
killTree

claude.cmd starts node under cmd.exe: only a tree kill reaches the MCP.
================
*/
function killTree( child ) {
	if ( process.platform === "win32" ) spawnSync( "taskkill", [ "/PID", String( child.pid ), "/T", "/F" ] );
	else child.kill( "SIGTERM" );
}

/*
================
runSession

One `claude -p` session for a player; resolves when the model exits or the
session overruns.
================
*/
function runSession( player, session, dist ) {
	const home = path.join( OUT, "players", player.id );
	const skills = path.join( home, ".claude", "skills" );
	rmSync( skills, { recursive: true, force: true } );
	mkdirSync( path.dirname( skills ), { recursive: true } );
	cpSync( path.join( dist.root, "skills" ), skills, { recursive: true } );
	const config = path.join( home, "mcp.json" );
	writeFileSync(
		config,
		JSON.stringify( {
			mcpServers: {
				silkroad: {
					command: process.execPath,
					args: [
						path.join( APP_ROOT, "tools", "live", "stderr-to-file.mjs" ),
						path.join( home, `session-${session}.mcp.err` ),
						path.join( dist.root, "sro-mcp.mjs" )
					],
					env: {
						SRO_ACCOUNT: player.account,
						SRO_PASSWORD: player.password,
						SRO_CHARACTER: player.character,
						SRO_LANG: player.lang ?? "vi",
						SRO_WATCH_PORT: String( player.watchPort ),
						...player.env
					}
				}
			}
		} )
	);
	const args = [
		"-p",
		"--output-format",
		"stream-json",
		"--verbose",
		"--mcp-config",
		config,
		"--strict-mcp-config",
		"--allowedTools",
		"mcp__silkroad__*,Skill",
		// A player reads chat from other people: it gets the game and nothing
		// else, with none of the owner's own settings, hooks or allow rules.
		// Of the built-in tools only these two exist for it: no files (the
		// rosters hold passwords), no messages to other sessions, no pages.
		"--tools",
		"Skill,ToolSearch",
		"--setting-sources",
		"project",
		"--max-turns",
		MAX_TURNS,
		"--model",
		MODEL
	];
	const raw = path.join( home, `session-${session}.jsonl` );
	log( `${player.character}: session ${session} starts (dist ${dist.build}, model ${MODEL})` );
	return new Promise( resolve => {
		// The prompt goes through stdin: cmd.exe would mangle its quotes and newlines.
		const child = spawn( "claude", args, { cwd: home, shell: process.platform === "win32" } );
		child.stdin.end( playerPrompt( player, session ) );
		const timer = setTimeout( () => {
			log( `${player.character}: session ${session} overran; stopping it` );
			killTree( child );
		}, sessionMinutes * 60000 + OVERRUN_MS );
		let pending = "";
		child.stdout.on( "data", chunk => {
			appendFileSync( raw, chunk );
			pending += chunk.toString( "utf8" );
			const lines = pending.split( "\n" );
			pending = lines.pop() ?? "";
			for ( const line of lines ) readEvent( player, session, line );
		} );
		child.stderr.on( "data", chunk => appendFileSync( path.join( home, `session-${session}.err` ), chunk ) );
		child.on( "close", code => {
			clearTimeout( timer );
			log( `${player.character}: session ${session} ended (exit ${code})` );
			resolve();
		} );
	} );
}

/*
================
readEvent

One stream-json line: REPORT lines from the model's text; the cost and
turns from the closing result.
================
*/
function readEvent( player, session, line ) {
	let event;
	try {
		event = JSON.parse( line );
	} catch {
		return;
	}
	if ( event.type === "assistant" ) {
		for ( const block of event.message?.content ?? [] ) {
			if ( block.type !== "text" ) continue;
			for ( const textLine of block.text.split( "\n" ) ) {
				const m = REPORT_LINE.exec( textLine );
				if ( m ) recordReport( player, session, m[1].toLowerCase(), m[2] );
			}
		}
	} else if ( event.type === "result" ) {
		const row = {
			at: new Date().toISOString(),
			player: player.id,
			character: player.character,
			session,
			subtype: event.subtype,
			turns: event.num_turns,
			costUsd: event.total_cost_usd,
			minutes: Math.round( (event.duration_ms ?? 0) / 60000 )
		};
		appendFileSync( path.join( OUT, "sessions.jsonl" ), `${JSON.stringify( row )}\n` );
	}
}

/*
================
playLoop
================
*/
async function playLoop( player ) {
	for ( let session = 1; Date.now() < endAt; session++ ) {
		const dist = await snapshotDist();
		await runSession( player, session, dist );
		await new Promise( done => setTimeout( done, BETWEEN_SESSIONS_MS ) );
	}
	log( `${player.character}: done` );
}

log( `playtest: ${roster.length} players for ${hours} h, ${sessionMinutes} min sessions, out ${OUT}` );
await Promise.all( roster.map( ( player, i ) =>
	// Stagger the logins so the players do not all hit the Agent at once.
	new Promise( done => setTimeout( done, i * 15000 ) ).then( () => playLoop( player ) )
) );
log( "playtest: finished" );
