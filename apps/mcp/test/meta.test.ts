/*
===========================================================================

meta.test.ts - session numbers, the lessons notebook and the skill pack.
No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { perHour, totalExperience } from "../src/metrics";
import { addNote, noteLines } from "../src/tools-meta";
import { skillText, type PackedSkill } from "../src/prompts";
// @ts-expect-error: plain JavaScript build helper
import { bundleSkills, lintSkills, loadSkills, parseFrontmatter, registeredTools } from "../tools/skillpack.mjs";

test("Total EXP adds every finished level to the progress", () => {
	const need = ( l: number ) => ({ 1: 100, 2: 200, 3: 400 } as Record<number, number>)[l];
	assert.equal( totalExperience( 1, 50, need ), 50 );
	assert.equal( totalExperience( 3, 10, need ), 310 );
	assert.equal( totalExperience( 5, 0, need ), undefined );
	assert.equal( perHour( 300, 30 ), 600 );
	assert.equal( perHour( 300, 0.5 ), 0 );
});

test("Notes fold exact repeats, keep the newest and show their age", () => {
	const t0 = Date.parse( "2026-11-01T00:00:00Z" );
	let notes = addNote( [], "Stuck at the west gate", "stuck", { x: 6295.4, y: 1138.2 }, t0 );
	notes = addNote( notes, "stuck at the WEST gate", "stuck", undefined, t0 + 1000 );
	assert.equal( notes.length, 1 );
	assert.equal( notes[0].id, 2 );
	for ( let i = 0; i < 40; i++ ) notes = addNote( notes, `lesson ${i}`, "other", undefined, t0 );
	assert.equal( notes.length, 30 );
	const lines = noteLines( [ addNote( [], "Old lesson", "hunt", { x: 1, y: 2 }, t0 )[0] ], t0 + 8 * 86400000 );
	assert.match( lines[0], /8 days old/ );
});

test("Frontmatter reads scalars, lists and one nested block", () => {
	const { meta, body } = parseFrontmatter(
		"---\nname: sro-x\ntools: [sro_status, sro_wait]\nargs:\n  to_level: Level to reach\nwave: 1\n---\n# Body\n"
	);
	assert.equal( meta.name, "sro-x" );
	assert.deepEqual( meta.tools, [ "sro_status", "sro_wait" ] );
	assert.deepEqual( meta.args, { to_level: "Level to reach" } );
	assert.equal( body, "# Body" );
});

test("The shipped skill pack lints clean against the registered tools", () => {
	const root = path.resolve( process.cwd(), "skills" );
	const skills = loadSkills( root );
	const problems = lintSkills( skills, registeredTools( path.resolve( process.cwd(), "src" ) ), process.cwd() );
	assert.deepEqual( problems, [] );
	for ( const s of bundleSkills( skills ) as PackedSkill[] ) {
		assert.ok( skillText( s, {} ).includes( s.body ) );
	}
});

test("Lint names missing fields, unknown tools and unknown skills", () => {
	const problems = lintSkills(
		[ {
			folder: "sro-a",
			meta: { name: "sro-a", tools: [ "sro_nope" ] },
			body: "see sro-b and sro_status",
			roles: {}
		} ],
		new Set( [ "sro_status" ] )
	);
	assert.ok( problems.some( ( p: string ) => p.includes( 'missing "description"' ) ) );
	assert.ok( problems.some( ( p: string ) => p.includes( "sro_nope" ) ) );
	assert.ok( problems.some( ( p: string ) => p.includes( "sro-b" ) ) );
});

test("A prompt carries its arguments and the build's role module", () => {
	const skill: PackedSkill = {
		name: "sro-x",
		title: "X",
		description: "d",
		version: "0.1.0",
		wave: 1,
		priority: "P0",
		stages: [],
		roles: "all",
		tools: [],
		args: { to_level: "Level" },
		body: "BODY",
		modules: { bicheon: "MELEE NOTES" }
	};
	const text = skillText( skill, { to_level: "10", build: "bicheon" } );
	assert.match( text, /to_level = 10/ );
	assert.match( text, /MELEE NOTES/ );
	assert.match( skillText( skill, {} ), /Role modules exist for: bicheon/ );
});
