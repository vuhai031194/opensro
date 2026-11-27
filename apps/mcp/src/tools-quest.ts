/*
===========================================================================

tools-quest.ts - take, track and hand in quests without picking dialogue

sro_quest walks to the quest's NPC and runs the dialogue the way a
player clicks it: the quest's own row (SN_<codename>), story pages and
branches with their first reply, a Yes on the confirm prompt. Turn-ins
go to the NPC the server points at (the record's target), or through the
reward window for the few quests that use one. sro_guide topic=quest
(questGuide) lists the quests the server would offer this character now,
from the server's own definitions (quests.ts).

===========================================================================
*/
import { z } from "zod";
import type { QuestRecord } from "@/engine/contracts/gameplay";
import { BAG_FIRST_SLOT, closeNpc, goToNpc } from "./actions";
import type { HeadlessClient } from "./client";
import { fail, fmtPoint, guard, ok, requireWorld, type Ctx } from "./context";
import { distance, toWorld, type WorldPoint } from "./geo";
import type { AtlasEntry } from "./guide";
import { codenameForRef, nameForCodename, places, refForCodename, text } from "./names";
import {
	availableQuests,
	questMonsters,
	questRefusal,
	type QuestCatalog,
	type QuestCharacter,
	type QuestDef
} from "./quests";
import { loadAtlas } from "./tools-guide";

const TALK_WAIT_MS = 8000;
const DIALOGUE_STEPS = 12;
const EXIT = "SN_TALK_COMMON_EXIT";
const DENY = "SN_TALK_COMMON_DENY";
const PENDING_WAIT_MS = 8000;

interface Dialogue {
	readonly kind: number;
	readonly prompt: string;
	readonly options: readonly { readonly choice: number; readonly symbol: string; }[];
}
interface Conversation {
	readonly phase: string;
	readonly dialogueRevision?: number;
	readonly dialogue?: Dialogue | null;
}

function conversation( c: HeadlessClient ): Conversation {
	return (c.gameplay?.npcConversation as Conversation | undefined) ?? { phase: "closed" };
}

/*
================
say

One step of a conversation: a talk or a choice, then wait for the NPC's
next answer (or the 10 s silence the client calls uncertain).
================
*/
async function say( c: HeadlessClient, choice?: number ): Promise<Dialogue | undefined> {
	const before = conversation( c ).dialogueRevision ?? -1;
	c.command( choice === undefined ? { kind: "npc-talk" } : { kind: "npc-choice", choice } );
	await c.sleepUntil( () => {
		const conv = conversation( c );
		return conv.phase === "uncertain" || (conv.phase === "ready" && (conv.dialogueRevision ?? -1) !== before);
	}, TALK_WAIT_MS );
	const conv = conversation( c );
	return conv.phase === "ready" ? conv.dialogue ?? undefined : undefined;
}

function promptText( d: Dialogue | undefined ): string {
	if ( !d ) return "the NPC did not answer";
	const words = text( d.prompt ) ?? d.prompt;
	return words.replace( /\s+/g, " " ).slice( 0, 200 );
}

/*
================
runDialogue

From the quest's row to the end: pages and branches take their first
reply (never the refusal), a confirm takes Yes. Stops when done() holds,
at a closing answer, or after DIALOGUE_STEPS.
================
*/
async function runDialogue(
	c: HeadlessClient,
	first: Dialogue | undefined,
	done: () => boolean
): Promise<Dialogue | undefined> {
	let d = first;
	for ( let step = 0; step < DIALOGUE_STEPS && d && !done(); step++ ) {
		if ( d.kind === 3 ) {
			d = await say( c, 2 );
			continue;
		}
		const rows = d.options.filter( o => o.symbol !== EXIT && o.symbol !== DENY );
		if ( !rows.length ) break;
		d = await say( c, rows[0].choice );
	}
	return d;
}

function who( c: HeadlessClient ): QuestCharacter {
	const g = c.gameplay;
	return {
		level: g?.progression?.level ?? 1,
		country: g?.guide?.country,
		active: new Set( (g?.quests ?? []).map( q => q.refId ) ),
		completed: new Set( g?.completedQuests ?? [] )
	};
}

function questTitle( q: QuestDef ): string {
	return text( `SN_${q.codename}` ) ?? q.codename;
}

function npcPlace( codename: string ): WorldPoint | undefined {
	const p = places.find( x => x.codename === codename );
	return p ? toWorld( p.regionId, p.x, p.z ) : undefined;
}

function objectiveText( q: QuestDef ): string {
	return q.objectives.map( o => {
		if ( o.kind === 2 && o.kill?.length ) {
			const names = [ ...new Set( o.kill.map( m => nameForCodename( m ) ) ) ].join( "/" );
			return `kill ${o.killCount ?? "?"} ${names}${o.killRanks?.some( r => r === 1 ) ? " (champion)" : ""}`;
		}
		if ( o.kind === 1 && o.collect ) {
			const from = o.drop?.monsters?.length ?
				` from ${
					[ ...new Set( o.drop.monsters.map( m => nameForCodename( m ) ) ) ].join( "/" )
				} (${o.drop.chance}%)` :
				"";
			return `collect ${o.collectCount ?? "?"} ${nameForCodename( o.collect )}${from}`;
		}
		if ( o.kind === 4 || o.handOver ) return `deliver to ${nameForCodename( o.handOver ?? q.handOver ?? q.end )}`;
		if ( o.end && o.wear ) return `wear ${nameForCodename( o.wear )}, then talk to ${nameForCodename( o.end )}`;
		if ( o.end ) return `talk to ${nameForCodename( o.end )}`;
		return "talk";
	} ).join( "; " );
}

function rewardText( q: QuestDef ): string {
	const parts = [];
	if ( q.exp ) parts.push( `${q.exp} EXP` );
	if ( q.sp ) parts.push( `${q.sp} SP` );
	if ( q.gold ) parts.push( `${q.gold} gold` );
	for ( const i of q.items ?? [] ) parts.push( `${nameForCodename( i.codename )} x${i.count}` );
	if ( q.selectionCount ) parts.push( `choose ${q.selectionCount} reward item(s)` );
	return parts.join( ", " ) || "no listed reward";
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

/*
================
progressText

An active quest's objectives with the server's own required counts.
================
*/
function progressText( cat: QuestCatalog, r: QuestRecord ): string {
	const q = cat.byId.get( r.refId );
	const title = q ? `${q.codename} "${questTitle( q )}"` : `quest ${r.refId}`;
	const parts = r.contents.map( ( content, i ) => {
		const o = q?.objectives[q.staged ? 0 : i];
		const need = o?.killCount ?? o?.collectCount;
		const have = content.objectiveValues[0] ?? 0;
		const finished = content.kind === 0 || content.kind === 2;
		return finished ? "done" : need ? `${Math.min( have, need )}/${need}` : "in progress";
	} );
	const target = r.targetIds[0] ? codenameForRef( r.targetIds[0] ) : undefined;
	const allDone = r.contents.length > 0 && r.contents.every( x => x.kind === 0 || x.kind === 2 );
	// A staged quest shows the stage the record holds, in the record's own words.
	const what = q?.staged ?
		r.contents.map( x =>
			(text( x.description ) ?? x.description).replace( /%d/g, String( x.objectiveValues[0] ?? 0 ) )
		)
			.join( "; " ) :
		q ?
		objectiveText( q ) :
		"";
	return `${title}: ${parts.join( ", " ) || "in progress"}${what ? ` - ${what}` : ""}${
		allDone ? ` -> ready: sro_quest action=turn_in quest=${q?.codename ?? r.refId}` : ""
	}${target ? ` (go to ${nameForCodename( target )})` : ""}`;
}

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
				"Quests without hand-picking dialogue. action=list: active quests with progress (the server's real counts). action=accept quest=<codename>: walk to the giver and take it (sro_guide topic=quest lists what you can take). action=turn_in quest=<codename or id>: hand it in where the server says (or claim the reward window; picks=[item ref ids] when it asks to choose). action=abandon quest=<id>.",
			inputSchema: {
				action: z.enum( [ "list", "accept", "turn_in", "abandon" ] ).default( "list" ),
				quest: z.union( [ z.string(), z.number().int() ] ).optional(),
				picks: z.array( z.number().int() ).optional()
			}
		},
		guard(
			async (
				a: { action: "list" | "accept" | "turn_in" | "abandon"; quest?: string | number; picks?: number[]; }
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
				if ( a.quest === undefined ) return fail( "Name the quest (codename or id)." );

				if ( a.action === "accept" ) {
					const q = typeof a.quest === "number" ?
						cat.byId.get( a.quest ) :
						cat.byCode.get( String( a.quest ).toUpperCase() );
					if ( !q ) return fail( `No quest ${a.quest} runs on this shard.` );
					const why = questRefusal( cat, q, who( c ) );
					if ( why ) return fail( `${q.codename}: ${why}.` );
					await goToNpc( c, ctx.nav, { name: q.start.toLowerCase() } );
					try {
						const menu = await say( c );
						const row = menu?.options.find( o => o.symbol === `SN_${q.codename}` );
						if ( !row ) {
							return fail(
								`${nameForCodename( q.start )} does not offer ${q.codename} now: ${promptText( menu )}`
							);
						}
						const taken = () => (g()?.quests ?? []).some( r => r.refId === q.id );
						const last = await runDialogue( c, await say( c, row.choice ), taken );
						await c.sleepUntil( taken, 2000 );
						if ( !taken() ) return fail( `${q.codename} was not taken: ${promptText( last )}` );
						return ok(
							`Took ${q.codename} "${questTitle( q )}": ${objectiveText( q )}. Pays ${rewardText( q )}.`
						);
					} finally {
						closeNpc( c );
					}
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

				// turn in
				const finished = () =>
					!(g()?.quests ?? []).some( r => r.refId === record.refId ) &&
					(g()?.completedQuests ?? []).includes( record.refId );
				if ( record.u10 === 2 ) {
					c.command( {
						kind: "quest-reward",
						refId: record.refId,
						...(a.picks?.length ? { picks: a.picks } : {})
					} );
					await c.sleepUntil( () => !g()?.questPending, PENDING_WAIT_MS );
					if ( finished() ) return ok( `Handed in ${code}; reward received.` );
					const refusal = g()?.questRefusal;
					return fail( `${code} reward refused${
						refusal?.refId === record.refId ?
							` (reason ${refusal.reason}${
								q?.selectionCount ? `; pick ${q.selectionCount} item ref id(s) with picks=[...]` : ""
							})` :
							""
					}.` );
				}
				const npcCode = (record.targetIds[0] ? codenameForRef( record.targetIds[0] ) : undefined) ?? q?.end;
				// A stage that wants an item worn says nothing of it in the
				// dialogue, and the NPC may not even offer the quest until it is
				// (playtest, 2026-11-27: the tutorial's ring at Trân Trân).
				const wearHint = ( npc: string | undefined ): string => {
					const unworn = q?.objectives.find( o =>
						o.wear && o.end === npc &&
						!(g()?.inventory ?? []).some( i => i.slot < BAG_FIRST_SLOT && i.codename === o.wear )
					);
					return unworn?.wear ?
						` Wear ${nameForCodename( unworn.wear )} first (sro_equip), then turn it in again.` :
						"";
				};
				if ( !npcCode ) return fail( `Where to hand in ${code} is not known.` );
				const before = JSON.stringify( record );
				await goToNpc( c, ctx.nav, { name: npcCode.toLowerCase() } );
				try {
					const menu = await say( c );
					const row = menu?.options.find( o => o.symbol === `SN_${code}` );
					if ( !row ) {
						return fail(
							`${nameForCodename( npcCode )} has nothing for ${code} now: ${promptText( menu )}${
								wearHint( npcCode )
							}`
						);
					}
					const changed = () =>
						finished() ||
						JSON.stringify( (g()?.quests ?? []).find( r => r.refId === record.refId ) ) !== before;
					const last = await runDialogue( c, await say( c, row.choice ), changed );
					await c.sleepUntil( changed, 2000 );
					if ( finished() ) return ok( `Handed in ${code}. ${q ? `Paid ${rewardText( q )}.` : ""}` );
					if ( changed() ) {
						const now = (g()?.quests ?? []).find( r => r.refId === record.refId );
						return ok( `${code} moved on: ${now ? progressText( cat, now ) : "updated"}.` );
					}
					return fail( `${code} is not finished yet: ${promptText( last )}${wearHint( npcCode )}` );
				} finally {
					closeNpc( c );
				}
			}
		)
	);
}
