/*
===========================================================================

skillpack.mjs - the AI's play skills: one source, two forms

A skill is a playbook the model follows: when to use it, the decision
rules, the steps, what to do when things go wrong. It is written once
under apps/mcp/skills/<name>/SKILL.md (plus optional roles/<build>.md
modules) and shipped two ways:

	- an Agent Skill folder for Claude (dist/skills/<name>/SKILL.md with
	  only the frontmatter Agent Skills read: name and description);
	- MCP prompts and resources inside the server, for every MCP client
	  and model (the bundle carries the parsed skills, see build.mjs).

The frontmatter is a small YAML subset: `key: value`, `key: [a, b]`, and
one level of `key:` followed by indented `name: text` lines.

Lint rules (lintSkills): a name is sro-<kebab> and matches its folder;
description, version, wave, priority, stages, roles and benchmark are
set; every tool named in `tools` is registered by the server; every
sro-<skill> mentioned in a body exists.

===========================================================================
*/
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const REQUIRED = [ "name", "description", "version", "wave", "priority", "stages", "roles", "tools", "benchmark" ];
const DESCRIPTION_MAX = 1024;

/*
================
parseFrontmatter
================
*/
export function parseFrontmatter( source ) {
	const text = source.replace( /^﻿/, "" ).replace( /\r\n/g, "\n" );
	const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec( text );
	if ( !match ) throw new Error( "missing --- frontmatter ---" );
	const meta = {};
	let block = null;
	for ( const line of match[1].split( "\n" ) ) {
		if ( !line.trim() || line.trim().startsWith( "#" ) ) continue;
		const nested = /^\s+([A-Za-z0-9_]+):\s*(.*)$/.exec( line );
		if ( nested && block ) {
			meta[block][nested[1]] = unquote( nested[2] );
			continue;
		}
		const top = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec( line );
		if ( !top ) throw new Error( `cannot read frontmatter line: ${line}` );
		const [, key, raw] = top;
		if ( raw === "" ) {
			meta[key] = {};
			block = key;
			continue;
		}
		block = null;
		meta[key] = raw.startsWith( "[" ) && raw.endsWith( "]" ) ?
			raw.slice( 1, -1 ).split( "," ).map( s => unquote( s.trim() ) ).filter( Boolean ) :
			unquote( raw );
	}
	return { meta, body: match[2].trim() };
}

function unquote( value ) {
	const v = value.trim();
	if ( v.length >= 2 && (v[0] === '"' && v.at( -1 ) === '"' || v[0] === "'" && v.at( -1 ) === "'") ) {
		return v.slice( 1, -1 );
	}
	return v;
}

/*
================
loadSkills

Every skills/<name>/SKILL.md with its role modules, in name order.
================
*/
export function loadSkills( root ) {
	if ( !existsSync( root ) ) return [];
	const skills = [];
	for (
		const dir of readdirSync( root, { withFileTypes: true } ).filter( d => d.isDirectory() ).map( d => d.name )
			.sort()
	) {
		const file = path.join( root, dir, "SKILL.md" );
		if ( !existsSync( file ) ) continue;
		const { meta, body } = parseFrontmatter( readFileSync( file, "utf8" ) );
		const roles = {};
		const rolesDir = path.join( root, dir, "roles" );
		if ( existsSync( rolesDir ) ) {
			for ( const f of readdirSync( rolesDir ).filter( f => f.endsWith( ".md" ) ).sort() ) {
				roles[f.replace( /\.md$/, "" )] = readFileSync( path.join( rolesDir, f ), "utf8" ).replace(
					/\r\n/g,
					"\n"
				).trim();
			}
		}
		skills.push( { folder: dir, meta, body, roles } );
	}
	return skills;
}

/*
================
registeredTools

The tool names the server registers, read from its sources.
================
*/
export function registeredTools( srcDir ) {
	const names = new Set();
	for ( const f of readdirSync( srcDir ).filter( f => f.endsWith( ".ts" ) ) ) {
		const source = readFileSync( path.join( srcDir, f ), "utf8" );
		for ( const m of source.matchAll( /registerTool\(\s*"(sro_[a-z_]+)"/g ) ) names.add( m[1] );
	}
	return names;
}

/*
================
lintSkills

Every problem, one line each; an empty list is a clean pack.
================
*/
export function lintSkills( skills, tools, appRoot = undefined ) {
	const problems = [];
	const names = new Set( skills.map( s => s.meta.name ) );
	for ( const s of skills ) {
		const where = `skills/${s.folder}`;
		for ( const key of REQUIRED ) {
			if ( s.meta[key] === undefined || s.meta[key] === "" ) problems.push( `${where}: missing "${key}"` );
		}
		const name = s.meta.name ?? "";
		if ( !/^sro-[a-z0-9]+(-[a-z0-9]+)*$/.test( name ) ) {
			problems.push( `${where}: name "${name}" is not sro-<kebab-case>` );
		}
		if ( name && name !== s.folder ) problems.push( `${where}: name "${name}" differs from its folder` );
		if ( (s.meta.description ?? "").length > DESCRIPTION_MAX ) {
			problems.push( `${where}: description is longer than ${DESCRIPTION_MAX} characters` );
		}
		if ( !/^P[0-3]$/.test( s.meta.priority ?? "" ) ) problems.push( `${where}: priority must be P0..P3` );
		if ( appRoot && s.meta.benchmark && !existsSync( path.join( appRoot, s.meta.benchmark ) ) ) {
			problems.push( `${where}: benchmark ${s.meta.benchmark} does not exist` );
		}
		for ( const t of Array.isArray( s.meta.tools ) ? s.meta.tools : [] ) {
			if ( !tools.has( t ) ) problems.push( `${where}: tool ${t} is not registered by the server` );
		}
		for (
			const m of `${s.body}\n${Object.values( s.roles ).join( "\n" )}`.matchAll(
				/\bsro-[a-z0-9]+(?:-[a-z0-9]+)*/g
			)
		) {
			if ( !names.has( m[0] ) && m[0] !== "sro-mcp" && m[0] !== "sro-navquery" ) {
				problems.push( `${where}: mentions ${m[0]}, which is not a skill` );
			}
		}
		for ( const m of `${s.body}\n${Object.values( s.roles ).join( "\n" )}`.matchAll( /\b(sro_[a-z_]+)/g ) ) {
			if ( !tools.has( m[1] ) ) problems.push( `${where}: mentions ${m[1]}, which is not a tool` );
		}
	}
	return [ ...new Set( problems ) ];
}

/*
================
claudeSkill

The Agent Skill form: Claude reads name and description from the
frontmatter; the body follows, then the role modules as files beside it.
================
*/
export function claudeSkill( s ) {
	const description = String( s.meta.description ).replace( /\s+/g, " " ).trim();
	const roles = Object.keys( s.roles );
	const footer = roles.length ?
		`\n\n## Role modules\n\nRead the one for the character's build: ${
			roles.map( r => `[roles/${r}.md](roles/${r}.md)` ).join( ", " )
		}.` :
		"";
	return `---\nname: ${s.meta.name}\ndescription: ${description}\n---\n\n${s.body}${footer}\n`;
}

/*
================
bundleSkills

What the server carries: plain data, no file access at run time.
================
*/
export function bundleSkills( skills ) {
	return skills.map( s => ({
		name: s.meta.name,
		title: s.meta.title ?? s.meta.name,
		description: String( s.meta.description ).replace( /\s+/g, " " ).trim(),
		version: s.meta.version,
		wave: Number( s.meta.wave ),
		priority: s.meta.priority,
		stages: s.meta.stages,
		roles: s.meta.roles,
		tools: s.meta.tools,
		args: typeof s.meta.args === "object" && !Array.isArray( s.meta.args ) ? s.meta.args : {},
		body: s.body,
		modules: s.roles
	}) );
}
