/*
===========================================================================

quest-talk.ts - talking a quest through, without picking dialogue by hand

Walks to a quest's NPC and runs its dialogue the way a player clicks it:
the quest's own row (SN_<codename>), story pages and branches with their
first reply, a Yes on the confirm prompt. Turn-ins go to the NPC the
server points at (the record's target), or through the reward window for
the few quests that use one. sro_quest (tools-quest.ts) and the hunt's
own quest errands (quest-duty.ts) both use it.

===========================================================================
*/
import type { QuestRecord } from "@/engine/contracts/gameplay";
import { BAG_FIRST_SLOT, closeNpc, goToNpc } from "./actions";
import type { HeadlessClient } from "./client";
import { codenameForRef, nameForCodename, text } from "./names";
import type { NavQuery } from "./nav";
import { questRefusal, type QuestCatalog, type QuestCharacter, type QuestDef } from "./quests";

const TALK_WAIT_MS = 8000;
// The server's SkillExpPerSP (progression/levelup.go).
const SKILL_EXP_PER_SP = 400;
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

export function who( c: HeadlessClient ): QuestCharacter {
	const g = c.gameplay;
	return {
		level: g?.progression?.level ?? 1,
		country: g?.guide?.country,
		active: new Set( (g?.quests ?? []).map( q => q.refId ) ),
		completed: new Set( g?.completedQuests ?? [] )
	};
}

export function questTitle( q: QuestDef ): string {
	return text( `SN_${q.codename}` ) ?? q.codename;
}

export function objectiveText( q: QuestDef ): string {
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

export function rewardText( q: QuestDef ): string {
	const parts = [];
	if ( q.exp ) parts.push( `${q.exp} EXP` );
	// The reward is skill EXP: SKILL_EXP_PER_SP of it make one SP.
	if ( q.sp ) parts.push( `${q.sp} skill EXP (about ${Math.floor( q.sp / SKILL_EXP_PER_SP )} SP)` );
	if ( q.gold ) parts.push( `${q.gold} gold` );
	for ( const i of q.items ?? [] ) parts.push( `${nameForCodename( i.codename )} x${i.count}` );
	if ( q.selectionCount ) parts.push( `choose ${q.selectionCount} reward item(s)` );
	return parts.join( ", " ) || "no listed reward";
}

/*
================
progressText

An active quest's objectives with the server's own required counts.
================
*/
export function progressText( cat: QuestCatalog, r: QuestRecord ): string {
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

/*
================
QuestStep

What one visit to a quest's NPC did: ok false carries why not.
================
*/
export interface QuestStep {
	readonly ok: boolean;
	readonly text: string;
}

const done = ( body: string ): QuestStep => ({ ok: true, text: body });
const refused = ( body: string ): QuestStep => ({ ok: false, text: body });

// The walk to an NPC: cancelled by abort; an errand gives it longer than a
// single tool call.
export interface NpcWalk {
	readonly abort?: () => boolean;
	readonly timeoutMs?: number;
}

/*
================
acceptQuest

Walk to the giver and take q.
================
*/
export async function acceptQuest(
	c: HeadlessClient,
	nav: NavQuery | null,
	cat: QuestCatalog,
	q: QuestDef,
	walk: NpcWalk = {}
): Promise<QuestStep> {
	const why = questRefusal( cat, q, who( c ) );
	if ( why ) return refused( `${q.codename}: ${why}.` );
	const g = () => c.gameplay;
	await goToNpc( c, nav, { name: q.start.toLowerCase() }, walk.timeoutMs, walk.abort );
	try {
		const menu = await say( c );
		const row = menu?.options.find( o => o.symbol === `SN_${q.codename}` );
		if ( !row ) {
			return refused( `${nameForCodename( q.start )} does not offer ${q.codename} now: ${promptText( menu )}` );
		}
		const taken = () => (g()?.quests ?? []).some( r => r.refId === q.id );
		const last = await runDialogue( c, await say( c, row.choice ), taken );
		await c.sleepUntil( taken, 2000 );
		if ( !taken() ) return refused( `${q.codename} was not taken: ${promptText( last )}` );
		return done( `Took ${q.codename} "${questTitle( q )}": ${objectiveText( q )}. Pays ${rewardText( q )}.` );
	} finally {
		closeNpc( c );
	}
}

/*
================
turnInQuest

Hand record in, or move it on a stage, where the server says; picks are
the reward window's choices.
================
*/
export async function turnInQuest(
	c: HeadlessClient,
	nav: NavQuery | null,
	cat: QuestCatalog,
	record: QuestRecord,
	picks?: readonly number[],
	walk: NpcWalk = {}
): Promise<QuestStep> {
	const q = cat.byId.get( record.refId );
	const code = q?.codename ?? String( record.refId );
	const g = () => c.gameplay;
	const finished = () =>
		!(g()?.quests ?? []).some( r => r.refId === record.refId ) &&
		(g()?.completedQuests ?? []).includes( record.refId );
	if ( record.u10 === 2 ) {
		c.command( {
			kind: "quest-reward",
			refId: record.refId,
			...(picks?.length ? { picks: [ ...picks ] } : {})
		} );
		await c.sleepUntil( () => !g()?.questPending, PENDING_WAIT_MS );
		if ( finished() ) return done( `Handed in ${code}; reward received.` );
		const refusal = g()?.questRefusal;
		return refused( `${code} reward refused${
			refusal?.refId === record.refId ?
				` (reason ${refusal.reason}${
					q?.selectionCount ? `; pick ${q.selectionCount} item ref id(s) with picks=[...]` : ""
				})` :
				""
		}.` );
	}
	const npcCode = (record.targetIds[0] ? codenameForRef( record.targetIds[0] ) : undefined) ?? q?.end;
	if ( !npcCode ) return refused( `Where to hand in ${code} is not known.` );
	// A stage that wants an item worn says nothing of it in the dialogue,
	// and the NPC may not even offer the quest until it is (playtest,
	// 2026-11-27: the tutorial's ring at Trân Trân).
	const wearHint = (): string => {
		const unworn = q?.objectives.find( o =>
			o.wear && o.end === npcCode &&
			!(g()?.inventory ?? []).some( i => i.slot < BAG_FIRST_SLOT && i.codename === o.wear )
		);
		return unworn?.wear ? ` Wear ${nameForCodename( unworn.wear )} first (sro_equip), then turn it in again.` : "";
	};
	const before = JSON.stringify( record );
	await goToNpc( c, nav, { name: npcCode.toLowerCase() }, walk.timeoutMs, walk.abort );
	try {
		const menu = await say( c );
		const row = menu?.options.find( o => o.symbol === `SN_${code}` );
		if ( !row ) {
			return refused(
				`${nameForCodename( npcCode )} has nothing for ${code} now: ${promptText( menu )}${wearHint()}`
			);
		}
		const changed = () =>
			finished() || JSON.stringify( (g()?.quests ?? []).find( r => r.refId === record.refId ) ) !== before;
		const last = await runDialogue( c, await say( c, row.choice ), changed );
		await c.sleepUntil( changed, 2000 );
		if ( finished() ) return done( `Handed in ${code}. ${q ? `Paid ${rewardText( q )}.` : ""}` );
		if ( changed() ) {
			const now = (g()?.quests ?? []).find( r => r.refId === record.refId );
			return done( `${code} moved on: ${now ? progressText( cat, now ) : "updated"}.` );
		}
		return refused( `${code} is not finished yet: ${promptText( last )}${wearHint()}` );
	} finally {
		closeNpc( c );
	}
}
