/*
===========================================================================

build-skills.mjs - lint the play skills and write the Agent Skill folders

	node tools/build-skills.mjs                 lint, then write dist/skills
	node tools/build-skills.mjs --check         lint only (exit 1 on problems)
	node tools/build-skills.mjs --install DIR   also copy the folders into DIR
	                                            (e.g. <project>/.claude/skills)

The MCP prompts need no step here: build.mjs bundles the same skills into
the server.

===========================================================================
*/
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { claudeSkill, lintSkills, loadSkills, registeredTools } from "./skillpack.mjs";

const APP_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), ".." );
const SKILLS = path.join( APP_ROOT, "skills" );
const OUT = path.join( process.env.SRO_MCP_DIST ?? path.join( APP_ROOT, "dist" ), "skills" );

const args = process.argv.slice( 2 );
const skills = loadSkills( SKILLS );
const problems = lintSkills( skills, registeredTools( path.join( APP_ROOT, "src" ) ), APP_ROOT );
if ( problems.length ) {
	for ( const p of problems ) console.error( `skill lint: ${p}` );
	process.exit( 1 );
}
console.error( `skills: ${skills.length} clean` );
if ( args.includes( "--check" ) ) process.exit( 0 );

rmSync( OUT, { recursive: true, force: true } );
for ( const s of skills ) {
	const dir = path.join( OUT, s.meta.name );
	mkdirSync( dir, { recursive: true } );
	writeFileSync( path.join( dir, "SKILL.md" ), claudeSkill( s ) );
	if ( Object.keys( s.roles ).length ) {
		mkdirSync( path.join( dir, "roles" ), { recursive: true } );
		for ( const [role, text] of Object.entries( s.roles ) ) {
			writeFileSync( path.join( dir, "roles", `${role}.md` ), `${text}\n` );
		}
	}
}
console.error( `wrote ${skills.length} Agent Skill folders to ${path.relative( process.cwd(), OUT )}` );

const at = args.indexOf( "--install" );
if ( at >= 0 ) {
	const target = args[at + 1];
	if ( !target ) {
		console.error( "--install needs a directory" );
		process.exit( 1 );
	}
	for ( const s of skills ) {
		const dest = path.join( target, s.meta.name );
		rmSync( dest, { recursive: true, force: true } );
		cpSync( path.join( OUT, s.meta.name ), dest, { recursive: true } );
	}
	console.error( `installed ${skills.length} skills into ${target}` );
}
