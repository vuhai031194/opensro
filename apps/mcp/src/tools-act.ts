/*
===========================================================================

tools-act.ts - single actions: fight, use, grow, speak

What a player does with one click or key: attack, cast, pick up, use an
item, spend points, revive, learn skills, chat, and the raw command
escape hatch (behind the policy's blocklist).

===========================================================================
*/
import { z } from "zod";
import {
	createSkillTrainingContext,
	masteryTrainingReason,
	skillTrainingReason
} from "@/engine/foundation/gameplay/skill-catalog";
import { BAG_FIRST_SLOT, isReturnScroll } from "./actions";
import { REVERSE_SCROLL, reverseChoiceFor } from "./reverse";
import { chatChannelName, type HeadlessClient } from "./client";
import { fail, guard, ok, requireAlive, requireWorld, statusText, type Ctx } from "./context";
import { distance } from "./geo";
import { masteryCap } from "./guide";
import { RIDING } from "./mount";
import { savedBuild } from "./growth";
import { readReturn } from "./runtime-rest";
import {
	itemSearch,
	masteryCost,
	masteryName,
	masterySearch,
	nameForCodename,
	nameForSkill,
	skillSearch
} from "./names";
import { RAW_ALLOWED, rawCommandRefusal, rawTargetRefusal } from "./policy";
import { BERSERK_FULL } from "./runtime";

const CHANNEL_IDS = { all: 1, whisper: 2, party: 4, guild: 5 } as const;
const STAT_PRESS_GAP_MS = 150;
const REVIVE_SETTLE_MS = 3500;
const TRAINING_LIST = 25;
// sro_attack names ranked or much stronger monsters this close to its target.
const ATTACK_WARN_RADIUS = 20;
const ATTACK_WARN_LEVELS = 3;

/*
================
trainingView

Masteries with their next price, the skills learnable now and the ones
that only lack skill points, judged by the client's own training rules;
with nothing learnable, the first unlock of each mastery.
================
*/
function trainingView( c: HeadlessClient ): string {
	const g = c.gameplay, p = g?.progression;
	if ( !g || !p ) return "Progression is not known yet.";
	const learned = g.skills ?? [];
	const catalog = g.skillCatalog ?? [];
	const lines = [ `SP ${p.skillPoints ?? 0} | character level ${p.level ?? "?"}`, "Masteries:" ];
	for ( const m of p.masteries ) {
		const reason = masteryTrainingReason( m.id, p, masteryCost );
		const price = m.level === 0 ? "free" : `${masteryCost[m.level] ?? "?"} SP`;
		lines.push(
			`  ${m.id} ${masteryName( m.id )}: level ${m.level} -> next ${price}${
				reason ? ` (${reason})` : " (can train)"
			}`
		);
	}
	// One context for the whole catalogue: the per-row helper rebuilds it
	// every call, which costs seconds over ~28,000 rows.
	const context = createSkillTrainingContext( learned, catalog );
	const judged = catalog.filter( row => row.trainable && !learned.includes( row.id ) ).map( row => ({
		row,
		reason: context.reason( row, p )
	}) );
	const rows = judged
		.filter( r => r.reason === null || r.reason === "Insufficient skill points" )
		.sort( ( a, b ) => a.row.spCost - b.row.spCost )
		.slice( 0, TRAINING_LIST );
	if ( rows.length ) {
		lines.push( "Skills you can learn (id: name, SP):" );
		for ( const { row, reason } of rows ) {
			const kind = row.passive ? "passive" : row.targetRequired ? "attack" : row.targetSelf ? "self" : "skill";
			lines.push(
				`  ${row.id}: ${nameForSkill( row.name )} lv${row.level} [${kind}] ${row.spCost} SP${
					reason ? " (needs more SP)" : ""
				}`
			);
		}
		return lines.join( "\n" );
	}
	lines.push( "No skill is learnable yet." );
	const unlocks = new Map<number, { level: number; name: string; id: number; }>();
	for ( const { row, reason } of judged ) {
		if ( reason !== "Mastery level is too low" || row.level !== 1 ) continue;
		for ( const need of row.masteries ) {
			if ( !need.ID ) continue;
			const best = unlocks.get( need.ID );
			if ( !best || need.Level < best.level ) {
				unlocks.set( need.ID, { level: need.Level, name: nameForSkill( row.name ), id: row.id } );
			}
		}
	}
	const owned = new Set( p.masteries.map( m => m.id ) );
	for (
		const [id, u] of [ ...unlocks ].filter( ( [id] ) => owned.has( id ) ).sort( ( a, b ) =>
			a[1].level - b[1].level
		)
	) {
		lines.push( `  Next unlock: ${masteryName( id )} level ${u.level} -> ${u.name} (id ${u.id})` );
	}
	lines.push( "A mastery cannot pass the character level." );
	return lines.join( "\n" );
}

function resolveMastery( c: HeadlessClient, value: number | string ): number | undefined {
	const masteries = c.gameplay?.progression?.masteries ?? [];
	if ( typeof value === "number" || /^\d+$/.test( value ) ) {
		const id = Number( value );
		return masteries.some( m => m.id === id ) ? id : undefined;
	}
	const wanted = value.toLowerCase();
	return masteries.find( m => masterySearch( m.id ).includes( wanted ) )?.id;
}

function resolveLearnable( c: HeadlessClient, value: number | string ): number | undefined {
	if ( typeof value === "number" || /^\d+$/.test( value ) ) return Number( value );
	const wanted = value.toLowerCase();
	const learned = c.gameplay?.skills ?? [];
	return (c.gameplay?.skillCatalog ?? []).find( row =>
		row.trainable && !learned.includes( row.id ) &&
		skillSearch( row.name ).includes( wanted )
	)?.id;
}

export function registerActionTools( ctx: Ctx ) {
	const { server, env } = ctx;

	server.registerTool(
		"sro_attack",
		{
			title: "Attack",
			description:
				"Select a monster, or a player (PvP is allowed on this shard; the game's own PK rules apply), by gid and attack it with normal attacks (the character keeps attacking until it dies or you act).",
			inputSchema: { gid: z.number().int() }
		},
		guard( ( { gid }: { gid: number; } ) => {
			const { c } = requireAlive( ctx );
			const e = c.tracked().find( t => t.gid === gid );
			if ( !e ) return fail( `No entity with gid ${gid} in view.` );
			// Owner decision 2026-11-27: the AI may fight players. SRO_MCP_PVP=0
			// takes that back for a shard that does not want it.
			if ( e.kind === "player" && env.SRO_MCP_PVP === "0" ) {
				return fail( "PvP is off for the AI on this shard (SRO_MCP_PVP=0)." );
			}
			c.command( { kind: "select", gid } );
			c.command( { kind: "attack", gid } );
			// Say what else the fight may bring: a level-1 character attacked a
			// plain monster beside a champion and died with no word of it
			// (playtest, 2026-11-27). Champions raise no strong-near event.
			const level = c.gameplay?.progression?.level ?? 0;
			const risky = c.tracked().filter( t =>
				t.kind === "monster" && t.hp !== 0 && distance( t.pos, e.pos ) <= ATTACK_WARN_RADIUS &&
				(!!t.rank || (t.level ?? 0) > level + ATTACK_WARN_LEVELS)
			);
			const careful = risky.length ?
				` Careful: ${
					risky.slice( 0, 3 ).map( t =>
						`${t.rank ? `${t.rank} ` : ""}${t.name} (Lv${t.level ?? "?"}) ${
							t.gid === gid ? "is the target" : `${distance( t.pos, e.pos ).toFixed( 0 )} units from it`
						}`
					).join( ", " )
				}; it may well join in. Watch low-hp and step away with sro_move if HP falls fast.` :
				"";
			return ok( `Attacking ${e.name} (gid ${gid}). Use sro_wait to follow the fight.${careful}` );
		} )
	);

	server.registerTool(
		"sro_berserk",
		{
			title: "Berserk",
			description:
				"Fire the Berserk (Hwan) gauge once it is full (5/5, filled by kills; sro_status shows it): double damage and double running speed for about a minute. Good into a crowd, against a champion, giant or unique, or to get away. The hunt also fires it on its own.",
			inputSchema: {}
		},
		guard( () => {
			const { c, rt } = requireAlive( ctx );
			const gauge = c.berserkGauge();
			if ( gauge < BERSERK_FULL ) return fail( `The Berserk gauge is ${gauge}/${BERSERK_FULL}: kills fill it.` );
			return rt.fireBerserk( "asked" ) ?
				ok( "Berserk: double damage and speed for about a minute." ) :
				fail( "Berserk was just fired." );
		} )
	);

	server.registerTool(
		"sro_cast",
		{
			title: "Use a skill",
			description:
				"Cast a learned skill by id or (part of its) name, on a target gid or on yourself when no gid is given.",
			inputSchema: { skill: z.union( [ z.number().int(), z.string() ] ), gid: z.number().int().optional() }
		},
		guard( async ( { skill, gid }: { skill: number | string; gid?: number; } ) => {
			const { c, rt } = requireAlive( ctx );
			const id = rt.resolveSkill( skill );
			if ( id === undefined ) return fail( `No learned skill matches "${skill}". See sro_skills.` );
			const denied = c.gameplay?.skillDenied;
			c.command( gid !== undefined ? { kind: "skill", skillId: id, gid } : { kind: "skill", skillId: id } );
			await c.sleepUntil( () => c.gameplay?.skillDenied !== denied, 1200 );
			if ( c.gameplay?.skillDenied && c.gameplay.skillDenied !== denied ) {
				return fail( `The game refused the skill: ${JSON.stringify( c.gameplay.skillDenied )}` );
			}
			const meta = c.gameplay?.skillCatalog?.find( s => s.id === id );
			return ok( `Casting ${nameForSkill( meta?.name )} (${id})${gid !== undefined ? ` on gid ${gid}` : ""}.` );
		} )
	);

	server.registerTool(
		"sro_pickup",
		{
			title: "Pick up",
			description: "Pick up a ground item by gid, or the nearest one when no gid is given.",
			inputSchema: { gid: z.number().int().optional() }
		},
		guard( ( { gid }: { gid?: number; } ) => {
			const { c } = requireAlive( ctx );
			c.command( gid !== undefined ? { kind: "pickup", gid } : { kind: "pickup-nearest" } );
			return ok( gid !== undefined ? `Picking up gid ${gid}.` : "Picking up the nearest item." );
		} )
	);

	server.registerTool(
		"sro_use_item",
		{
			title: "Use an item",
			description:
				'Use a bag item by slot or by (part of its) name, e.g. a potion or a return scroll. A Reverse Return Scroll needs reverse: "recall" (back to where the last return scroll was read) or "death" (back to where the character last died).',
			inputSchema: {
				slot: z.number().int().optional(),
				name: z.string().optional(),
				reverse: z.enum( [ "recall", "death" ] ).optional()
			}
		},
		guard( ( { slot, name, reverse }: { slot?: number; name?: string; reverse?: "recall" | "death"; } ) => {
			const { c, rt } = requireWorld( ctx );
			const items = c.gameplay?.inventory ?? [];
			const wanted = (name ?? "").trim().toLowerCase();
			// An empty name matches every item: never use whatever comes first
			// (playtest, 2026-11-27: an unknown argument used a glove).
			if ( slot === undefined && !wanted ) return fail( "Say which item: slot=<n> or name=<part of its name>." );
			const named = items.filter( i => i.slot >= BAG_FIRST_SLOT && itemSearch( i.codename ).includes( wanted ) );
			// "return" is the way to town; the Reverse Return Scroll is asked for with its point.
			const item = slot !== undefined ?
				items.find( i => i.slot === slot ) :
				named.find( i => (i.codename === REVERSE_SCROLL) === !!reverse ) ?? named[0];
			if ( !item ) return fail( "No such item in the bag." );
			// A mount is spent by its summon and gone with its dismount, and the
			// AI's walks and fights do not ride yet (mount.ts): one was used for
			// nothing (playtest, 2026-11-30).
			if ( !RIDING && /^ITEM_(?:EVENT_)?COS_C_/.test( item.codename ?? "" ) ) {
				return fail(
					`${
						nameForCodename( item.codename )
					} is a riding mount: the AI cannot ride yet (its walks and fights stay on foot), and the mount is spent once summoned. Keep it in the bag.`
				);
			}
			// The reverse return asks for its point: unanswered, the use goes nowhere
			// (sro-94, 2026-12-01).
			if ( item.codename === REVERSE_SCROLL ) {
				if ( !reverse ) return fail( 'Say where it goes: reverse="recall" or reverse="death".' );
				c.command( { kind: "item-use", slot: item.slot, reverseChoice: reverseChoiceFor( reverse ) } );
				return ok(
					`Using ${nameForCodename( item.codename )} (slot ${item.slot}) to the last ${reverse} point.`
				);
			}
			if ( isReturnScroll( item.codename ) ) {
				if ( c.isDead() ) return fail( "The character is dead: sro_revive." );
				if ( !readReturn( rt, item.slot ) ) return fail( `Busy with ${rt.task?.name}: sro_hunt_stop first.` );
				return ok(
					`Reading ${
						nameForCodename( item.codename )
					} (slot ${item.slot}): the fight is ended first. A task-done or task-failed event reports it.`
				);
			}
			c.command( { kind: "item-use", slot: item.slot } );
			return ok( `Using ${nameForCodename( item.codename )} (slot ${item.slot}).` );
		} )
	);

	server.registerTool(
		"sro_raise_stat",
		{
			title: "Spend stat points",
			description: "Spend stat points on STR (physical attack, HP) or INT (magic attack, MP).",
			inputSchema: {
				stat: z.enum( [ "str", "int" ] ),
				points: z.number().int().positive().max( 50 ).default( 1 )
			}
		},
		guard( async ( { stat, points }: { stat: "str" | "int"; points: number; } ) => {
			const { c } = requireWorld( ctx );
			const available = c.gameplay?.progression?.statPoints ?? 0;
			const n = Math.min( points, available );
			if ( n <= 0 ) return fail( "No stat points to spend." );
			for ( let i = 0; i < n; i++ ) {
				c.command( { kind: "stat-increase", stat } );
				await c.sleepUntil( () => false, STAT_PRESS_GAP_MS );
			}
			await c.sleepUntil( () => (c.gameplay?.progression?.statPoints ?? 0) <= available - n, 3000 );
			return ok(
				`Spent ${available - (c.gameplay?.progression?.statPoints ?? 0)} point(s) on ${stat.toUpperCase()}.`
			);
		} )
	);

	server.registerTool(
		"sro_revive",
		{
			title: "Revive after death",
			description: "Come back to life: in the nearest town (any level), or where you fell (only up to level 10).",
			inputSchema: { where: z.enum( [ "town", "here" ] ).default( "town" ) }
		},
		guard( async ( { where }: { where: "town" | "here"; } ) => {
			const { c, rt } = requireWorld( ctx );
			const skipped = rt.requestRevive( where );
			if ( skipped === "You are alive." ) return ok( skipped );
			const back = await c.sleepUntil( () => !c.isDead(), 20000 );
			if ( !back ) {
				return fail(
					where === "here" ?
						"Revival refused: reviving in place only works up to level 10. Try where=town." :
						"No revival yet; try again."
				);
			}
			// The revival animation refuses movement for a moment.
			await c.sleepUntil( () => false, REVIVE_SETTLE_MS );
			return ok( `Revived.\n${statusText( c, rt )}` );
		} )
	);

	server.registerTool(
		"sro_train",
		{
			title: "Masteries and skills",
			description:
				"Without arguments: list masteries (with the SP price of the next level), the skills learnable now, or the next unlocks. With mastery: raise that mastery one level. With skill: learn that skill. Mastery 0->1 is free; a mastery cannot pass the character level, and past mastery 8 it trails it by the build's gap: 5 (the owner's rule), or the build's own.",
			inputSchema: {
				mastery: z.union( [ z.number().int(), z.string() ] ).optional(),
				skill: z.union( [ z.number().int(), z.string() ] ).optional(),
				past_gap: z.boolean().default( false ).describe(
					"Only when the player explicitly asks to raise a mastery past the build's mastery gap"
				)
			}
		},
		guard( async ( a: { mastery?: number | string; skill?: number | string; past_gap?: boolean; } ) => {
			const { c, rt } = requireWorld( ctx );
			if ( a.mastery === undefined && a.skill === undefined ) return ok( trainingView( c ) );
			const p = c.gameplay?.progression;
			if ( !p ) return fail( "Progression is not known yet." );
			if ( a.mastery !== undefined ) {
				const id = resolveMastery( c, a.mastery );
				if ( id === undefined ) return fail( `No mastery matches "${a.mastery}".` );
				const reason = masteryTrainingReason( id, p, masteryCost );
				if ( reason ) return fail( `${masteryName( id )}: ${reason}.` );
				const before = p.masteries.find( m => m.id === id )?.level ?? 0;
				// The planner keeps this gap; a raise by hand went past it
				// (playtest 2026-11-27: Pacheon 19 at level 19).
				const cap = masteryCap( p.level ?? 1, savedBuild( ctx.store, rt.character )?.gap );
				if ( before >= cap && !a.past_gap ) {
					return fail(
						`${
							masteryName( id )
						} ${before} is at its cap ${cap} for level ${p.level}: the build holds every mastery that far under the character (sro-build), so do not raise it (sro_build applies the plan). Only if the player explicitly asks, call sro_train again with past_gap=true.`
					);
				}
				c.command( { kind: "mastery-train", id } );
				const done = await c.sleepUntil(
					() =>
						(c.gameplay?.progression?.masteries.find( m => m.id === id )?.level ?? 0) > before ||
						!!c.gameplay?.trainingError,
					6000
				);
				if ( !done || c.gameplay?.trainingError ) {
					return fail(
						`Mastery training refused${
							c.gameplay?.trainingError ? `: ${String( c.gameplay.trainingError )}` : ""
						}.`
					);
				}
				return ok(
					`${masteryName( id )} is now level ${before + 1}. SP left: ${c.gameplay?.progression?.skillPoints}.`
				);
			}
			const id = resolveLearnable( c, a.skill! );
			const row = c.gameplay?.skillCatalog?.find( r => r.id === id );
			if ( id === undefined || !row ) {
				return fail(
					`No learnable skill matches "${a.skill}". Call sro_train without arguments for the list.`
				);
			}
			const reason = skillTrainingReason( row, c.gameplay?.skills ?? [], c.gameplay?.skillCatalog ?? [], p );
			if ( reason ) return fail( `${nameForSkill( row.name )}: ${reason}.` );
			c.command( { kind: "skill-train", id } );
			const done = await c.sleepUntil(
				() => (c.gameplay?.skills ?? []).includes( id ) || !!c.gameplay?.trainingError,
				6000
			);
			if ( !done || c.gameplay?.trainingError ) {
				return fail(
					`Skill training refused${
						c.gameplay?.trainingError ? `: ${String( c.gameplay.trainingError )}` : ""
					}.`
				);
			}
			return ok(
				`Learned ${nameForSkill( row.name )} (id ${id}). SP left: ${c.gameplay?.progression?.skillPoints}.`
			);
		} )
	);

	server.registerTool(
		"sro_chat",
		{
			title: "Chat",
			description:
				"Say something in public chat, whisper a player, or talk to party/guild. Limited to one line every few seconds, 120 characters, no repeats.",
			inputSchema: {
				text: z.string().min( 1 ).max( 200 ),
				channel: z.enum( [ "all", "whisper", "party", "guild" ] ).default( "all" ),
				to: z.string().optional().describe( "Whisper recipient" )
			}
		},
		guard( ( a: { text: string; channel: keyof typeof CHANNEL_IDS; to?: string; } ) => {
			const { c } = requireWorld( ctx );
			if ( a.channel === "whisper" && !a.to ) return fail( "A whisper needs `to`." );
			const refusal = ctx.chat.check( a.text, Date.now() );
			if ( refusal ) return fail( refusal );
			c.command( {
				kind: "chat",
				channel: CHANNEL_IDS[a.channel],
				text: a.text,
				...(a.to ? { target: a.to } : {})
			} );
			ctx.chat.record( a.text, Date.now() );
			return ok( `Said in ${chatChannelName( CHANNEL_IDS[a.channel] )}: ${a.text}` );
		} )
	);

	server.registerTool(
		"sro_command",
		{
			title: "Raw gameplay command (advanced)",
			description:
				`Send a client gameplay command as JSON, exactly as the game UI would, for things no dedicated tool covers. Allowed kinds: ${
					[ ...RAW_ALLOWED ].join( ", " )
				}. Anything that could trade, give away, destroy or spend, or reach another player is refused unless the owner allows it.`,
			inputSchema: {
				command: z.record( z.string(), z.unknown() ).describe( 'e.g. {"kind":"quest-reward","refId":2}' )
			}
		},
		guard( ( { command }: { command: Record<string, unknown>; } ) => {
			const { c } = requireWorld( ctx );
			if ( typeof command.kind !== "string" ) return fail( "command.kind is required." );
			const refusal = rawCommandRefusal( command.kind, env.SRO_MCP_ALLOW_RAW ) ??
				rawTargetRefusal( command as { kind: string; gid?: unknown; }, gid => c.entities.get( gid )?.kind );
			if ( refusal ) return fail( refusal );
			if ( command.kind === "chat" ) return fail( "Use sro_chat for chat." );
			c.command( command as never );
			return ok( `Sent ${command.kind}.` );
		} )
	);
}
