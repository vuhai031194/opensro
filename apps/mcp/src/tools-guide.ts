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
import { placePoints, walkOrigin } from "./actions";
import { RIDE_MIN_WALK, RIDING } from "./mount";
import { reachableAreas, walkScore, within } from "./areas";
import { EARLY_GAP, LATE_GAP, LATE_GAP_FROM, WEAPON_MASTERIES } from "./builds";
import type { FarmWindow } from "./farm";
import { Journeys, traveller, viaText } from "./travel";
import { MODE_GOLD, PICKUP_BAND, pickupOn } from "./pets";
import type { HeadlessClient } from "./client";
import { fail, fmtPoint, guard, ok, requireWorld, type Ctx } from "./context";
import { direction, distance, fromWorld, type WorldPoint } from "./geo";
import { applyBuild, planFor, savedBuild, skillLabel, stepText, waitFor } from "./growth";
import {
	BUILDS,
	buildByKey,
	type CatalogueRow,
	forecastBuild,
	type ForecastQuery,
	huntAreas,
	type HuntSkips,
	parseAtlas,
	type AtlasEntry,
	type HuntArea,
	type SavedBuild,
	type StatStyle
} from "./guide";
import { levelEconomy, masteryName, masterySearch, nameForRef, nameForSkill, text, zoneName } from "./names";
import { mergeTrouble, sharedTrouble } from "./runtime-escape";
import { gearGuide } from "./tools-gear";
import type { QuestCatalog } from "./quests";
import { questGuide } from "./tools-quest";

const ATLAS_FETCH_TIMEOUT_MS = 15000;
// Areas farther than this are another region's business: travel (a teleport
// or a town of that region) comes first.
const DEFAULT_MAX_DISTANCE = 3000;
// A failure this far past an area's radius still counts against it.
const FAILED_NEAR = 30;
// The areas ranked before the walks to them are asked (areas.ts), and how
// long one guide call waits for those answers: a tool answers within 50 s.
const GUIDE_CANDIDATES = 12;
const GUIDE_ROUTE_MS = 25000;
// All of a call's questions share that time; past it a part still gets this
// little, for what is already known. Asked from a far point the walls, two
// rounds of walks and each area's way took two minutes together, and the
// model's call timed out (play, 2026-12-03).
const GUIDE_LEAST_MS = 300;
// The wall check: a straight line from an area's centre to each of its spawn
// points, through the route service's clip. An area whose monsters stand
// behind walls or ledges keeps the hunt shooting at what it cannot reach
// (playtest, 2026-11-27: the Qin-Shi Tomb entrance, "Cannot attack due to
// an obstacle" over and over). The best WALL_CHECKS areas are checked, at
// most WALL_CHECK_POINTS points each.
const WALL_CHECKS = 6;
const WALL_CHECK_POINTS = 10;
// Spawn points behind walls cut the score by this much per share blocked.
const WALL_PENALTY = 0.9;
const WALK_SPEED = 5;
// Ridden (mount.ts), measured live with a Pegasus on a 1,773 unit trip.
const RIDE_SPEED = 12;
// Where supply trips buy potions: the hunt guide weighs each area's walk to the nearest one.
const SUPPLY_NPC = "Herbalist";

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
wallShare

The share of an area's spawn points (up to WALL_CHECK_POINTS) that a
straight line from its centre does not reach: walls, ledges, closed
gates. Undefined when the route service cannot answer.
================
*/
async function wallShare( ctx: Ctx, area: HuntArea ): Promise<number | undefined> {
	const ground = async ( p: { x: number; y: number; } ) => {
		const wire = fromWorld( p.x, p.y, 0 );
		const pose = { region: wire.regionId, x: wire.x, y: 0, z: wire.z };
		const h = await ctx.nav.ask( { op: "height", at: pose } );
		return h.ok && h.height !== undefined ? { ...pose, y: h.height } : undefined;
	};
	const from = await ground( area.center );
	if ( !from ) return undefined;
	const points = area.points.slice( 0, WALL_CHECK_POINTS );
	let checked = 0, blocked = 0;
	for ( const p of points ) {
		const to = await ground( p );
		if ( !to ) continue;
		const clip = await ctx.nav.ask( { op: "clip", from, to } );
		if ( !clip.ok ) continue;
		checked++;
		if ( clip.clear === false ) blocked++;
	}
	return checked ? blocked / checked : undefined;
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
		below?: number;
		above?: number;
		limit: number;
		check_routes: boolean;
		max_distance?: number;
	},
	// The town last stood in, where walks to areas start (runtime).
	home: WorldPoint | undefined,
	// The monster levels the character's gear allows (farm.ts).
	windowFor: ( level: number ) => FarmWindow,
	// Where walks, patrols and fights failed this session: areas there go last.
	failed: readonly WorldPoint[] = []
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
	const origin = a.x !== undefined ? from : walkOrigin( c, home ) ?? from;
	const window = windowFor( level );
	const below = a.below ?? window.below, above = a.above ?? window.above;
	const ranked = huntAreas(
		atlas,
		{
			level,
			from: origin,
			below,
			above,
			sweet: window.sweet,
			limit: Math.max( a.limit, GUIDE_CANDIDATES ),
			maxDistance,
			supply: placePoints( SUPPLY_NPC )
		},
		skipped
	);
	const until = Date.now() + GUIDE_ROUTE_MS, left = () => Math.max( GUIDE_LEAST_MS, until - Date.now() );
	const walls = new Map<HuntArea, number>();
	if ( ctx.nav.available() ) {
		for ( const area of ranked.slice( 0, WALL_CHECKS ) ) {
			const share = await within( wallShare( ctx, area ), left() / WALL_CHECKS );
			if ( share !== undefined ) walls.set( area, share );
		}
	}
	const open = ( area: HuntArea ) => 1 - WALL_PENALTY * (walls.get( area ) ?? 0);
	const sorted = [ ...ranked ].sort( ( x, y ) => y.score * open( y ) - x.score * open( x ) );
	// Only areas a walk reaches (a ferry or gate on the way) are offered,
	// ranked by that walk.
	const journeys = ctx.walks ? new Journeys( ctx.walks ) : undefined;
	const reachFrom = ( start: WorldPoint ) =>
		reachableAreas( sorted, start, journeys!.lengthFor( () => traveller( c ) ), {
			want: a.limit,
			budgetMs: left()
		} );
	let reach = a.check_routes && journeys ? await reachFrom( origin ) : undefined;
	// Nothing a walk reaches from the town last stood in: from here, then.
	// A character in the field was told no area at all, all of them
	// measured from a town it was not in (playtest, 2026-11-30).
	if ( reach && !reach.reached.length && here && distance( here.point, origin ) > 1 ) {
		const fromHere = await reachFrom( here.point );
		if ( fromHere.reached.length ) reach = fromHere;
	}
	const walkOf = new Map( (reach?.reached ?? []).map( r => [ r.area, r.walk ] ) );
	const walked = ( area: HuntArea ) => {
		const walk = walkOf.get( area );
		return (walk === undefined ? area.score : walkScore( area, walk )) * open( area );
	};
	const failedAt = ( area: HuntArea ) => failed.some( p => distance( p, area.center ) <= area.radius + FAILED_NEAR );
	const offered = reach ?
		[
			...[ ...walkOf.keys() ].sort( ( x, y ) => walked( y ) - walked( x ) ),
			...sorted.filter( x => reach.unchecked.includes( x ) )
		] :
		sorted;
	const areas = [ ...offered.filter( x => !failedAt( x ) ), ...offered.filter( failedAt ) ].slice( 0, a.limit );
	const unreached = reach?.unreached.length ?
		`Left out, out of reach even by ferry or gate: ${
			reach.unreached.map( x => fmtPoint( x.center ) ).join( ", " )
		}.` :
		"";
	const lo = Math.max( 1, level - below );
	if ( !areas.length && unreached ) {
		return `No hunting area for level ${level} that a walk reaches from ${fmtPoint( origin )}. ${unreached}`;
	}
	if ( !areas.length ) {
		return `No hunting area within ${maxDistance} units holds monsters of level ${lo}-${
			level + above
		} without stronger ones beside them (left out: ${skipped.stronger} beside stronger monsters, ${skipped.sparse} lone spawn points, ${skipped.far} too far). Widen below/above or max_distance (0 = anywhere), or search from another town (x, y).`;
	}
	// A grab pet that loots gold takes every drop: the character walking
	// after gold beside it only loses fighting time (owner, 2026-11-27).
	const petLoots = (c.gameplay?.cosRecords ?? []).some( r =>
		r.band === PICKUP_BAND && pickupOn( r.commandMode ) && ((r.commandMode ?? 0) & MODE_GOLD) !== 0
	);
	const lines = [
		`Hunting areas for level ${level} (monsters ${lo}-${level + above}) within ${maxDistance || "any"} units of ${
			fmtPoint( from )
		}. Source: the shard's spawn atlas (${atlas.length} species). Best first:`
	];
	for ( const [i, area] of areas.entries() ) {
		const zone = zoneName( area.regionId );
		const species = area.species.slice( 0, 4 ).map( s => `${speciesName( s )} lv${s.level} x${s.anchors}` ).join(
			", "
		);
		const walk = walkOf.get( area );
		const units = walk ?? area.distance, ridden = RIDING && units >= RIDE_MIN_WALK;
		const seconds = Math.round( units / (ridden ? RIDE_SPEED : WALK_SPEED) );
		const time = `about ${seconds < 90 ? `${seconds} s` : `${Math.round( seconds / 60 )} min`}${
			ridden ? " riding" : ""
		}`;
		const journey = walk !== undefined && journeys ?
			await within( journeys.plan( origin, area.center, traveller( c ) ), left() ) :
			undefined;
		const by = journey?.via ? ` by ${viaText( journey.via )}` : "";
		const way = walk !== undefined ?
			`a walk of ${Math.round( walk )} units from ${fmtPoint( origin )}${by}, ${time}` :
			`${time} in a straight line${reach ? "; walk not checked yet, ask again" : ""}`;
		lines.push(
			`${i + 1}. ${zone ? `${zone} ` : ""}${
				fmtPoint( area.center )
			}: ${area.anchors} spawn points (${species}). ${Math.round( distance( from, area.center ) )} units ${
				direction( from, area.center )
			} (${way})${
				area.supplyDistance !== undefined ?
					`; ${SUPPLY_NPC} ${Math.round( area.supplyDistance )} units from it` :
					""
			}${
				(walls.get( area ) ?? 0) >= 0.3 ?
					`; ${
						Math.round( (walls.get( area ) ?? 0) * 100 )
					}% of its spawn points are behind walls or ledges from the centre` :
					""
			}${failedAt( area ) ? "; a walk, patrol or fight there failed lately" : ""}.`,
			`   sro_hunt_start center_x=${Math.round( area.center.x )} center_y=${
				Math.round( area.center.y )
			} radius=${area.radius}${petLoots ? " loot=false" : ""}`
		);
	}
	// How much the trouble spots weigh shows, should they come to shut out
	// too much (playtest, 2026-11-30).
	const troubled = offered.filter( failedAt ).length;
	if ( troubled ) {
		lines.push(
			`${troubled} of the ${offered.length} fields found lie by a place where a walk, patrol or fight failed lately (this character's or another's): listed last.`
		);
	}
	if ( unreached ) lines.push( unreached );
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
the hunt call that uses them. With no list given the runtime fights with
the attacks and keeps up the learned imbue and buffs by itself. A STR
build's force attacks are listed apart, never in the hunt call (owner,
2026-12-01: weapon skills attack, force skills buff).
================
*/
function skillsGuide( c: HeadlessClient, str = false ): string {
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
	// By level: the catalogue's targets field is a mask of target groups
	// (SKILL_TARGET_* bits), not a count, and read as one it tagged every
	// attack "area x14" (sro-94, 2026-11-30).
	const aimed = list.filter( r => !r.passive && r.targetRequired && !r.targetSelf ).sort( ( a, b ) =>
		b.level - a.level
	);
	const forceAttack = ( r: typeof rows[number] ) => str && !!r.masteries?.some( m => !WEAPON_MASTERIES.has( m.ID ) );
	const attacks = aimed.filter( r => !forceAttack( r ) ), forced = aimed.filter( forceAttack );
	const buffs = list.filter( r => !r.passive && !(r.targetRequired && !r.targetSelf) );
	const passives = list.filter( r => r.passive );
	const fmt = ( r: typeof rows[number] ) =>
		`${r.id} ${nameForSkill( r.name )} lv${r.level}${r.mp ? `, ${r.mp} MP` : ""}${
			r.cooldownMs ? `, cooldown ${Math.round( r.cooldownMs / 100 ) / 10} s` : ""
		}`;
	const lines: string[] = [];
	if ( attacks.length ) lines.push( "Attacks (by level):", ...attacks.map( r => `  ${fmt( r )}` ) );
	if ( forced.length ) {
		lines.push(
			"Force attacks a STR build does not use (its weapon's skills attack; the force masteries are for their buffs):",
			...forced.map( r => `  ${fmt( r )}` )
		);
	}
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
		"Both lists may be left out: the runtime picks the attacks and keeps one imbue and the other buffs up. A list you give is used as it is, so leave out heals and resurrections."
	);
	return lines.join( "\n" );
}

// ============================================================================
// builds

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
	// The saved stats, not the preset's: a Force build saved 1:1 read "pure INT"
	// (playtest, 2026-11-30).
	const style = build.stats === "hybrid" ? "hybrid" : `pure ${build.stats.toUpperCase()}`;
	lines.push(
		`Build: ${
			def?.name.replace( /pure (STR|INT)/, style ) ??
				`custom (${build.masteries.map( masteryName ).join( " > " )}, ${build.stats})`
		}.${build.stats === "hybrid" ? ` STR : INT ${(build.ratio ?? [ 1, 1 ]).join( " : " )}.` : ""}${
			build.shopGear === false ? " Shop gear buying is off." : ""
		}`,
		`Level ${p?.level ?? "?"}, SP ${p?.skillPoints ?? 0}, stat points ${p?.statPoints ?? 0}. Masteries: ${
			build.masteries.map( id => `${masteryName( id )} ${p?.masteries.find( m => m.id === id )?.level ?? 0}` )
				.join(
					", "
				)
		}.`
	);
	const steps = planFor( c, build );
	if ( !steps.length ) {
		const wait = waitFor( c, build );
		lines.push(
			wait.next ?
				"Nothing more to spend now. The SP is saved on purpose, and the hunt spends it by itself once it is enough; do not spend it by hand with sro_train." :
				"Nothing more to spend now: no further skill or mastery of the build opens at this level. SP builds up until one does, and the hunt spends it by itself; do not spend it by hand with sro_train."
		);
		if ( wait.next ) {
			const { mastery, skill, cost } = wait.next;
			const goal = [
				mastery ? `${masteryName( mastery.id )} to level ${mastery.toLevel}` : "",
				skill ? `learn ${skillLabel( c, skill.id )} [${skill.what}] (id ${skill.id})` : ""
			].filter( Boolean ).join( ", then " );
			lines.push( `  - Saving for: ${goal}; SP ${p?.skillPoints ?? 0} of ${cost}.` );
		}
		if ( wait.held ) {
			lines.push(
				`  - ${
					masteryName( wait.held.id )
				} ${wait.held.toLevel} waits for character level ${wait.held.fromLevel}: ${
					build.gap === undefined ?
						`every mastery goes up to the higher of 8 and your level less ${EARLY_GAP}${
							LATE_GAP === EARLY_GAP ? "" : ` below level ${LATE_GAP_FROM}, and ${LATE_GAP} from there`
						}.` :
						`this build holds every mastery at the higher of 8 and your level less ${build.gap}.`
				}`
			);
		}
	} else {
		lines.push( "Next steps (sro_build action=apply does them):" );
		for ( const s of steps ) lines.push( `  - ${stepText( c, s )}` );
	}
	if ( def ) lines.push( `Notes: ${def.notes}` );
	return lines.join( "\n" );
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

// The forecast's scenarios: how far a held gap or a skill-EXP ticket moves it.
const FORECAST_GAPS = [ 0, 1, 3, 5 ];
const SKILL_TICKET_MULTIPLIER = 2;

/*
================
forecastText

The SP forecast for the next levels in words: each level's SP at the
level-up, what the plan buys, what waits; then what a skill-EXP ticket
or a held gap would change. Kill SP only (quests and parties add more).
================
*/
function forecastText( c: HeadlessClient, build: SavedBuild, levels: number ): string {
	const g = c.gameplay, p = g?.progression;
	if ( !g || !p ) return "The progression is not known yet.";
	const query: ForecastQuery = {
		build,
		level: p.level ?? 1,
		skillPoints: p.skillPoints ?? 0,
		masteries: p.masteries,
		learned: g.skills ?? [],
		catalogue: (g.skillCatalog ?? []) as readonly CatalogueRow[],
		economy: levelEconomy,
		levels
	};
	const base = forecastBuild( query );
	if ( !base.steps.length ) return "No level data to forecast from.";
	const names = new Map( query.catalogue.map( row => [ row.id, row.name ] ) );
	const name = ( id: number ) => nameForSkill( names.get( id ) ) || `skill ${id}`;
	const lines = [
		`SP forecast, level ${query.level} to ${
			query.level + base.steps.length
		} (kill SP only; quests and parties add more):`
	];
	for ( const s of base.steps ) {
		const firstName = masteryName( build.masteries[0] );
		const behind = s.firstMastery < s.level ?
			` (${firstName} ${s.firstMastery}: ${s.level - s.firstMastery} behind, -${
				(s.level - s.firstMastery) * 10
			}% EXP)` :
			"";
		const bought = s.bought.length ?
			`learns ${s.bought.slice( 0, 4 ).map( name ).join( ", " )}${
				s.bought.length > 4 ? ` +${s.bought.length - 4}` : ""
			}` :
			"learns nothing";
		lines.push(
			`  lv${s.level}: ${Math.floor( s.spAtLevel )} SP at the level-up, spends ${s.spent}${behind}; ${bought}${
				s.waiting ? `; ${s.waitingRows.length} open skill(s) wait (${s.waiting} SP)` : ""
			}. The level's kills pay about ${Math.round( s.income )} SP.`
		);
	}
	const last = base.steps[base.steps.length - 1];
	// The build's own gap is no shortage of SP; the lines above say what it costs.
	const verdict = base.gapLevels.length ?
		`The first mastery falls behind at level(s) ${base.gapLevels.join( ", " )}: SP runs short.` :
		base.steps.some( s => s.firstMastery < s.level ) ?
		"SP is enough at every level: the first mastery is behind only by the gap the build keeps on purpose." :
		"The first mastery stays at the character level all the way (no EXP lost).";
	lines.push( verdict );
	lines.push(
		last.waiting ?
			`At level ${last.level}, ${last.waitingRows.length} open skill(s) still wait for ${last.waiting} SP.` :
			`At level ${last.level} nothing the build would learn waits.`
	);
	// What would change it.
	const ticket = forecastBuild( { ...query, spMultiplier: SKILL_TICKET_MULTIPLIER } );
	const ticketLast = ticket.steps[ticket.steps.length - 1];
	lines.push(
		`With a skill-only ticket the whole way instead of Premium (x2 skill EXP, EXP unchanged; it cannot run beside Premium Gold Time, which already doubles both): ${
			ticket.gapLevels.length ? `behind at ${ticket.gapLevels.join( ", " )}` : "never behind"
		}, ${ticketLast.waiting} SP waiting at level ${ticketLast.level}.`
	);
	for ( const gap of FORECAST_GAPS ) {
		const held = forecastBuild( { ...query, holdGap: gap } );
		const heldLast = held.steps[held.steps.length - 1];
		lines.push(
			`Holding a gap of ${gap} (-${gap * 10}% EXP): ${heldLast.waiting} SP waiting at level ${heldLast.level}.`
		);
	}
	return lines.join( "\n" );
}

export function registerGuideTools( ctx: Ctx, quests: QuestCatalog ) {
	const { server } = ctx;

	server.registerTool(
		"sro_guide",
		{
			title: "Game guide",
			description:
				"Facts about this shard computed for your character. topic=hunt: the best hunting areas for your level that a walk reaches (from the shard's spawn atlas), each with its walk and a ready sro_hunt_start call. topic=build: your saved build and the next points to spend (same as sro_build). topic=skills: your learned skills sorted for a hunt (attacks, buffs, passives) with the sro_hunt_start call that uses them. topic=gear: worn gear against the bag and the open shop, by your build, with the sro_equip or sro_shop_buy call for each upgrade. topic=quest: the quests the server would offer you now (its own counts and rewards), givers, where the monsters are.",
			inputSchema: {
				topic: z.enum( [ "hunt", "build", "skills", "gear", "quest" ] ),
				level: z.number().int().min( 1 ).max( 140 ).optional().describe(
					"hunt: plan for this level (default yours)"
				),
				x: z.number().optional().describe( "hunt: search from here (default your position)" ),
				y: z.number().optional(),
				below: z.number().int().min( -5 ).max( 10 ).optional().describe(
					"hunt: lowest monster level = level - below (default by gear: 2, or -1 with the full Sun set)"
				),
				above: z.number().int().min( 0 ).max( 6 ).optional().describe(
					"hunt: highest monster level = level + above (default by gear: 2, or 5 with the full Sun set)"
				),
				limit: z.number().int().min( 1 ).max( 10 ).default( 5 ),
				check_routes: z.boolean().default( true ).describe(
					"hunt: offer only areas a walk reaches, ranked by that walk"
				),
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
			below?: number;
			above?: number;
			limit: number;
			check_routes: boolean;
			max_distance?: number;
		} ) => {
			const { c, rt } = requireWorld( ctx );
			if ( a.topic === "hunt" ) {
				return ok(
					await huntGuide( ctx, c, a, rt.home, level => rt.farmWindowNow( level ), [
						...rt.stuckCentres,
						...mergeTrouble( sharedTrouble( rt ) ).map( s => ({ x: s.x, y: s.y, dungeon: false }) )
					] )
				);
			}
			if ( a.topic === "skills" ) {
				return ok( skillsGuide( c, savedBuild( ctx.store, rt.character )?.stats === "str" ) );
			}
			if ( a.topic === "gear" ) return ok( gearGuide( c, savedBuild( ctx.store, rt.character ) ) );
			if ( a.topic === "quest" ) return ok( await questGuide( c, quests, a.limit ) );
			return ok( buildText( c, savedBuild( ctx.store, rt.character ) ) );
		} )
	);

	server.registerTool(
		"sro_build",
		{
			title: "Build plan",
			description:
				"The character's build: which masteries to raise and how to spend stat points. action=show (default): the plan and the next steps. action=set: save a build by key (bicheon, pacheon, pacheon-hybrid, force, heuksal, nuker, warrior, cleric) or by masteries + stats; agree it with the player first, it is kept across sessions. action=apply: spend stat points, mastery levels and skills by the plan now (call after level-ups). action=forecast: the SP the next levels pay and need, level by level, what waits, and what a skill-EXP ticket or a held gap would change.",
			inputSchema: {
				action: z.enum( [ "show", "set", "apply", "forecast" ] ).default( "show" ),
				levels: z.number().int().min( 1 ).max( 30 ).default( 10 ).describe( "forecast: levels to look ahead" ),
				build: z.string().optional().describe( "set: a build key" ),
				masteries: z.array( z.union( [ z.number().int(), z.string() ] ) ).max( 4 ).optional().describe(
					"set: a custom build's masteries, most important first"
				),
				stats: z.enum( [ "str", "int", "hybrid" ] ).optional().describe( "set: how stat points are spent" ),
				ratio: z.array( z.number().int().min( 0 ).max( 9 ) ).length( 2 ).optional().describe(
					"set, hybrid only: STR and INT points, e.g. [2,1] = two STR for each INT (default [1,1])"
				),
				shopGear: z.boolean().optional().describe(
					"set: false stops the runtime buying gear at the shops (only when the player asks); alone it changes the saved build"
				),
				gap: z.number().int().min( 0 ).max( 9 ).optional().describe(
					"set: only when the player asks for one fixed mastery gap; leave out for the owner's schedule (5)"
				)
			}
		},
		guard(
			async (
				a: {
					action: "show" | "set" | "apply" | "forecast";
					levels: number;
					build?: string;
					masteries?: (number | string)[];
					stats?: StatStyle;
					ratio?: number[];
					shopGear?: boolean;
					gap?: number;
				}
			) => {
				const { c, rt } = requireWorld( ctx );
				if ( a.action === "set" ) {
					const before = savedBuild( ctx.store, rt.character );
					let next: SavedBuild;
					if ( !a.build && !a.masteries?.length && a.shopGear !== undefined && before ) {
						next = before;
					} else if ( a.build ) {
						const def = buildByKey( a.build );
						if ( !def ) {
							return fail( `No build "${a.build}". Keys: ${BUILDS.map( b => b.key ).join( ", " )}.` );
						}
						const owned = new Set( (c.gameplay?.progression?.masteries ?? []).map( m => m.id ) );
						if ( owned.size && !def.masteries.every( id => owned.has( id ) ) ) {
							return fail( `${def.name} uses masteries this character's race cannot learn.` );
						}
						next = {
							key: def.key,
							masteries: def.masteries,
							stats: a.stats ?? def.stats,
							...(def.ratio && (a.stats ?? def.stats) === "hybrid" ? { ratio: def.ratio } : {})
						};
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
					if ( a.gap !== undefined ) next = { ...next, gap: a.gap };
					// Kept across a new build until it is set again.
					const shopGear = a.shopGear ?? before?.shopGear;
					if ( shopGear !== undefined ) next = { ...next, shopGear };
					if ( a.ratio ) {
						if ( next.stats !== "hybrid" || a.ratio[0]! + a.ratio[1]! <= 0 ) {
							return fail( "ratio is for stats=hybrid, and one of its numbers must be above 0." );
						}
						next = { ...next, ratio: [ a.ratio[0]!, a.ratio[1]! ] };
					}
					ctx.store.saveRecord( "builds", rt.character, next );
					return ok( `Saved.\n${buildText( c, next )}` );
				}
				const build = savedBuild( ctx.store, rt.character );
				if ( a.action === "forecast" ) {
					if ( !build ) return fail( buildText( c, undefined ) );
					return ok( forecastText( c, build, a.levels ) );
				}
				if ( a.action === "apply" ) {
					if ( !build ) return fail( buildText( c, undefined ) );
					const result = await applyBuild( c, build );
					const done = [
						...result.changes.map( change => change.text ),
						...(result.refused ? [ `stopped: ${result.refused}` ] : [])
					];
					return ok(
						`${done.length ? done.join( "; " ) : "Nothing was spent."}\n\n${buildText( c, build )}`
					);
				}
				return ok( buildText( c, build ) );
			}
		)
	);
}
