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
export * from "./builds";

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
	// The gap above the level an area scores best at (farm.ts), 1 by default.
	readonly sweet?: number;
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
// Only nests THREAT_FROM levels or more past the window threaten an area, and
// they drop it only when they are THREAT_DROP_LEAST and THREAT_DROP_SHARE of
// its own nests; fewer cost THREAT_COST of the score each. Any one stronger
// nest beside a field dropped it: at level 33-43 nothing near Jangan,
// Donwhang or Tarim was left, the hunts walked 13 minutes to Samarkand, and
// two archers died on such walks (playtest, 2026-11-30).
const THREAT_FROM = 3;
const THREAT_DROP_LEAST = 2;
const THREAT_DROP_SHARE = 0.34;
const THREAT_COST = 0.3;
const MIN_RADIUS = 30;
const MAX_RADIUS = 120;
// Score per level of the area's mean above the character: more EXP a kill up
// to one level above; past that a solo character dies (AI_Pet03, level 5 and
// out of potions, died to a level-7 swamp the old upward bonus ranked first).
const LEVEL_GAIN = 0.08;
const LEVEL_RISK = 0.12;
// Higher fields this near an area are where the hunt goes next (owner,
// 2026-11-29): each of their nests adds CHAIN_GAIN, up to CHAIN_MOST.
const CHAIN_RANGE = 800;
const CHAIN_GAIN = 0.01;
const CHAIN_MOST = 0.2;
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
within AREA_RADIUS of it. An area where nests well above the window
(THREAT_FROM) are a fair share of its own is dropped: the hunt would skip
them, and they may kill the character; a few cost it score.
================
*/
export function huntAreas( atlas: readonly AtlasEntry[], q: HuntQuery, skipped?: HuntSkips ): HuntArea[] {
	const below = q.below ?? DEFAULT_BELOW, above = q.above ?? DEFAULT_ABOVE;
	const lo = Math.max( 1, q.level - below ), hi = q.level + above;
	const anchors: Anchor[] = [];
	const danger: { point: WorldPoint; level: number; }[] = [];
	for ( const entry of atlas ) {
		const inWindow = entry.level >= lo && entry.level <= hi;
		const tooStrong = entry.level > hi && entry.level <= hi + DANGER_SPAN;
		if ( !inWindow && !tooStrong ) continue;
		for ( const p of entry.points ) {
			const point = toWorld( p.regionId, p.x, p.z );
			if ( tooStrong ) danger.push( { point, level: entry.level } );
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
		const threats = anchorsNear( dangerGrid, center, radius + DANGER_MARGIN )
			.filter( d => d.level >= hi + THREAT_FROM ).length;
		if ( threats >= Math.max( THREAT_DROP_LEAST, members.length * THREAT_DROP_SHARE ) ) {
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
		const sweet = q.sweet ?? 1;
		const levelFit = Math.min(
			Math.max( 1.3, 1 + LEVEL_GAIN * sweet ),
			Math.max( 0.6, 1 + LEVEL_GAIN * Math.min( gap, sweet ) - LEVEL_RISK * Math.max( 0, gap - sweet ) )
		);
		const higher = anchorsNear( dangerGrid, center, CHAIN_RANGE ).length;
		const chain = 1 + Math.min( CHAIN_MOST, CHAIN_GAIN * higher );
		const supplyDistance = q.supply?.length ?
			Math.min( ...q.supply.map( s => distance( s, center ) ) ) :
			undefined;
		const score = Math.pow( members.length, 0.8 ) * levelFit * chain / (1 + far / DISTANCE_SCALE) /
			(1 + (supplyDistance ?? 0) / SUPPLY_SCALE) / (1 + THREAT_COST * threats);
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
