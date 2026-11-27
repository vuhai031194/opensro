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
const DISTANCE_SCALE = 400;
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
	readonly masteries: readonly { readonly ID: number; readonly Level: number; }[];
}

export interface PlanState {
	readonly level: number;
	readonly skillPoints: number;
	readonly statPoints: number;
	readonly masteries: readonly { readonly id: number; readonly level: number; }[];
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

/*
================
planBuild

The next steps for a saved build with the points the character holds:

	1. stat points by the build's style;
	2. the first build mastery that may still rise (the caller's rule
	   says which may: price, level cap, total cap), first to last in the
	   build's order, while SP lasts;
	3. skills of the build's masteries the client's rules allow now,
	   attacks first, then buffs, then passives; within a kind, the
	   higher level first (an upgrade of a known line before a new
	   level-1 skill), then the cheaper.

Masteries come before skills: a mastery level raises every skill of the
mastery and unlocks the next ones. A skill that the SP left after the
masteries cannot pay waits for the next call, so SP never piles up past
the price of the next step.
================
*/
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
	const buildSet = new Set( build.masteries );
	const usable = ( row: SkillRowView ) =>
		row.trainable && row.masteries.length > 0 &&
		row.masteries.every( m => !m.ID || buildSet.has( m.ID ) ) &&
		row.masteries.every( m => !m.ID || (levels.get( m.ID ) ?? 0) >= m.Level );
	// New skill lines of the build's masteries come before mastery levels, the
	// first mastery's first: a healer's first heal, a fighter's next attack or
	// the second mastery's imbue is worth more than one more mastery level
	// (playtest 2026-11-27: a level-5 Force spent its 6 SP on levels and a buff
	// and had no heal; a level-5 nuker had neither imbue).
	const learned = new Set<number>();
	const rank = ( row: SkillRowView ) => {
		const i = build.masteries.findIndex( id => row.masteries.some( m => m.ID === id ) );
		return i < 0 ? build.masteries.length : i;
	};
	const learnFirstLines = () => {
		const open = learnable
			.filter( row => row.level === 1 && !row.passive && !learned.has( row.id ) && usable( row ) )
			.sort( ( a, b ) => rank( a ) - rank( b ) || a.spCost - b.spCost );
		for ( const row of open ) {
			if ( row.spCost > sp ) continue;
			sp -= row.spCost;
			learned.add( row.id );
			steps.push( { kind: "skill", id: row.id, cost: row.spCost, what: skillKind( row ) } );
		}
	};
	learnFirstLines();
	// Raise masteries one level at a time, the build's first mastery up to the
	// character level before the next one moves. A line a raise opens is learned
	// before the next raise (playtest: a level-7 Heuksal spent 8 SP on levels and
	// could not afford the area attack its own raise had opened).
	for ( const id of build.masteries ) {
		for ( let guard = 0; guard < 200; guard++ ) {
			const now = levels.get( id ) ?? 0;
			if ( now >= state.level ) break;
			const rule = masteryRule( id, now );
			if ( rule.reason || rule.cost > sp ) break;
			sp -= rule.cost;
			levels.set( id, now + 1 );
			steps.push( { kind: "mastery", id, toLevel: now + 1, cost: rule.cost } );
			learnFirstLines();
		}
	}
	const candidates = learnable
		.filter( row => !learned.has( row.id ) && usable( row ) )
		.sort( ( a, b ) =>
			KIND_ORDER[skillKind( a )] - KIND_ORDER[skillKind( b )] || b.level - a.level || a.spCost - b.spCost
		);
	for ( const row of candidates ) {
		if ( row.spCost > sp ) continue;
		sp -= row.spCost;
		steps.push( { kind: "skill", id: row.id, cost: row.spCost, what: skillKind( row ) } );
	}
	return steps;
}
