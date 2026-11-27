/*
===========================================================================

growth.ts - spending SP and stat points by the character's saved build

The build a player agreed on is kept in the store (sro_build action=set);
planBuild (guide.ts) says what to spend next from the progression the
client simulation holds. This module joins the two and sends the
training commands. It has two callers: sro_build action=apply, and the
hunt, which applies the plan by itself between fights (runtime.ts
buildTick) so a mastery gap closes the moment the SP allows.

===========================================================================
*/
import { createSkillTrainingContext, masteryTrainingReason } from "@/engine/foundation/gameplay/skill-catalog";
import type { HeadlessClient } from "./client";
import {
	buildByKey,
	buildWait,
	planBuild,
	type BuildStep,
	type BuildWait,
	type PlanState,
	type SavedBuild,
	type SkillRowView
} from "./guide";
import { masteryCost, masteryName, nameForSkill } from "./names";
import type { Store } from "./store";

const STAT_PRESS_GAP_MS = 150;
const TRAIN_WAIT_MS = 6000;
const APPLY_ROUNDS = 4;

export interface BuildChange {
	readonly kind: BuildStep["kind"];
	// "Pacheon 9 -> 10 (12 SP)", "Learned Smash lv2 (8 SP)", "3 stat point(s) on STR".
	readonly text: string;
}

export interface BuildApplied {
	readonly changes: BuildChange[];
	// Why the run ended early: a mastery raise the server refused.
	readonly refused?: string;
}

/*
================
savedBuild

The build saved for a character. A catalogue build saved before it gained
a mastery keeps what it has and gains the new one at the end (2026-11-27:
the Chinese builds went from two masteries to the community's three). Any
other change waits for the player.
================
*/
export function savedBuild( store: Store | null, character: string ): SavedBuild | undefined {
	const saved = store?.loadRecord<SavedBuild>( "builds", character );
	if ( !saved || !Array.isArray( saved.masteries ) || !saved.masteries.length ) return undefined;
	const def = buildByKey( saved.key );
	if (
		def && def.masteries.length > saved.masteries.length &&
		saved.masteries.every( ( id, i ) => def.masteries[i] === id )
	) {
		return { ...saved, masteries: def.masteries };
	}
	return saved;
}

/*
================
learnableNow

The catalogue rows the client's rules allow with this progression, or
would allow with more SP or a higher mastery (the plan raises masteries
before it looks at skills).
================
*/
function learnableNow( c: HeadlessClient ): SkillRowView[] {
	const g = c.gameplay, p = g?.progression;
	if ( !g || !p ) return [];
	const learned = g.skills ?? [];
	const context = createSkillTrainingContext( learned, g.skillCatalog ?? [] );
	const out: SkillRowView[] = [];
	for ( const row of g.skillCatalog ?? [] ) {
		if ( !row.trainable || learned.includes( row.id ) ) continue;
		const reason = context.reason( row, p );
		if ( reason === null || reason === "Insufficient skill points" || reason === "Mastery level is too low" ) {
			out.push( row );
		}
	}
	return out;
}

// What planBuild and buildWait take after the build.
type PlanInputs = [
	state: PlanState,
	learnable: SkillRowView[],
	masteryRule: ( id: number, levelNow: number ) => { cost: number; reason?: string; }
];

/*
================
planInputs

The character's progression and the client's training rules, as
planBuild and buildWait take them. Undefined before the progression
arrives.
================
*/
function planInputs( c: HeadlessClient ): PlanInputs | undefined {
	const p = c.gameplay?.progression;
	if ( !p ) return undefined;
	return [
		{
			level: p.level ?? 1,
			skillPoints: p.skillPoints ?? 0,
			statPoints: p.statPoints ?? 0,
			masteries: p.masteries
		},
		learnableNow( c ),
		( id, levelNow ) => {
			// Judge the raise against a progression with the planned levels so far.
			const masteries = p.masteries.map( m => m.id === id ? { ...m, level: levelNow } : m );
			const reason = masteryTrainingReason(
				id,
				{ ...p, masteries, skillPoints: Number.MAX_SAFE_INTEGER },
				masteryCost
			);
			return {
				cost: levelNow === 0 ? 0 : masteryCost[levelNow] ?? Number.MAX_SAFE_INTEGER,
				reason: reason ?? undefined
			};
		}
	];
}

/*
================
planFor

planBuild with the character's progression and the client's training
rules. Only steps the points held pay for: empty means nothing to spend.
================
*/
export function planFor( c: HeadlessClient, build: SavedBuild ): BuildStep[] {
	const inputs = planInputs( c );
	return inputs ? planBuild( build, ...inputs ) : [];
}

/*
================
waitFor

buildWait for the character: what an empty plan is saving the SP for.
================
*/
export function waitFor( c: HeadlessClient, build: SavedBuild ): BuildWait {
	const inputs = planInputs( c );
	return inputs ? buildWait( build, ...inputs ) : {};
}

export function skillLabel( c: HeadlessClient, id: number ): string {
	const row = c.gameplay?.skillCatalog?.find( r => r.id === id );
	return `${nameForSkill( row?.name )} lv${row?.level ?? "?"}`;
}

export function stepText( c: HeadlessClient, s: BuildStep ): string {
	if ( s.kind === "stat" ) return `${s.points} stat point(s) on ${s.stat.toUpperCase()}`;
	if ( s.kind === "mastery" ) return `${masteryName( s.id )} to level ${s.toLevel} (${s.cost} SP)`;
	return `learn ${skillLabel( c, s.id )} [${s.what}] (id ${s.id}, ${s.cost} SP)`;
}

/*
================
applyBuild

Spend points by the plan, a few rounds, since a learned skill or a
mastery level opens the next step. Each command waits for the server's
answer; a refused mastery raise ends the run with the reason. stop()
true ends it between steps (the player took the controls).
================
*/
export async function applyBuild(
	c: HeadlessClient,
	build: SavedBuild,
	stop: () => boolean = () => false
): Promise<BuildApplied> {
	const changes: BuildChange[] = [];
	for ( let round = 0; round < APPLY_ROUNDS; round++ ) {
		const steps = planFor( c, build );
		if ( !steps.length ) break;
		let progressed = false;
		for ( const s of steps ) {
			const p = c.gameplay?.progression;
			if ( !p || stop() ) return { changes };
			if ( s.kind === "stat" ) {
				const before = p.statPoints ?? 0;
				const n = Math.min( s.points, before );
				for ( let i = 0; i < n; i++ ) {
					c.command( { kind: "stat-increase", stat: s.stat } );
					await c.sleepUntil( () => false, STAT_PRESS_GAP_MS );
				}
				await c.sleepUntil( () => (c.gameplay?.progression?.statPoints ?? 0) <= before - n, 3000 );
				const spent = before - (c.gameplay?.progression?.statPoints ?? 0);
				if ( spent > 0 ) {
					changes.push( { kind: "stat", text: `${spent} stat point(s) on ${s.stat.toUpperCase()}` } );
					progressed = true;
				}
			} else if ( s.kind === "mastery" ) {
				const before = p.masteries.find( m => m.id === s.id )?.level ?? 0;
				if ( before >= s.toLevel ) continue;
				c.command( { kind: "mastery-train", id: s.id } );
				const ok = await c.sleepUntil(
					() =>
						(c.gameplay?.progression?.masteries.find( m => m.id === s.id )?.level ?? 0) > before ||
						!!c.gameplay?.trainingError,
					TRAIN_WAIT_MS
				);
				if ( !ok || c.gameplay?.trainingError ) {
					const why = c.gameplay?.trainingError ? ` (${String( c.gameplay.trainingError )})` : "";
					return { changes, refused: `${masteryName( s.id )} refused${why}` };
				}
				changes.push( {
					kind: "mastery",
					text: `${masteryName( s.id )} ${before} -> ${before + 1} (${s.cost} SP)`
				} );
				progressed = true;
			} else {
				if ( (c.gameplay?.skills ?? []).includes( s.id ) ) continue;
				c.command( { kind: "skill-train", id: s.id } );
				const ok = await c.sleepUntil(
					() => (c.gameplay?.skills ?? []).includes( s.id ) || !!c.gameplay?.trainingError,
					TRAIN_WAIT_MS
				);
				if ( !ok || c.gameplay?.trainingError ) {
					// The plan is a guess at the server's rules: skip the row and go on.
					continue;
				}
				changes.push( { kind: "skill", text: `Learned ${skillLabel( c, s.id )} (${s.cost} SP)` } );
				progressed = true;
			}
		}
		if ( !progressed ) break;
	}
	return { changes };
}
