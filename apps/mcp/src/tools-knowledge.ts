/*
===========================================================================

tools-knowledge.ts - sro_facts: game facts checked on this server

The model's memory of Silkroad comes from guides for other versions;
sro_facts answers from facts.ts instead, each checked against this
shard's server source (read when the MCP was built) and its textdata, and
says where the guides are wrong here. It needs no connection: it is about
the game, not the character. The verdicts are worked out once, on the
first call (the item and skill tables are large).

===========================================================================
*/
import { setShardExpRate } from "./outgrown";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { guard, ok, type Ctx } from "./context";
import { FACTS } from "./facts";
import {
	judge,
	overviewAnswer,
	parseAnchorFile,
	searchVerdicts,
	textdataTables,
	topicAnswer,
	TOPICS,
	type AnchorFile,
	type Topic,
	type Verdict
} from "./knowledge";

// Written beside the bundle by tools/verify-knowledge.mjs at build time.
const ANCHORS_FILE = "knowledge-anchors.json";

/*
================
loadAnchors
================
*/
function loadAnchors( path: string ): AnchorFile | null {
	if ( !existsSync( path ) ) return null;
	try {
		return parseAnchorFile( JSON.parse( readFileSync( path, "utf8" ) ) );
	} catch {
		return null;
	}
}

export function registerKnowledgeTools( ctx: Ctx, textdataDir: string ) {
	const anchorsPath = fileURLToPath( new URL( ANCHORS_FILE, import.meta.url ) );
	// The hunt's pace rules go by it too (outgrown.ts).
	setShardExpRate( Number( loadAnchors( anchorsPath )?.readings["setting:SRO_EXP_RATE"]?.value ) || 1 );
	let verdicts: Verdict[] | null = null;
	const all = (): Verdict[] => {
		if ( !verdicts ) {
			const anchors = loadAnchors( anchorsPath ), tables = textdataTables( textdataDir );
			verdicts = FACTS.map( f => judge( f, anchors, tables ) );
		}
		return verdicts;
	};

	ctx.server.registerTool(
		"sro_facts",
		{
			title: "Game facts for this server",
			description:
				"Game rules and numbers checked on THIS server (not remembered from guides for other versions): EXP by monster level, mastery caps and SP costs, stat points, monster grades, party EXP share, death penalties, potions, ammunition, durability, return scrolls, alchemy odds, PvP, jobs, and what each Chinese mastery's skills do and from which mastery level. Without a topic: the topics and every place where the community guides are wrong for this server - read it before planning a build or a hunt. Use it instead of your memory whenever a decision depends on a game rule.",
			inputSchema: {
				topic: z.enum( TOPICS ).optional().describe( "Read every fact of one topic" ),
				search: z.string().max( 80 ).optional().describe(
					'Words to find in the facts, e.g. "giant" or "return scroll"'
				)
			}
		},
		guard( ( a: { topic?: Topic; search?: string; } ) => {
			const verdicts = all();
			if ( a.search?.trim() ) {
				return ok( topicAnswer( searchVerdicts( verdicts, a.search ), `"${a.search.trim()}"` ) );
			}
			if ( a.topic ) return ok( topicAnswer( verdicts.filter( v => v.topic === a.topic ), a.topic ) );
			return ok( overviewAnswer( verdicts ) );
		} )
	);
}
