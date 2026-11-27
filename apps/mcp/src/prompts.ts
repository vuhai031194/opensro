/*
===========================================================================

prompts.ts - the play skills as MCP prompts and resources

The same skills Claude loads as Agent Skills (apps/mcp/skills, packed by
tools/skillpack.mjs) reach every other MCP client here: each skill is a
prompt (its arguments fill a short header; a build argument appends that
build's role module), and sro://skills/... resources list and serve them
for clients that read resources instead.

===========================================================================
*/
import { ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Ctx } from "./context";

export interface PackedSkill {
	readonly name: string;
	readonly title: string;
	readonly description: string;
	readonly version: string;
	readonly wave: number;
	readonly priority: string;
	readonly stages: readonly string[];
	readonly roles: string | readonly string[];
	readonly tools: readonly string[];
	readonly args: Readonly<Record<string, string>>;
	readonly body: string;
	readonly modules: Readonly<Record<string, string>>;
}

declare const SRO_MCP_SKILLS: readonly PackedSkill[] | undefined;

export function packedSkills(): readonly PackedSkill[] {
	return typeof SRO_MCP_SKILLS === "undefined" ? [] : SRO_MCP_SKILLS;
}

/*
================
skillText

The skill as one prompt: a header with the arguments given, the body,
then the role module when a build is named and the skill has one.
================
*/
export function skillText( skill: PackedSkill, args: Readonly<Record<string, string | undefined>> ): string {
	const given = Object.entries( args ).filter( ( [, v] ) => v !== undefined && v !== "" );
	const parts = [
		`Follow the "${skill.name}" playbook below while you play Silkroad through the silkroad MCP tools.`
	];
	if ( given.length ) parts.push( `Arguments: ${given.map( ( [k, v] ) => `${k} = ${v}` ).join( "; " )}.` );
	parts.push( "", skill.body );
	const build = args.build?.toLowerCase();
	if ( build && skill.modules[build] ) parts.push( "", `## Role module: ${build}`, "", skill.modules[build] );
	else if ( Object.keys( skill.modules ).length ) {
		parts.push( "", `Role modules exist for: ${Object.keys( skill.modules ).join( ", " )} (pass build=<name>).` );
	}
	return parts.join( "\n" );
}

function indexText( skills: readonly PackedSkill[] ): string {
	if ( !skills.length ) return "No skills are packed into this build of the MCP.";
	return [
		"Silkroad play skills (sro://skills/<name> for the full text; also MCP prompts of the same names):",
		...[ ...skills ]
			.sort( ( a, b ) =>
				a.wave - b.wave || a.priority.localeCompare( b.priority ) || a.name.localeCompare( b.name )
			)
			.map( s => `- ${s.name} [${s.priority}, wave ${s.wave}]: ${s.description}` )
	].join( "\n" );
}

/*
================
registerSkillPrompts
================
*/
export function registerSkillPrompts( ctx: Ctx, skills: readonly PackedSkill[] = packedSkills() ) {
	const { server } = ctx;
	for ( const skill of skills ) {
		const shape: Record<string, z.ZodOptional<z.ZodString>> = {};
		for ( const [name, help] of Object.entries( skill.args ) ) shape[name] = z.string().optional().describe( help );
		if ( Object.keys( skill.modules ).length && !shape.build ) {
			shape.build = z.string().optional().describe( `Role module: ${Object.keys( skill.modules ).join( ", " )}` );
		}
		server.registerPrompt(
			skill.name,
			{ title: skill.title, description: skill.description, argsSchema: shape },
			( args: Record<string, string | undefined> ) => ({
				messages: [ { role: "user", content: { type: "text", text: skillText( skill, args ) } } ]
			})
		);
	}
	server.registerResource(
		"skills-index",
		"sro://skills/index",
		{
			title: "Silkroad play skills",
			description: "Every packed skill with its priority and wave",
			mimeType: "text/plain"
		},
		uri => ({ contents: [ { uri: uri.href, mimeType: "text/plain", text: indexText( skills ) } ] })
	);
	server.registerResource(
		"skill",
		new ResourceTemplate( "sro://skills/{name}", {
			list: () => ({
				resources: skills.map( s => ({
					uri: `sro://skills/${s.name}`,
					name: s.name,
					description: s.description
				}) )
			})
		} ),
		{ title: "A Silkroad play skill", mimeType: "text/markdown" },
		( uri, vars ) => {
			const skill = skills.find( s => s.name === String( vars.name ) );
			if ( !skill ) throw new Error( `No skill named ${String( vars.name )}.` );
			return { contents: [ { uri: uri.href, mimeType: "text/markdown", text: skillText( skill, {} ) } ] };
		}
	);
}
