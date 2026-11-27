/*
===========================================================================

tools-guide.ts - knowledge tools: where to hunt, how to grow

sro_guide answers from the shard's own data, computed for the character
(guide.ts); sro_build keeps the character's build plan and spends its
points by it. The model decides; these tools make sure it decides from
facts about this shard rather than from memories of other versions.

===========================================================================
*/
import { z } from "zod";
import { createSkillTrainingContext, masteryTrainingReason } from "@/engine/foundation/gameplay/skill-catalog";
import { placePoints } from "./actions";
import { MODE_GOLD, PICKUP_BAND, pickupOn } from "./pets";
import type { HeadlessClient } from "./client";
import { fail, fmtPoint, guard, ok, requireWorld, type Ctx } from "./context";
import { direction, fromWorld } from "./geo";
import {
	BUILDS,
	buildByKey,
	huntAreas,
	type HuntSkips,
	parseAtlas,
	planBuild,
	type AtlasEntry,
	type BuildStep,
	type HuntArea,
	type SavedBuild,
	type SkillRowView,
	type StatStyle
} from "./guide";
import { masteryCost, masteryName, masterySearch, nameForRef, nameForSkill, text, zoneName } from "./names";
import type { Runtime } from "./runtime";
import { gearGuide } from "./tools-gear";
import type { QuestCatalog } from "./quests";
import { questGuide } from "./tools-quest";

const ATLAS_FETCH_TIMEOUT_MS = 15000;
const ROUTE_CHECKS = 3;
// Areas farther than this are another region's business: travel (a teleport
// or a town of that region) comes first. The route planner is asked only
// about areas within ROUTE_CHECK_MAX, a walk it answers in time.
const DEFAULT_MAX_DISTANCE = 3000;
const ROUTE_CHECK_MAX = 2000;
const WALK_SPEED = 5;
// Where supply trips buy potions: the hunt guide weighs each area's walk to the nearest one.
const SUPPLY_NPC = "Herbalist";
const STAT_PRESS_GAP_MS = 150;
const TRAIN_WAIT_MS = 6000;
const APPLY_ROUNDS = 4;

let atlasCache: { url: string; entries: AtlasEntry[]; } | null = null;

/*
================
loadAtlas

The atlas the shard published with this world session (a public,
content-addressed file), fetched once per URL.
================
*/
export async function loadAtlas( c: HeadlessClient ): Promise<AtlasEntry[]> {
	const source = c.session?.huntingGuide;
	if ( !source?.url ) throw new Error( "This shard did not publish a hunting atlas with the world session." );
	if ( atlasCache?.url === source.url ) return atlasCache.entries;
	const controller = new AbortController();
	const timer = setTimeout( () => controller.abort(), ATLAS_FETCH_TIMEOUT_MS );
	try {
		const response = await fetch( source.url, { signal: controller.signal } );
		if ( !response.ok ) throw new Error( `The hunting atlas could not be fetched (HTTP ${response.status}).` );
		const entries = parseAtlas( await response.json() );
		atlasCache = { url: source.url, entries };
		return entries;
	} finally {
		clearTimeout( timer );
	}
}

function speciesName( s: { refObjId: number; name: string; nameKey: string; } ): string {
	return text( s.nameKey ) ?? nameForRef( s.refObjId, s.name ) ?? s.name;
}

/*
================
routeCheck

Whether the server's planner finds a walk from here to the area, and how
long it is: the same planner sro_move walks with.
================
*/
async function routeCheck( ctx: Ctx, c: HeadlessClient, area: HuntArea ): Promise<string> {
	if ( !ctx.nav.available() ) return "route not checked (no route service)";
	const here = c.localPosition();
	if ( !here ) return "route not checked (own position unknown)";
	const target = fromWorld( area.center.x, area.center.y, here.height );
	const pose = ( p: { regionId: number; x: number; y: number; z: number; } ) => ({
		region: p.regionId,
		x: p.x,
		y: p.y,
		z: p.z
	});
	const ground = await ctx.nav.ask( { op: "height", at: pose( target ) } );
	const to = { ...pose( target ), y: ground.ok && ground.height !== undefined ? ground.height : here.height };
	const route = await ctx.nav.ask( { op: "route", smooth: true, from: pose( here.wire ), to } );
	if ( !route.ok || !route.points?.length ) return `no route found${route.error ? ` (${route.error})` : ""}`;
	return `route ok, ${route.points.length} ${route.points.length === 1 ? "leg" : "legs"}`;
}

/*
================
huntGuide
================
*/
async function huntGuide(
	ctx: Ctx,
	c: HeadlessClient,
	a: {
		level?: number;
		x?: number;
		y?: number;
		below: number;
		above: number;
		limit: number;
		check_routes: boolean;
		max_distance?: number;
	}
): Promise<string> {
	const here = c.localPosition();
	const level = a.level ?? c.gameplay?.progression?.level ?? c.localEntity()?.level;
	if ( !level ) throw new Error( "The character's level is not known yet." );
	const from = a.x !== undefined && a.y !== undefined ?
		{ x: a.x, y: a.y, dungeon: false } :
		here?.point;
	if ( !from ) throw new Error( "Own position is not known yet; give x and y." );
	const atlas = await loadAtlas( c );
	const maxDistance = a.max_distance ?? DEFAULT_MAX_DISTANCE;
	const skipped: HuntSkips = { stronger: 0, sparse: 0, far: 0 };
	const areas = huntAreas(
		atlas,
		{ level, from, below: a.below, above: a.above, limit: a.limit, maxDistance, supply: placePoints( SUPPLY_NPC ) },
		skipped
	);
	const lo = Math.max( 1, level - a.below );
	if ( !areas.length ) {
		return `No hunting area within ${maxDistance} units holds monsters of level ${lo}-${
			level + a.above
		} without stronger ones beside them (left out: ${skipped.stronger} beside stronger monsters, ${skipped.sparse} lone spawn points, ${skipped.far} too far). Widen below/above or max_distance (0 = anywhere), or search from another town (x, y).`;
	}
	// A grab pet that loots gold takes every drop: the character walking
	// after gold beside it only loses fighting time (owner, 2026-11-27).
	const petLoots = (c.gameplay?.cosRecords ?? []).some( r =>
		r.band === PICKUP_BAND && pickupOn( r.commandMode ) && ((r.commandMode ?? 0) & MODE_GOLD) !== 0
	);
	const lines = [
		`Hunting areas for level ${level} (monsters ${lo}-${level + a.above}) within ${maxDistance || "any"} units of ${
			fmtPoint( from )
		}. Source: the shard's spawn atlas (${atlas.length} species). Best first:`
	];
	for ( const [i, area] of areas.entries() ) {
		const zone = zoneName( area.regionId );
		const species = area.species.slice( 0, 4 ).map( s => `${speciesName( s )} lv${s.level} x${s.anchors}` ).join(
			", "
		);
		const route = a.check_routes && i < ROUTE_CHECKS && area.distance <= ROUTE_CHECK_MAX ?
			`; ${await routeCheck( ctx, c, area )}` :
			"";
		const seconds = Math.round( area.distance / WALK_SPEED );
		lines.push(
			`${i + 1}. ${zone ? `${zone} ` : ""}${
				fmtPoint( area.center )
			}: ${area.anchors} spawn points (${species}). ${Math.round( area.distance )} units ${
				direction( from, area.center )
			} (about ${seconds < 90 ? `${seconds} s` : `${Math.round( seconds / 60 )} min`} on foot${route})${
				area.supplyDistance !== undefined ?
					`; ${SUPPLY_NPC} ${Math.round( area.supplyDistance )} units from it` :
					""
			}.`,
			`   sro_hunt_start center_x=${Math.round( area.center.x )} center_y=${
				Math.round( area.center.y )
			} radius=${area.radius}${petLoots ? " loot=false" : ""}`
		);
	}
	lines.push(
		"Spawn points are where monsters appear, not how many are alive now; other players may hunt there too. Areas with monsters above the window beside them are left out."
	);
	return lines.join( "\n" );
}

// ============================================================================
// skills

/*
================
skillsGuide

The learned skills sorted for a hunt: attacks (area ones marked, the
highest level first), buffs to keep up, passives (nothing to do), with
the hunt call that uses them. The runtime already fights with the attacks
when no list is given; the buffs it only keeps up when named.
================
*/
function skillsGuide( c: HeadlessClient ): string {
	const g = c.gameplay;
	const learned = new Set( g?.skills ?? [] );
	const rows = (g?.skillCatalog ?? []).filter( r => learned.has( r.id ) && !r.basicAttack );
	if ( !rows.length ) return "No skills learned yet: see sro_build (or sro_train) to learn some.";
	// One row per skill line: the highest level learned.
	const best = new Map<string, typeof rows[number]>();
	for ( const r of rows ) {
		const line = r.name.replace( /_\d+$/, "" );
		const had = best.get( line );
		if ( !had || r.level > had.level ) best.set( line, r );
	}
	const list = [ ...best.values() ];
	const attacks = list.filter( r => !r.passive && r.targetRequired && !r.targetSelf ).sort( ( a, b ) =>
		(b.targets ?? 1) - (a.targets ?? 1) || b.level - a.level
	);
	const buffs = list.filter( r => !r.passive && !(r.targetRequired && !r.targetSelf) );
	const passives = list.filter( r => r.passive );
	const fmt = ( r: typeof rows[number] ) =>
		`${r.id} ${nameForSkill( r.name )} lv${r.level}${(r.targets ?? 1) > 1 ? ` [area x${r.targets}]` : ""}${
			r.mp ? `, ${r.mp} MP` : ""
		}${r.cooldownMs ? `, cooldown ${Math.round( r.cooldownMs / 100 ) / 10} s` : ""}`;
	const lines: string[] = [];
	if ( attacks.length ) lines.push( "Attacks (area first, then by level):", ...attacks.map( r => `  ${fmt( r )}` ) );
	if ( buffs.length ) {
		lines.push(
			"Buffs and other skills (keep buffs up between fights):",
			...buffs.map( r => `  ${fmt( r )}` )
		);
	}
	if ( passives.length ) {
		lines.push( `Passives (always on): ${passives.map( r => nameForSkill( r.name ) ).join( ", " )}` );
	}
	lines.push(
		`Hunt with them: sro_hunt_start ... skills=[${attacks.map( r => r.id ).join( ", " )}] buffs=[${
			buffs.map( r => r.id ).join( ", " )
		}]`,
		"Leave out a buff that is a heal or a resurrection: the runtime casts buffs whenever they lapse."
	);
	return lines.join( "\n" );
}

// ============================================================================
// builds

function savedBuild( ctx: Ctx, rt: Runtime ): SavedBuild | undefined {
	const saved = ctx.store.loadRecord<SavedBuild>( "builds", rt.character );
	if ( !saved || !Array.isArray( saved.masteries ) || !saved.masteries.length ) return undefined;
	// A catalogue build saved before it gained a mastery keeps what it has and
	// gains the new one at the end (2026-11-27: the Chinese builds went from two
	// masteries to the community's three). Any other change waits for the player.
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

function planFor( c: HeadlessClient, build: SavedBuild ): BuildStep[] {
	const p = c.gameplay?.progression;
	if ( !p ) return [];
	return planBuild(
		build,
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
	);
}

function stepText( c: HeadlessClient, s: BuildStep ): string {
	if ( s.kind === "stat" ) return `${s.points} stat point(s) on ${s.stat.toUpperCase()}`;
	if ( s.kind === "mastery" ) return `${masteryName( s.id )} to level ${s.toLevel} (${s.cost} SP)`;
	const row = c.gameplay?.skillCatalog?.find( r => r.id === s.id );
	return `learn ${nameForSkill( row?.name )} lv${row?.level ?? "?"} [${s.what}] (id ${s.id}, ${s.cost} SP)`;
}

function buildText( c: HeadlessClient, build: SavedBuild | undefined ): string {
	const p = c.gameplay?.progression;
	const lines: string[] = [];
	if ( !build ) {
		lines.push( "No build is saved for this character. Choose one with the player, then sro_build action=set:" );
		for ( const b of BUILDS ) {
			lines.push(
				`  ${b.key}: ${b.name}. Weapon: ${b.weapon}. ${b.notes} Masteries: ${
					b.masteries.map( masteryName ).join( " > " )
				}.`
			);
		}
		lines.push( "Or set masteries=[...] and stats=str|int|hybrid for a custom build." );
		return lines.join( "\n" );
	}
	const def = buildByKey( build.key );
	lines.push(
		`Build: ${def?.name ?? `custom (${build.masteries.map( masteryName ).join( " > " )}, ${build.stats})`}.`,
		`Level ${p?.level ?? "?"}, SP ${p?.skillPoints ?? 0}, stat points ${p?.statPoints ?? 0}. Masteries: ${
			build.masteries.map( id => `${masteryName( id )} ${p?.masteries.find( m => m.id === id )?.level ?? 0}` )
				.join(
					", "
				)
		}.`
	);
	const steps = planFor( c, build );
	if ( !steps.length ) {
		lines.push( "Nothing to spend now: the next step needs more SP or a higher level (see sro_train)." );
	} else {
		lines.push( "Next steps (sro_build action=apply does them):" );
		for ( const s of steps ) lines.push( `  - ${stepText( c, s )}` );
	}
	if ( def ) lines.push( `Notes: ${def.notes}` );
	return lines.join( "\n" );
}

/*
================
applyBuild

Spend points by the plan, a few rounds, since a learned skill or a
mastery level opens the next step. Each command waits for the server's
answer; a refusal ends the run with the reason.
================
*/
async function applyBuild( c: HeadlessClient, build: SavedBuild ): Promise<string> {
	const done: string[] = [];
	for ( let round = 0; round < APPLY_ROUNDS; round++ ) {
		const steps = planFor( c, build );
		if ( !steps.length ) break;
		let progressed = false;
		for ( const s of steps ) {
			const p = c.gameplay?.progression;
			if ( !p ) break;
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
					done.push( `${spent} point(s) on ${s.stat.toUpperCase()}` );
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
					done.push(
						`stopped: ${masteryName( s.id )} refused${
							c.gameplay?.trainingError ? ` (${String( c.gameplay.trainingError )})` : ""
						}`
					);
					return done.join( "; " );
				}
				done.push( `${masteryName( s.id )} -> ${before + 1}` );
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
				done.push( `learned ${stepText( c, s ).replace( /^learn /, "" )}` );
				progressed = true;
			}
		}
		if ( !progressed ) break;
	}
	return done.length ? done.join( "; " ) : "Nothing was spent.";
}

function resolveMasteryId( c: HeadlessClient, value: number | string ): number | undefined {
	const masteries = c.gameplay?.progression?.masteries ?? [];
	if ( typeof value === "number" || /^\d+$/.test( String( value ) ) ) {
		const id = Number( value );
		return masteries.some( m => m.id === id ) ? id : undefined;
	}
	const wanted = String( value ).toLowerCase();
	return masteries.find( m => masterySearch( m.id ).includes( wanted ) )?.id;
}

// ============================================================================

export function registerGuideTools( ctx: Ctx, quests: QuestCatalog ) {
	const { server } = ctx;

	server.registerTool(
		"sro_guide",
		{
			title: "Game guide",
			description:
				"Facts about this shard computed for your character. topic=hunt: the best hunting areas for your level near you (from the shard's spawn atlas), with a ready sro_hunt_start call and a route check. topic=build: your saved build and the next points to spend (same as sro_build). topic=skills: your learned skills sorted for a hunt (attacks, buffs, passives) with the sro_hunt_start call that uses them. topic=gear: worn gear against the bag and the open shop, by your build, with the sro_equip or sro_shop_buy call for each upgrade. topic=quest: the quests the server would offer you now (its own counts and rewards), givers, where the monsters are.",
			inputSchema: {
				topic: z.enum( [ "hunt", "build", "skills", "gear", "quest" ] ),
				level: z.number().int().min( 1 ).max( 140 ).optional().describe(
					"hunt: plan for this level (default yours)"
				),
				x: z.number().optional().describe( "hunt: search from here (default your position)" ),
				y: z.number().optional(),
				below: z.number().int().min( 0 ).max( 10 ).default( 2 ).describe(
					"hunt: lowest monster level = level - below"
				),
				above: z.number().int().min( 0 ).max( 6 ).default( 2 ).describe(
					"hunt: highest monster level = level + above"
				),
				limit: z.number().int().min( 1 ).max( 10 ).default( 5 ),
				check_routes: z.boolean().default( true ).describe( "hunt: ask the route planner about the top 3" ),
				max_distance: z.number().min( 0 ).max( 50000 ).optional().describe(
					"hunt: only areas this close (default 3000; 0 = anywhere)"
				)
			}
		},
		guard( async ( a: {
			topic: "hunt" | "build" | "skills" | "gear" | "quest";
			level?: number;
			x?: number;
			y?: number;
			below: number;
			above: number;
			limit: number;
			check_routes: boolean;
			max_distance?: number;
		} ) => {
			const { c, rt } = requireWorld( ctx );
			if ( a.topic === "hunt" ) return ok( await huntGuide( ctx, c, a ) );
			if ( a.topic === "skills" ) return ok( skillsGuide( c ) );
			if ( a.topic === "gear" ) return ok( gearGuide( c, savedBuild( ctx, rt ) ) );
			if ( a.topic === "quest" ) return ok( await questGuide( c, quests, a.limit ) );
			return ok( buildText( c, savedBuild( ctx, rt ) ) );
		} )
	);

	server.registerTool(
		"sro_build",
		{
			title: "Build plan",
			description:
				"The character's build: which masteries to raise and how to spend stat points. action=show (default): the plan and the next steps. action=set: save a build by key (bicheon, pacheon, force, heuksal, nuker, warrior, cleric) or by masteries + stats; agree it with the player first, it is kept across sessions. action=apply: spend stat points, mastery levels and skills by the plan now (call after level-ups).",
			inputSchema: {
				action: z.enum( [ "show", "set", "apply" ] ).default( "show" ),
				build: z.string().optional().describe( "set: a build key" ),
				masteries: z.array( z.union( [ z.number().int(), z.string() ] ) ).max( 3 ).optional().describe(
					"set: a custom build's masteries, most important first"
				),
				stats: z.enum( [ "str", "int", "hybrid" ] ).optional().describe( "set: how stat points are spent" )
			}
		},
		guard(
			async (
				a: {
					action: "show" | "set" | "apply";
					build?: string;
					masteries?: (number | string)[];
					stats?: StatStyle;
				}
			) => {
				const { c, rt } = requireWorld( ctx );
				if ( a.action === "set" ) {
					let next: SavedBuild;
					if ( a.build ) {
						const def = buildByKey( a.build );
						if ( !def ) {
							return fail( `No build "${a.build}". Keys: ${BUILDS.map( b => b.key ).join( ", " )}.` );
						}
						const owned = new Set( (c.gameplay?.progression?.masteries ?? []).map( m => m.id ) );
						if ( owned.size && !def.masteries.every( id => owned.has( id ) ) ) {
							return fail( `${def.name} uses masteries this character's race cannot learn.` );
						}
						next = { key: def.key, masteries: def.masteries, stats: a.stats ?? def.stats };
					} else if ( a.masteries?.length ) {
						const ids: number[] = [];
						for ( const m of a.masteries ) {
							const id = resolveMasteryId( c, m );
							if ( id === undefined ) return fail( `No mastery of this character matches "${m}".` );
							ids.push( id );
						}
						next = { key: "custom", masteries: ids, stats: a.stats ?? "str" };
					} else {
						return fail( "Give build=<key> or masteries=[...]." );
					}
					ctx.store.saveRecord( "builds", rt.character, next );
					return ok( `Saved.\n${buildText( c, next )}` );
				}
				const build = savedBuild( ctx, rt );
				if ( a.action === "apply" ) {
					if ( !build ) return fail( buildText( c, undefined ) );
					const result = await applyBuild( c, build );
					return ok( `${result}\n\n${buildText( c, build )}` );
				}
				return ok( buildText( c, build ) );
			}
		)
	);
}
