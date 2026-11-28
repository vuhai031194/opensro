/*
===========================================================================

guide.ts - game knowledge for the AI, computed from the game's own data

The model should not guess where to hunt or what to learn from what it
remembers of other versions of Silkroad. Everything here is computed for
the character from data the running shard publishes or the client holds:

	hunt   the spawn atlas every shard publishes beside the world session
	       (the M window's monster list reads the same file), grouped into
	       hunting areas and ranked for the character's level and position
	build  the client's skill catalogue and progression, judged with the
	       client's own training rules, against a saved build plan

Pure functions only; tools-guide.ts fetches and acts.

===========================================================================
*/
import type { PressAdmit } from "@/engine/foundation/gameplay/press-admission";
import { BUILD_WEAPONS, needsShield, shieldFits } from "./gear";
import { distance, toWorld, type WorldPoint } from "./geo";

// ============================================================================
// hunting areas

export interface AtlasPoint {
	readonly regionId: number;
	readonly x: number;
	readonly z: number;
}

export interface AtlasEntry {
	readonly refObjId: number;
	readonly name: string;
	readonly nameKey: string;
	readonly level: number;
	readonly points: readonly AtlasPoint[];
}

const MAX_ATLAS_ENTRIES = 8192;
const MAX_ATLAS_POINTS = 65536;
// A dungeon region id carries the 0x8000 sector bit; its points are
// region-local and do not share the outdoor map's coordinates.
const DUNGEON_REGION_BIT = 0x8000;

/*
================
parseAtlas

The published "sro-hunting-guide" file, version 1. Rows that do not
read as a species with a level and outdoor points are left out; a file
of another format is refused.
================
*/
export function parseAtlas( value: unknown ): AtlasEntry[] {
	const file = value as { format?: unknown; version?: unknown; rows?: unknown; } | null;
	if ( !file || file.format !== "sro-hunting-guide" || file.version !== 1 || !Array.isArray( file.rows ) ) {
		throw new Error( "The shard's hunting atlas is not in a format this MCP reads." );
	}
	const out: AtlasEntry[] = [];
	let total = 0;
	for ( const row of file.rows.slice( 0, MAX_ATLAS_ENTRIES ) ) {
		const r = row as Partial<AtlasEntry> | null;
		if ( !r || !Number.isInteger( r.refObjId ) || !Number.isInteger( r.level ) || !Array.isArray( r.points ) ) {
			continue;
		}
		const points: AtlasPoint[] = [];
		for ( const p of r.points ) {
			if ( total >= MAX_ATLAS_POINTS ) break;
			if (
				!p || !Number.isInteger( p.regionId ) || !Number.isFinite( p.x ) || !Number.isFinite( p.z ) ||
				(p.regionId & DUNGEON_REGION_BIT) !== 0
			) {
				continue;
			}
			points.push( { regionId: p.regionId, x: p.x, z: p.z } );
			total++;
		}
		if ( !points.length ) continue;
		out.push( {
			refObjId: r.refObjId!,
			name: typeof r.name === "string" ? r.name : "",
			nameKey: typeof r.nameKey === "string" ? r.nameKey : "",
			level: r.level!,
			points
		} );
	}
	return out;
}

export interface AreaSpecies {
	readonly refObjId: number;
	readonly name: string;
	readonly nameKey: string;
	readonly level: number;
	readonly anchors: number;
}

export interface HuntArea {
	readonly center: WorldPoint;
	// Where the spawn anchors lie around the centre: the hunt radius that covers them.
	readonly radius: number;
	readonly regionId: number;
	readonly anchors: number;
	// The spawn anchors themselves (world points), for a wall check against the centre.
	readonly points: readonly WorldPoint[];
	readonly species: readonly AreaSpecies[];
	readonly minLevel: number;
	readonly maxLevel: number;
	readonly distance: number;
	// From the centre to the nearest supply point (HuntQuery.supply), when given.
	readonly supplyDistance?: number;
	readonly score: number;
}

// Why the level window's spawn points made no area: the guide says which limit to widen.
export interface HuntSkips {
	stronger: number;
	sparse: number;
	far: number;
}

export interface HuntQuery {
	readonly level: number;
	readonly from: WorldPoint;
	// Monster levels admitted: level - below .. level + above.
	readonly below?: number;
	readonly above?: number;
	readonly limit?: number;
	// Areas farther than this are left out (map units); 0 = no limit.
	readonly maxDistance?: number;
	// Where potions are bought (the Herbalists): every supply trip walks from
	// the area to the nearest one and back.
	readonly supply?: readonly WorldPoint[];
}

// Monsters two levels down already pay little (level-2 to 4 monsters gave a level-7 archer
// 57-84 EXP a kill, playtest 2026-11-27); three down is a choice the caller makes.
const DEFAULT_BELOW = 2;
const DEFAULT_ABOVE = 2;
const DEFAULT_LIMIT = 5;
// Walking is about 5 map units a second: 400 units is well over a minute
// each way, which the score weighs against a denser area farther out.
export const DISTANCE_SCALE = 400;
// Spawn points within this of a group's seed hunt as one area. Outdoor
// nests lie 50-150 units apart, so a fixed grid cut most fields into
// cells of one or two points (the VSRO atlas around Jangan at level 5:
// 297 such cells and no area at all).
const AREA_RADIUS = 100;
// Each nest keeps several monsters alive: two nests already make a hunt.
const MIN_AREA_ANCHORS = 2;
// Species up to this many levels above the window count as danger beside an area.
const DANGER_SPAN = 10;
// Monsters wander from their nest: danger this far past the hunt radius still counts.
const DANGER_MARGIN = 20;
const MIN_RADIUS = 30;
const MAX_RADIUS = 120;
// Score per level of the area's mean above the character: more EXP a kill up
// to one level above; past that a solo character dies (AI_Pet03, level 5 and
// out of potions, died to a level-7 swamp the old upward bonus ranked first).
const LEVEL_GAIN = 0.08;
const LEVEL_RISK = 0.12;
// The walk to the nearest Herbalist, paid on every supply trip (every 10-15
// minutes at low level, where herbs cost 60 gold and a trip buys few). A
// level-3 nuker sent to Trì Lâm, 523 units out, spent 3-4 minutes a trip
// where Thảo Nguyên, 307 units out, held the same monsters (playtest,
// 2026-11-27). Weighed on top of the walk from the character's position.
const SUPPLY_SCALE = 600;

interface Anchor {
	readonly point: WorldPoint;
	readonly regionId: number;
	readonly entry: AtlasEntry;
}

/*
================
anchorGrid / anchorsNear

Points bucketed by AREA_RADIUS squares, so a search around a point reads
only the squares its radius reaches.
================
*/
function anchorGrid<T extends { readonly point: WorldPoint; }>( items: readonly T[] ): Map<string, T[]> {
	const grid = new Map<string, T[]>();
	for ( const item of items ) {
		const key = `${Math.floor( item.point.x / AREA_RADIUS )},${Math.floor( item.point.y / AREA_RADIUS )}`;
		const bucket = grid.get( key );
		if ( bucket ) bucket.push( item );
		else grid.set( key, [ item ] );
	}
	return grid;
}

function anchorsNear<T extends { readonly point: WorldPoint; }>(
	grid: Map<string, T[]>,
	p: WorldPoint,
	radius: number
): T[] {
	const out: T[] = [];
	const gx = Math.floor( p.x / AREA_RADIUS ), gy = Math.floor( p.y / AREA_RADIUS );
	const span = Math.ceil( radius / AREA_RADIUS );
	for ( let dx = -span; dx <= span; dx++ ) {
		for ( let dy = -span; dy <= span; dy++ ) {
			for ( const item of grid.get( `${gx + dx},${gy + dy}` ) ?? [] ) {
				if ( distance( item.point, p ) <= radius ) out.push( item );
			}
		}
	}
	return out;
}

/*
================
huntAreas

Spawn anchors of the species near the character's level, grouped into
areas and ranked: more anchors first, a little more for monsters up to a
level above the character (more EXP a kill), less for stronger ones,
for the walk there and for the walk to the nearest supply point.
Groups form around the densest anchor left, taking every free anchor
within AREA_RADIUS of it. An area with a species above the window inside
its hunt radius is dropped: the hunt would skip it, and it may kill the
character.
================
*/
export function huntAreas( atlas: readonly AtlasEntry[], q: HuntQuery, skipped?: HuntSkips ): HuntArea[] {
	const below = q.below ?? DEFAULT_BELOW, above = q.above ?? DEFAULT_ABOVE;
	const lo = Math.max( 1, q.level - below ), hi = q.level + above;
	const anchors: Anchor[] = [];
	const danger: { point: WorldPoint; }[] = [];
	for ( const entry of atlas ) {
		const inWindow = entry.level >= lo && entry.level <= hi;
		const tooStrong = entry.level > hi && entry.level <= hi + DANGER_SPAN;
		if ( !inWindow && !tooStrong ) continue;
		for ( const p of entry.points ) {
			const point = toWorld( p.regionId, p.x, p.z );
			if ( tooStrong ) danger.push( { point } );
			else anchors.push( { point, regionId: p.regionId, entry } );
		}
	}
	const grid = anchorGrid( anchors ), dangerGrid = anchorGrid( danger );
	const seeds = anchors
		.map( anchor => ({ anchor, neighbours: anchorsNear( grid, anchor.point, AREA_RADIUS ).length }) )
		.sort( ( a, b ) => b.neighbours - a.neighbours );
	const used = new Set<Anchor>();
	const areas: HuntArea[] = [];
	for ( const { anchor: seed } of seeds ) {
		if ( used.has( seed ) ) continue;
		const members = anchorsNear( grid, seed.point, AREA_RADIUS ).filter( m => !used.has( m ) );
		for ( const m of members ) used.add( m );
		if ( members.length < MIN_AREA_ANCHORS ) {
			if ( skipped ) skipped.sparse++;
			continue;
		}
		const center = {
			x: members.reduce( ( s, m ) => s + m.point.x, 0 ) / members.length,
			y: members.reduce( ( s, m ) => s + m.point.y, 0 ) / members.length,
			dungeon: false
		};
		const spread = Math.max( ...members.map( m => distance( m.point, center ) ) );
		const radius = Math.round( Math.min( MAX_RADIUS, Math.max( MIN_RADIUS, spread + 10 ) ) );
		if ( anchorsNear( dangerGrid, center, radius + DANGER_MARGIN ).length ) {
			if ( skipped ) skipped.stronger++;
			continue;
		}
		const far = distance( q.from, center );
		if ( q.maxDistance && far > q.maxDistance ) {
			if ( skipped ) skipped.far++;
			continue;
		}
		const bySpecies = new Map<number, { entry: AtlasEntry; anchors: number; }>();
		const regions = new Map<number, number>();
		for ( const m of members ) {
			const s = bySpecies.get( m.entry.refObjId );
			if ( s ) s.anchors++;
			else bySpecies.set( m.entry.refObjId, { entry: m.entry, anchors: 1 } );
			regions.set( m.regionId, (regions.get( m.regionId ) ?? 0) + 1 );
		}
		const species = [ ...bySpecies.values() ]
			.map( s => ({
				refObjId: s.entry.refObjId,
				name: s.entry.name,
				nameKey: s.entry.nameKey,
				level: s.entry.level,
				anchors: s.anchors
			}) )
			.sort( ( a, b ) => b.anchors - a.anchors );
		const meanLevel = species.reduce( ( s, x ) => s + x.level * x.anchors, 0 ) / members.length;
		const gap = meanLevel - q.level;
		const levelFit = Math.min(
			1.3,
			Math.max( 0.6, 1 + LEVEL_GAIN * Math.min( gap, 1 ) - LEVEL_RISK * Math.max( 0, gap - 1 ) )
		);
		const supplyDistance = q.supply?.length ?
			Math.min( ...q.supply.map( s => distance( s, center ) ) ) :
			undefined;
		const score = Math.pow( members.length, 0.8 ) * levelFit / (1 + far / DISTANCE_SCALE) /
			(1 + (supplyDistance ?? 0) / SUPPLY_SCALE);
		areas.push( {
			center,
			radius,
			regionId: [ ...regions ].sort( ( a, b ) => b[1] - a[1] )[0][0],
			anchors: members.length,
			points: members.map( m => m.point ),
			species,
			minLevel: Math.min( ...species.map( s => s.level ) ),
			maxLevel: Math.max( ...species.map( s => s.level ) ),
			distance: far,
			supplyDistance,
			score
		} );
	}
	return areas.sort( ( a, b ) => b.score - a.score ).slice( 0, q.limit ?? DEFAULT_LIMIT );
}

// ============================================================================
// builds

export type StatStyle = "str" | "int" | "hybrid";
export type BuildRole = "melee" | "ranged" | "magic" | "support";

export interface BuildDef {
	readonly key: string;
	readonly name: string;
	readonly role: BuildRole;
	// Masteries in priority order: the first is raised first and furthest.
	readonly masteries: readonly number[];
	readonly stats: StatStyle;
	readonly weapon: string;
	readonly notes: string;
}

// Mastery ids from skillmasterydata: Chinese 257-276, European 513-518.
export const MASTERY = {
	bicheon: 257,
	heuksal: 258,
	pacheon: 259,
	cold: 273,
	lightning: 274,
	fire: 275,
	force: 276,
	warrior: 513,
	wizard: 514,
	rogue: 515,
	warlock: 516,
	bard: 517,
	cleric: 518
} as const;

/*
The builds the skills ship modules for. Owner decision 2026-11-27: the
first three are Bicheon (melee), Pacheon (ranged) and Force (support);
the others are offered so a player's own choice still has a plan. A
player may also set any two or three masteries and a stat style.
*/
// The Chinese builds follow the community's long-standing builds (elitepvpers
// SRO Guides & Templates, 2009-2010: full STR bow, full STR glaive and
// blader, full INT spear and sword-and-shield nukers), checked against this
// server before use: a Chinese character's mastery total is 300 (progression
// TotalMasteryCapChina) with each mastery capped at the character level, so
// three masteries reach the level together - the community's 100/100/100 on
// higher caps; at this shard's native level cap 90 they all stay at the
// character level (270 of 300).
// Every build has a weapon mastery: the elements' own attacks open late
// (Fire's Flame Wave at mastery 30, Lightning's Shock Lion Shout at 17).
export const BUILDS: readonly BuildDef[] = [
	{
		key: "bicheon",
		name: "Bicheon + Fire + Cold (melee, pure STR)",
		role: "melee",
		masteries: [ MASTERY.bicheon, MASTERY.fire, MASTERY.cold ],
		stats: "str",
		weapon: "sword and shield, or blade",
		notes:
			"Front line. Bicheon: chains from 7, knockdown from 19. Fire: the strongest imbue (5), Fire Shield (8), Flame Body physical damage (12). Cold: Frost Guard defence (8), Snow Shield (20)."
	},
	{
		key: "pacheon",
		name: "Pacheon + Fire + Cold (ranged, pure STR)",
		role: "ranged",
		masteries: [ MASTERY.pacheon, MASTERY.fire, MASTERY.cold ],
		stats: "str",
		weapon: "bow (buy arrows with the potions)",
		notes:
			"The community's full STR bow: Fire imbue and physical damage buff on every arrow, Cold defence and Snow Shield for when monsters reach you."
	},
	{
		key: "force",
		name: "Force + Cold + Bicheon (support, pure INT)",
		role: "support",
		masteries: [ MASTERY.force, MASTERY.cold, MASTERY.bicheon ],
		stats: "int",
		weapon: "sword and shield (Bicheon skills; the shield keeps a healer alive)",
		notes:
			"Heals, cures and resurrection; Cold adds the imbue, defence buffs and Snow Shield; Bicheon gives attack skills from mastery 5 so the healer can level alone. Best in a party."
	},
	{
		key: "heuksal",
		name: "Heuksal + Fire + Cold (melee, pure STR)",
		role: "melee",
		masteries: [ MASTERY.heuksal, MASTERY.fire, MASTERY.cold ],
		stats: "str",
		weapon: "spear or glaive",
		notes:
			"The community's full STR glaive: Heuksal area spin (7), frontal area (10), stun (14); Fire imbue and damage buff; Cold defence. Lightning in place of Cold trades defence for speed."
	},
	{
		key: "nuker",
		name: "Heuksal + Fire + Cold (magic, pure INT spear nuker)",
		role: "magic",
		masteries: [ MASTERY.heuksal, MASTERY.fire, MASTERY.cold ],
		stats: "int",
		weapon: "spear or glaive",
		notes:
			"The community's most-read INT build: Heuksal attacks and stuns from mastery 5, Fire's imbue (its damage grows with INT) and nukes (Flame Wave from 30, 43, 56, 70, 83; the 96 step lies past this shard's level cap 90), Cold defence and Snow Shield. Variant: Lightning + Cold + Bicheon, the sword-and-shield nuker (Shock Lion Shout from Lightning 17)."
	},
	{
		key: "warrior",
		name: "Warrior + Cleric (European melee, STR)",
		role: "melee",
		masteries: [ MASTERY.warrior, MASTERY.cleric ],
		stats: "str",
		weapon: "two-handed sword, axe, or one-handed sword and shield",
		notes: "European front line that heals itself."
	},
	{
		key: "cleric",
		name: "Cleric + Bard (European support, INT)",
		role: "support",
		masteries: [ MASTERY.cleric, MASTERY.bard ],
		stats: "int",
		weapon: "staff",
		notes: "Party healer and buffer."
	}
];

export function buildByKey( key: string ): BuildDef | undefined {
	const k = key.trim().toLowerCase();
	return BUILDS.find( b => b.key === k );
}

export interface SavedBuild {
	readonly key: string;
	readonly masteries: readonly number[];
	readonly stats: StatStyle;
}

// What the planner needs to know about a skill row (SkillMetadata subset).
export interface SkillRowView {
	readonly id: number;
	readonly name: string;
	readonly level: number;
	readonly spCost: number;
	readonly trainable: boolean;
	readonly passive?: boolean;
	readonly targetRequired: boolean;
	readonly targetSelf?: boolean;
	// The client's cast gate inputs (skill-catalog.ts): weapon kinds and
	// item pairs such as a shield.
	readonly admit?: PressAdmit;
	// A movement speed buff (skill-catalog.ts speedBuff, the hste/hst2 rows).
	readonly speedBuff?: { readonly active: boolean; };
	readonly masteries: readonly { readonly ID: number; readonly Level: number; }[];
}

export interface PlanState {
	readonly level: number;
	readonly skillPoints: number;
	readonly statPoints: number;
	readonly masteries: readonly { readonly id: number; readonly level: number; }[];
}

// A row's price to open: the mastery raised (0 when open) to a level, for cost SP.
interface Opening {
	readonly id: number;
	readonly to: number;
	readonly cost: number;
}

export type BuildStep =
	| { readonly kind: "stat"; readonly stat: "str" | "int"; readonly points: number; }
	| { readonly kind: "mastery"; readonly id: number; readonly toLevel: number; readonly cost: number; }
	| { readonly kind: "skill"; readonly id: number; readonly cost: number; readonly what: SkillKind; };

export type SkillKind = "attack" | "buff" | "passive";

export function skillKind( row: SkillRowView ): SkillKind {
	if ( row.passive ) return "passive";
	return row.targetRequired && !row.targetSelf ? "attack" : "buff";
}

/*
================
statSplit

How a style spends points: all on one stat, or STR and INT in turn
(odd points to STR for a hybrid).
================
*/
export function statSplit( style: StatStyle, points: number ): { str: number; int: number; } {
	if ( points <= 0 ) return { str: 0, int: 0 };
	if ( style === "str" ) return { str: points, int: 0 };
	if ( style === "int" ) return { str: 0, int: points };
	return { str: Math.ceil( points / 2 ), int: Math.floor( points / 2 ) };
}

const KIND_ORDER: Record<SkillKind, number> = { attack: 0, buff: 1, passive: 2 };
// Cold, Lightning and Fire: the masteries with an imbue line (codename GIGONGTA).
const ELEMENT_MASTERIES: ReadonlySet<number> = new Set( [ MASTERY.cold, MASTERY.lightning, MASTERY.fire ] );
const IMBUE_LINE = /GIGONGTA/;
// A skill line's generation: SKILL_CH_BOW_CRITICAL_A_02 is generation A of
// BOW_CRITICAL; B opens later (mastery 27) and supersedes it. Chain steps
// (SWORD_CHAIN_A_1S_01) and variants (SMASH_C2) keep their letter.
const LINE_GENERATION = /^(SKILL_[A-Z]+_[A-Z]+_[A-Z]+)_([A-Z])\d*(?:_\d+S)?_\d+$/;

/*
================
lineGeneration

The line family and generation letter of a skill codename, or undefined
for a name without one (a passive, a base attack, a test row).
================
*/
export function lineGeneration( codename: string ): { family: string; letter: string; } | undefined {
	const m = LINE_GENERATION.exec( codename );
	return m ? { family: m[1], letter: m[2] } : undefined;
}

/*
================
speedLine

The one off-build row a Chinese build without Lightning still takes
(owner, 2026-11-27: speed scrolls are dear, so every Chinese character
raises Lightning for its running buff): the first Lightning speed row,
Gyeonggong A at Lightning 12.
================
*/
export function speedLine( build: SavedBuild, row: SkillRowView ): boolean {
	if ( !row.speedBuff || row.level !== 1 || !row.trainable ) return false;
	if ( build.masteries.includes( MASTERY.lightning ) ) return false;
	if ( !build.masteries.length || !build.masteries.every( id => CHINESE_MASTERIES.has( id ) ) ) return false;
	const needs = row.masteries.filter( m => m.ID );
	return needs.length > 0 &&
		needs.every( m => m.ID === MASTERY.lightning && m.Level <= SPEED_LIGHTNING_LEVEL );
}

/*
================
buildRowFilter

The rows of the build worth SP: trainable rows of the build's masteries,
but not a second element's imbue and not an older generation of a line a
newer generation has replaced, and not a row that needs a shield when the
build's weapons are all two-handed; plus the one off-build speed row a
Chinese build takes (speedLine). `levels` is read live, so a raise the
plan makes counts at once.
================
*/
export function buildRowFilter(
	build: SavedBuild,
	learnable: readonly SkillRowView[],
	levels: ReadonlyMap<number, number>
): ( row: SkillRowView ) => boolean {
	const buildSet = new Set( build.masteries );
	// One imbue only: the server refuses a second while one runs, so only the
	// build's first element's imbue line is worth SP (playtest, 2026-11-27: a
	// bow build learned and pressed both Fire and Cold imbues).
	const imbueElement = build.masteries.find( id => ELEMENT_MASTERIES.has( id ) );
	const spareImbue = ( row: SkillRowView ) =>
		IMBUE_LINE.test( row.name ) && !row.masteries.some( m => m.ID === imbueElement );
	// A newer generation of a line supersedes the older one: SP for the older
	// generation's tiers is wasted once the newer is learned (a tier row of it
	// is offered) or open (the community's "do not spread SP": ranks for
	// mastery 61-90 are about 85% of a tree's SP).
	const superseded = ( row: SkillRowView ) => {
		const gen = lineGeneration( row.name );
		if ( !gen ) return false;
		return learnable.some( other => {
			const o = lineGeneration( other.name );
			if ( !o || o.family !== gen.family || o.letter <= gen.letter ) return false;
			return other.level > 1 ||
				other.masteries.every( m => !m.ID || (levels.get( m.ID ) ?? 0) >= m.Level );
		} );
	};
	// A shield row (the Fire Shield line) is never cast beside a bow or a
	// spear (playtest, 2026-11-27: a bow build learned Fire Shield - Phoenix
	// and had it refused every buff round).
	const shields = shieldFits( undefined, BUILD_WEAPONS[build.key] );
	return row =>
		speedLine( build, row ) ||
		row.trainable && row.masteries.length > 0 && row.masteries.every( m => !m.ID || buildSet.has( m.ID ) ) &&
			!spareImbue( row ) && !superseded( row ) && (shields || !needsShield( row ));
}

/*
================
planBuild

The next steps for a saved build with the points the character holds.

The server's mastery gap (action/reward.go masteryGapProgressionRates)
measures the character level against the HIGHEST mastery only: each
level of gap moves 10% of the kill EXP into skill EXP. The kill SP of a
level at no gap pays about three mastery levels of that level
(leveldata: income ~ expRequired / (4 * monster EXP basis), against the
mastery price), so raising all three masteries every level leaves
nothing for skills. Hence the order:

	1. stat points by the build's style;
	2. new lines of the build's masteries open now (cheap, the most
	   value per SP: a first heal, an attack, the imbue);
	3. the first mastery up to masteryCap (the character level, or HELD_GAP
	   below it from HELD_GAP_FROM_LEVEL on), each raise followed by the
	   lines it opens;
	4. a reserve: the price of the first mastery's next level stays
	   unspent, so the gap never opens at the next level-up;
	5. from what is left above the reserve: upgrades of known lines,
	   attacks first, then buffs; then the other masteries, raised only
	   as far as a line or upgrade the raise opens, learned at once;
	6. passives last, from what is still left above the reserve.

A secondary mastery raised for nothing buys neither EXP nor SP; it only
spends SP (owner, 2026-11-27: "only raise what the weapon and force
skills need, never spend at random").
================
*/
/*
================
masteryCap

The highest level any mastery may reach at a character level (owner,
2026-11-27): up to HELD_GAP_FROM_LEVEL - 1 the masteries keep up with
the level, and from then on every one stays at least HELD_GAP levels
below it. The server pays a gap of g (level minus the highest mastery)
EXP x (1 - 0.1g) and skill EXP x (1 + 0.1g) (action/reward.go), so a gap
of 5 is half the EXP for half again the SP: the owner's choice.
================
*/
export function masteryCap( level: number ): number {
	return level >= HELD_GAP_FROM_LEVEL ? Math.max( 0, level - HELD_GAP ) : level;
}

export function planBuild(
	build: SavedBuild,
	state: PlanState,
	learnable: readonly SkillRowView[],
	masteryRule: ( id: number, levelNow: number ) => { cost: number; reason?: string; }
): BuildStep[] {
	const steps: BuildStep[] = [];
	const split = statSplit( build.stats, state.statPoints );
	if ( split.str ) steps.push( { kind: "stat", stat: "str", points: split.str } );
	if ( split.int ) steps.push( { kind: "stat", stat: "int", points: split.int } );

	let sp = state.skillPoints;
	const levels = new Map( state.masteries.map( m => [ m.id, m.level ] ) );
	const inBuild = buildRowFilter( build, learnable, levels );
	const opened = ( row: SkillRowView ) => row.masteries.every( m => !m.ID || (levels.get( m.ID ) ?? 0) >= m.Level );
	const learned = new Set<number>();
	const rank = ( row: SkillRowView ) => {
		const i = build.masteries.findIndex( id => row.masteries.some( m => m.ID === id ) );
		return i < 0 ? build.masteries.length : i;
	};
	const learn = ( row: SkillRowView ) => {
		sp -= row.spCost;
		learned.add( row.id );
		steps.push( { kind: "skill", id: row.id, cost: row.spCost, what: skillKind( row ) } );
	};
	// New lines (level 1) that are open now, the first mastery's first. A new
	// line is learned even from the reserve: one SP-cheap first heal or attack
	// is worth more than keeping the next mastery level paid (playtest
	// 2026-11-27: a level-5 Force had no heal, a level-5 nuker no imbue).
	const learnFirstLines = ( keep: number ) => {
		const open = learnable
			.filter( row =>
				row.level === 1 && !row.passive && !learned.has( row.id ) && inBuild( row ) && opened( row )
			)
			.sort( ( a, b ) => rank( a ) - rank( b ) || a.spCost - b.spCost );
		for ( const row of open ) {
			if ( row.spCost <= sp - keep ) learn( row );
		}
	};
	learnFirstLines( 0 );

	// The first mastery to the cap (masteryCap: the level, or the held gap).
	const cap = masteryCap( state.level );
	const first = build.masteries[0];
	if ( first !== undefined ) {
		for ( let guard = 0; guard < 200; guard++ ) {
			const now = levels.get( first ) ?? 0;
			if ( now >= cap ) break;
			const rule = masteryRule( first, now );
			if ( rule.reason || rule.cost > sp ) break;
			sp -= rule.cost;
			levels.set( first, now + 1 );
			steps.push( { kind: "mastery", id: first, toLevel: now + 1, cost: rule.cost } );
			learnFirstLines( 0 );
		}
	}

	// The reserve: the first mastery's next level, paid at the next level-up,
	// kept only when the held gap lets that raise happen at the next level-up.
	// A mastery held above the cap otherwise locked every SP for levels
	// (playtest 2026-11-27: Pacheon 18 at level 19 kept 41 SP back for a raise
	// due at level 24, and nothing was learned).
	const firstNow = first === undefined ? 0 : levels.get( first ) ?? 0;
	const due = first !== undefined && firstNow < masteryCap( state.level + 1 );
	const nextFirst = first === undefined || !due ? undefined : masteryRule( first, firstNow );
	let reserve = nextFirst && !nextFirst.reason && nextFirst.cost < Number.MAX_SAFE_INTEGER ? nextFirst.cost : 0;

	// What opening a row costs: the one other mastery it needs, raised to the
	// level it needs within the cap. Undefined when it needs the first
	// mastery or two masteries, or a raise is refused; cost 0 and id 0 when
	// it is open already.
	const opening = ( row: SkillRowView ): Opening | undefined => {
		let cost = 0, id = 0, to = 0;
		for ( const m of row.masteries ) {
			if ( !m.ID ) continue;
			const now = levels.get( m.ID ) ?? 0;
			if ( now >= m.Level ) continue;
			if ( m.ID === first || m.Level > cap || id ) return undefined;
			for ( let l = now; l < m.Level; l++ ) {
				const rule = masteryRule( m.ID, l );
				if ( rule.reason ) return undefined;
				cost += rule.cost;
			}
			id = m.ID;
			to = m.Level;
		}
		return { id, to, cost };
	};
	const openAndLearn = ( o: Opening, row: SkillRowView ) => {
		for ( let l = levels.get( o.id ) ?? 0; o.id && l < o.to; l++ ) {
			const rule = masteryRule( o.id, l );
			sp -= rule.cost;
			steps.push( { kind: "mastery", id: o.id, toLevel: l + 1, cost: rule.cost } );
		}
		if ( o.id ) levels.set( o.id, o.to );
		learn( row );
	};

	// The speed line (speedLine) before any upgrade: Lightning to its row and
	// the row, paid above the reserve, or its price kept back with the
	// reserve so upgrades do not eat it (owner, 2026-11-27: a level-19 archer
	// ran without speed while every SP went to upgrades, and scrolls cost silk).
	const speed = learnable.find( row => speedLine( build, row ) && !learned.has( row.id ) );
	const speedOpening = speed && opening( speed );
	if ( speed && speedOpening ) {
		const total = speedOpening.cost + speed.spCost;
		if ( total <= sp - reserve ) openAndLearn( speedOpening, speed );
		else reserve += total;
	}

	// Upgrades of known lines that are open now: attacks, then buffs.
	const upgrades = () =>
		learnable
			.filter( row => row.level > 1 && !row.passive && !learned.has( row.id ) && inBuild( row ) && opened( row ) )
			.sort( ( a, b ) =>
				KIND_ORDER[skillKind( a )] - KIND_ORDER[skillKind( b )] || rank( a ) - rank( b ) ||
				a.spCost - b.spCost
			);
	for ( const row of upgrades() ) {
		if ( row.spCost <= sp - reserve ) learn( row );
	}

	// The other masteries: raised only as far as a row they would open, and
	// only when the raise and the row both fit above the reserve.
	for ( let guard = 0; guard < 200; guard++ ) {
		let best: { row: SkillRowView; open: Opening; } | undefined;
		for ( const row of learnable ) {
			if ( row.passive || learned.has( row.id ) || !inBuild( row ) || opened( row ) ) continue;
			const open = opening( row );
			if ( !open?.id ) continue;
			const total = open.cost + row.spCost;
			if ( total > sp - reserve ) continue;
			const better = !best || KIND_ORDER[skillKind( row )] < KIND_ORDER[skillKind( best.row )] ||
				(KIND_ORDER[skillKind( row )] === KIND_ORDER[skillKind( best.row )] &&
					total < best.open.cost + best.row.spCost);
			if ( better ) best = { row, open };
		}
		if ( !best ) break;
		openAndLearn( best.open, best.row );
		learnFirstLines( reserve );
		for ( const row of upgrades() ) {
			if ( row.spCost <= sp - reserve ) learn( row );
		}
	}

	// Passives last, from what is left above the reserve.
	const passives = learnable
		.filter( row => row.passive && !learned.has( row.id ) && inBuild( row ) && opened( row ) )
		.sort( ( a, b ) => rank( a ) - rank( b ) || a.spCost - b.spCost );
	for ( const row of passives ) {
		if ( row.spCost <= sp - reserve ) learn( row );
	}

	// A pile of SP the build's skills do not take: the other masteries rise to
	// the cap too, each level adding one percent to their skills' damage
	// (combat masteryEnhancement). A level-21 archer held 9,700 SP with Fire
	// one level under the cap (playtest, 2026-11-28).
	for ( const id of build.masteries.slice( 1 ) ) {
		for ( let guard = 0; guard < 200; guard++ ) {
			const now = levels.get( id ) ?? 0;
			if ( now >= cap ) break;
			const rule = masteryRule( id, now );
			if ( rule.reason || sp - reserve - rule.cost < SPARE_SP ) break;
			sp -= rule.cost;
			levels.set( id, now + 1 );
			steps.push( { kind: "mastery", id, toLevel: now + 1, cost: rule.cost } );
			learnFirstLines( reserve );
			for ( const row of upgrades() ) {
				if ( row.spCost <= sp - reserve ) learn( row );
			}
		}
	}
	return steps;
}

// SP left over beyond this raises the other masteries to the cap.
const SPARE_SP = 1000;
// Enough SP for any plan: the "what is the SP saved for" plan never runs out.
const PLAN_SP_UNLIMITED = 1e9;
// The highest character level the held-gap search looks at.
const MAX_CHARACTER_LEVEL = 140;

export interface BuildWait {
	// What the SP is saved for: the first SP step a plan with enough SP would
	// take, as one goal - a mastery raised to a level, the row that raise
	// opens, or both - with the whole price.
	readonly next?: {
		readonly mastery?: { readonly id: number; readonly toLevel: number; };
		readonly skill?: { readonly id: number; readonly what: SkillKind; };
		readonly cost: number;
	};
	// The first mastery held by the gap: its next level and the character level that allows it.
	readonly held?: { readonly id: number; readonly toLevel: number; readonly fromLevel: number; };
}

/*
================
goalOf

The plan's first goal: a run of raises of one mastery and the row right
after them, or a lone row, with the price of the whole run.
================
*/
function goalOf( steps: readonly BuildStep[] ): BuildWait["next"] {
	const head = steps[0];
	if ( !head || head.kind === "stat" ) return undefined;
	if ( head.kind === "skill" ) return { skill: { id: head.id, what: head.what }, cost: head.cost };
	let cost = 0, toLevel = head.toLevel, i = 0;
	for ( ; i < steps.length; i++ ) {
		const s = steps[i];
		if ( s.kind !== "mastery" || s.id !== head.id ) break;
		cost += s.cost;
		toLevel = s.toLevel;
	}
	const after = steps[i];
	if ( after?.kind !== "skill" ) return { mastery: { id: head.id, toLevel }, cost };
	return { mastery: { id: head.id, toLevel }, skill: { id: after.id, what: after.what }, cost: cost + after.cost };
}

/*
================
buildWait

Why planBuild has nothing to buy, said for the player and the AI: the step
the SP is being saved for (the first one a plan with enough SP would take,
with its price) and, when the held gap stops the first mastery, the level
from which its next level is allowed. Without it the AI read "nothing to
spend" as a fault and spent the SP by hand (playtest 2026-11-27).
================
*/
export function buildWait(
	build: SavedBuild,
	state: PlanState,
	learnable: readonly SkillRowView[],
	masteryRule: ( id: number, levelNow: number ) => { cost: number; reason?: string; }
): BuildWait {
	const rich = planBuild(
		build,
		{ ...state, skillPoints: PLAN_SP_UNLIMITED, statPoints: 0 },
		learnable,
		masteryRule
	);
	const next = goalOf( rich.filter( s => s.kind !== "stat" ) );
	const first = build.masteries[0];
	const now = first === undefined ? 0 : state.masteries.find( m => m.id === first )?.level ?? 0;
	if ( first === undefined || now < masteryCap( state.level ) ) return { next };
	for ( let level = state.level + 1; level <= MAX_CHARACTER_LEVEL; level++ ) {
		if ( masteryCap( level ) > now ) return { next, held: { id: first, toLevel: now + 1, fromLevel: level } };
	}
	return { next };
}

// ============================================================================
// SP forecast

// The server's skill EXP period (progression/levelup.go SkillExpPerSP).
const SKILL_EXP_PER_SP = 400;
// The mastery-gap rates' clamp (action/reward.go clampRewardRate).
const GAP_RATE_MIN = 0.1;
const GAP_RATE_MAX = 1.9;
// The Chinese mastery total (progression.TotalMasteryCapChina).
const MASTERY_TOTAL_CAP = 300;
// The Chinese masteries: a build of these alone can raise Lightning for
// its speed line (speedLine).
const CHINESE_MASTERIES: ReadonlySet<number> = new Set( [
	MASTERY.bicheon,
	MASTERY.heuksal,
	MASTERY.pacheon,
	MASTERY.cold,
	MASTERY.lightning,
	MASTERY.fire,
	MASTERY.force
] );
// The first Lightning speed row is the Gyeonggong A line at Lightning 12
// (skilldata SKILL_CH_LIGHTNING_GYEONGGONG_A_01, dura hste: a timed speed
// buff; the B and D lines are the dash, tele). The C line at 52 is not
// worth raising an off-build mastery that far.
const SPEED_LIGHTNING_LEVEL = 12;
// The gap the owner holds from level 9 on (masteryCap).
const HELD_GAP = 5;
const HELD_GAP_FROM_LEVEL = 9;

export interface CatalogueRow extends SkillRowView {
	// The skill line: rows of one group are its levels (tiers).
	readonly group?: number;
}

export interface LevelEconomy {
	readonly expRequired: number;
	readonly masteryCost: number;
	readonly monsterExpBasis: number;
}

export interface ForecastQuery {
	readonly build: SavedBuild;
	readonly level: number;
	readonly skillPoints: number;
	readonly masteries: readonly { readonly id: number; readonly level: number; }[];
	readonly learned: readonly number[];
	readonly catalogue: readonly CatalogueRow[];
	readonly economy: ( level: number ) => LevelEconomy | undefined;
	// Levels to look ahead.
	readonly levels: number;
	// A gap held on purpose: the first mastery stays this many levels behind.
	readonly holdGap?: number;
	// Skill EXP per level against the plain rate: 2 with a skill-EXP ticket running
	// the whole level. EXP tickets that raise EXP and skill EXP alike leave it at 1.
	readonly spMultiplier?: number;
}

export interface ForecastLevel {
	readonly level: number;
	// SP held when the level is reached, before spending.
	readonly spAtLevel: number;
	readonly spent: number;
	readonly bought: readonly number[];
	readonly firstMastery: number;
	// Open rows of the build (new lines and next tiers, passives aside) the SP did not pay for.
	readonly waiting: number;
	readonly waitingRows: readonly number[];
	// SP the kills of this level pay (to the next level).
	readonly income: number;
}

export interface Forecast {
	readonly steps: readonly ForecastLevel[];
	// Levels reached with the first mastery behind (a gap that costs EXP).
	readonly gapLevels: readonly number[];
}

/*
================
levelSkillPoints

The SP the kills of one level pay at a gap, from the server's own formulas:
both EXP and skill EXP carry the same monster factors, so per level the SP
is the level's EXP times 100 / basis / 400, times the gap's skill-EXP rate
over its EXP rate (a gap slows the level and pays more SP a kill).
================
*/
export function levelSkillPoints( economy: LevelEconomy, gap: number, multiplier = 1 ): number {
	const clamp = ( v: number ) => Math.min( GAP_RATE_MAX, Math.max( GAP_RATE_MIN, v ) );
	const base = economy.expRequired * 100 / economy.monsterExpBasis / SKILL_EXP_PER_SP;
	return base * clamp( 1 + 0.1 * gap ) / clamp( 1 - 0.1 * gap ) * multiplier;
}

/*
================
forecastBuild

Replays planBuild level by level for the next `levels` levels, earning
each level's kill SP in between, so the SP a level needs is known before
the level is reached: which rows each level buys, which wait, and where the
first mastery falls behind (owner, 2026-11-27: "the best state is having
enough SP at the level-up, not counting after it").

A row is open to the plan when it is the first level of its line or the
line's previous level is learned, the way the client's training rules
gate it. Kill SP only: quests and parties add more.
================
*/
export function forecastBuild( q: ForecastQuery ): Forecast {
	const masteries = new Map( q.masteries.map( m => [ m.id, m.level ] ) );
	const learned = new Set( q.learned );
	const byGroupLevel = new Map<string, number>();
	for ( const row of q.catalogue ) {
		if ( row.group !== undefined ) byGroupLevel.set( `${row.group}:${row.level}`, row.id );
	}
	const buildSet = new Set( q.build.masteries );
	const first = q.build.masteries[0];
	let sp = q.skillPoints;
	const steps: ForecastLevel[] = [];
	const gapLevels: number[] = [];
	for ( let level = q.level; level < q.level + q.levels; level++ ) {
		const economy = q.economy( level );
		if ( !economy ) break;
		const learnable = q.catalogue.filter( row => {
			if ( !row.trainable || learned.has( row.id ) ) return false;
			if ( speedLine( q.build, row ) ) return true;
			if ( !row.masteries.length || !row.masteries.every( m => !m.ID || buildSet.has( m.ID ) ) ) return false;
			if ( row.level <= 1 || row.group === undefined ) return true;
			const previous = byGroupLevel.get( `${row.group}:${row.level - 1}` );
			return previous === undefined || learned.has( previous );
		} );
		const total = () => [ ...masteries.values() ].reduce( ( s, l ) => s + l, 0 );
		// The planner holds the owner's gap itself (masteryCap); a scenario's
		// held gap can only widen it.
		const cap = first === undefined ? level : Math.min( masteryCap( level ), level - (q.holdGap ?? 0) );
		const spAtLevel = sp;
		const plan = planBuild(
			q.build,
			{
				level,
				skillPoints: sp,
				statPoints: 0,
				masteries: [ ...masteries ].map( ( [id, l] ) => ({ id, level: l }) )
			},
			learnable,
			( id, now ) => {
				if ( id === first && now >= cap ) return { cost: 0, reason: "held gap" };
				if ( total() >= MASTERY_TOTAL_CAP ) return { cost: 0, reason: "mastery total" };
				const e = q.economy( now );
				return { cost: now === 0 ? 0 : e ? e.masteryCost : Number.MAX_SAFE_INTEGER };
			}
		);
		const bought: number[] = [];
		let spent = 0;
		for ( const step of plan ) {
			if ( step.kind === "mastery" ) {
				masteries.set( step.id, step.toLevel );
				spent += step.cost;
			} else if ( step.kind === "skill" ) {
				learned.add( step.id );
				bought.push( step.id );
				spent += step.cost;
			}
		}
		sp -= spent;
		const firstLevel = first === undefined ? level : masteries.get( first ) ?? 0;
		if ( firstLevel < cap ) gapLevels.push( level );
		// What the build would still learn now: open non-passive rows it could not pay for.
		const wanted = buildRowFilter( q.build, learnable, masteries );
		const waitingRows = learnable.filter( row =>
			!learned.has( row.id ) && !row.passive && wanted( row ) &&
			row.masteries.every( m => !m.ID || (masteries.get( m.ID ) ?? 0) >= m.Level )
		);
		const highest = Math.max( 0, ...masteries.values() );
		const income = levelSkillPoints( economy, Math.max( 0, level - highest ), q.spMultiplier ?? 1 );
		steps.push( {
			level,
			spAtLevel,
			spent,
			bought,
			firstMastery: firstLevel,
			waiting: waitingRows.reduce( ( s, r ) => s + r.spCost, 0 ),
			waitingRows: waitingRows.map( r => r.id ),
			income
		} );
		sp += income;
	}
	return { steps, gapLevels };
}
