/*
===========================================================================

tools-quest.ts - take, track and hand in quests

sro_quest talks a quest through (quest-talk.ts) and switches the hunt's
own quest errands (quest-duty.ts) on or off. sro_guide topic=quest
(questGuide) lists the quests the server would offer this character now,
from the server's own definitions (quests.ts).

===========================================================================
*/
import { z } from "zod";
import type { QuestRecord } from "@/engine/contracts/gameplay";
import type { HeadlessClient } from "./client";
import { fail, fmtPoint, guard, ok, requireWorld, type Ctx } from "./context";
import { distance, toWorld, type WorldPoint } from "./geo";
import type { AtlasEntry } from "./guide";
import { nameForCodename, places, refForCodename } from "./names";
import { acceptQuest, objectiveText, progressText, questTitle, rewardText, turnInQuest, who } from "./quest-talk";
import { autoQuests } from "./quest-duty";
import { availableQuests, questMonsters, type QuestCatalog, type QuestDef } from "./quests";
import { loadAtlas } from "./tools-guide";

function npcPlace( codename: string ): WorldPoint | undefined {
	const p = places.find( x => x.codename === codename );
	return p ? toWorld( p.regionId, p.x, p.z ) : undefined;
}

/*
================
nearestSpawn

Where the nearest spawn anchor of the quest's monsters lies.
================
*/
function nearestSpawn(
	atlas: readonly AtlasEntry[],
	q: QuestDef,
	from: WorldPoint
): { at: WorldPoint; far: number; } | undefined {
	const refs = new Set( questMonsters( q ).map( refForCodename ).filter( ( r ): r is number => r !== undefined ) );
	let best: { at: WorldPoint; far: number; } | undefined;
	for ( const e of atlas ) {
		if ( !refs.has( e.refObjId ) ) continue;
		for ( const p of e.points ) {
			const at = toWorld( p.regionId, p.x, p.z );
			const far = distance( from, at );
			if ( !best || far < best.far ) best = { at, far };
		}
	}
	return best;
}

/*
================
questGuide
================
*/
export async function questGuide( c: HeadlessClient, cat: QuestCatalog, limit: number ): Promise<string> {
	if ( !cat.all.length ) return "No quest catalogue in this build of the MCP (sro-questdump did not run).";
	const me = who( c );
	const list = availableQuests( cat, me ).slice( 0, limit );
	const here = c.localPosition()?.point;
	let atlas: AtlasEntry[] = [];
	try {
		atlas = await loadAtlas( c );
	} catch {
		atlas = [];
	}
	const lines = [
		`Quests the server would offer you now (level ${me.level}; ${cat.all.length} quests run on this shard), best first:`
	];
	if ( !list.length ) lines.push( "  none at your level right now." );
	for ( const q of list ) {
		const giver = npcPlace( q.start );
		const spawn = here ? nearestSpawn( atlas, q, here ) : undefined;
		lines.push(
			`- ${q.codename} "${questTitle( q )}" (lv${q.level}) from ${nameForCodename( q.start )}${
				giver ? ` at ${fmtPoint( giver )}` : ""
			}: ${objectiveText( q )}${
				spawn ? ` [nearest spawn ${fmtPoint( spawn.at )}, ${Math.round( spawn.far )} units]` : ""
			}. Pays ${rewardText( q )}.`
		);
	}
	const active = c.gameplay?.quests ?? [];
	if ( active.length ) {
		lines.push(
			`Active: ${
				active.map( r => cat.byId.get( r.refId )?.codename ?? r.refId ).join( ", " )
			} (sro_quest action=list).`
		);
	}
	lines.push( "Take one: sro_quest action=accept quest=<codename>." );
	return lines.join( "\n" );
}

const PENDING_WAIT_MS = 8000;

function findActive( c: HeadlessClient, cat: QuestCatalog, key: string | number ): QuestRecord | undefined {
	const id = typeof key === "number" || /^\d+$/.test( String( key ) ) ?
		Number( key ) :
		cat.byCode.get( String( key ) )?.id;
	return (c.gameplay?.quests ?? []).find( r => r.refId === id );
}

export function registerQuestTools( ctx: Ctx, cat: QuestCatalog ) {
	const { server } = ctx;

	server.registerTool(
		"sro_quest",
		{
			title: "Quests",
			description:
				"Quests without hand-picking dialogue. The hunt takes, hunts and hands in quests by itself (action=auto enabled=false stops that, enabled=true starts it again). action=list: active quests with progress (the server's real counts). action=accept quest=<codename>: walk to the giver and take it (sro_guide topic=quest lists what you can take). action=turn_in quest=<codename or id>: hand it in where the server says (or claim the reward window; picks=[item ref ids] when it asks to choose). action=abandon quest=<id>.",
			inputSchema: {
				action: z.enum( [ "list", "accept", "turn_in", "abandon", "auto" ] ).default( "list" ),
				enabled: z.boolean().optional().describe( "For action=auto" ),
				quest: z.union( [ z.string(), z.number().int() ] ).optional(),
				picks: z.array( z.number().int() ).optional()
			}
		},
		guard(
			async (
				a: {
					action: "list" | "accept" | "turn_in" | "abandon" | "auto";
					enabled?: boolean;
					quest?: string | number;
					picks?: number[];
				}
			) => {
				const { c } = requireWorld( ctx );
				const g = () => c.gameplay;
				if ( a.action === "list" ) {
					const active = g()?.quests ?? [];
					return ok(
						active.length ?
							active.map( r => progressText( cat, r ) ).join( "\n" ) :
							"No active quests. sro_guide topic=quest lists the ones you can take."
					);
				}
				if ( a.action === "auto" ) {
					const character = ctx.session.runtime?.character ?? "";
					if ( a.enabled !== undefined ) {
						ctx.store.saveRecord( "quests", character, { auto: a.enabled } );
					}
					const on = autoQuests( ctx.store, character );
					return ok( `Automatic quests are ${on ? "on" : "off"}.` );
				}
				if ( a.quest === undefined ) return fail( "Name the quest (codename or id)." );

				if ( a.action === "accept" ) {
					const q = typeof a.quest === "number" ?
						cat.byId.get( a.quest ) :
						cat.byCode.get( String( a.quest ).toUpperCase() );
					if ( !q ) return fail( `No quest ${a.quest} runs on this shard.` );
					const taken = await acceptQuest( c, ctx.nav, cat, q );
					return taken.ok ? ok( taken.text ) : fail( taken.text );
				}

				const record = findActive( c, cat, a.quest );
				if ( !record ) return fail( `${a.quest} is not an active quest (sro_quest action=list).` );
				const q = cat.byId.get( record.refId );
				const code = q?.codename ?? String( record.refId );

				if ( a.action === "abandon" ) {
					c.command( { kind: "quest-abandon", refId: record.refId } );
					await c.sleepUntil(
						() => !(g()?.quests ?? []).some( r => r.refId === record.refId ) || !g()?.questPending,
						PENDING_WAIT_MS
					);
					const gone = !(g()?.quests ?? []).some( r => r.refId === record.refId );
					return gone ?
						ok( `Abandoned ${code}.` ) :
						fail( `${code} cannot be abandoned (the server refused).` );
				}

				const result = await turnInQuest( c, ctx.nav, cat, record, a.picks );
				return result.ok ? ok( result.text ) : fail( result.text );
			}
		)
	);
}
