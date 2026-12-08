/*
===========================================================================

teleports.ts - where the gates, ferries and soldiers can take a character

Read from the server's game-data textdata the MCP already loads names
from: teleportdata.txt (each teleport point: id, codename, the NPC or
building that serves it, zone name, arrival point) and teleportlink.txt
(owner -> target, fee, conditions). The server keeps only rows whose
scheduling columns read 1 and 0; on VSRO data column 4 is 0 everywhere
and the server reads it as 1 (LOCAL VSRO PATCH, portal_catalog.go), so
both are accepted here. The server stays the judge: a refused travel
comes back as a notice.

===========================================================================
*/
import { existsSync } from "node:fs";
import { join } from "node:path";
import { toWorld, type WorldPoint } from "./geo";
import { places, readUtf16Rows, refForCodename } from "./names";

// teleportdata's world column (portal_catalog.go): 1 is the open field. A
// fortress's gates lead into its own world (Hotan's is 4), arenas and
// temples into theirs, and their arrival points are not on the field map.
export const FIELD_WORLD = 1;
const WORLD_COLUMN = 12;

export interface TeleportPoint {
	readonly id: number;
	readonly codename: string;
	// The NPC or building reference that serves this point.
	readonly ref: number;
	readonly zoneSymbol: string;
	readonly arrival: WorldPoint;
	readonly world: number;
}

export interface TeleportLink {
	readonly source: number;
	readonly target: number;
	readonly fee: number;
	readonly minLevel?: number;
	readonly maxLevel?: number;
	// Condition kind 2: no summoned transport.
	readonly noTransport: boolean;
}

export interface TeleportData {
	readonly points: ReadonlyMap<number, TeleportPoint>;
	readonly links: readonly TeleportLink[];
}

/*
================
parseTeleports

A point served by an NPC rather than a building (GATE_NPC_CH_KISAENG6, the
Jangan Gisaeng's way into the Thieves' Den) carries region 0 and no
coordinates: it stands where its NPC stands (npcAt). Placed at region 0,
it was never "near" anyone and the den could not be entered (play,
2026-12-08). One whose NPC is not known is left out.
================
*/
export function parseTeleports(
	pointRows: readonly string[][],
	linkRows: readonly string[][],
	npcAt: ( ref: number ) => WorldPoint | undefined = () => undefined
): TeleportData {
	const points = new Map<number, TeleportPoint>();
	for ( const r of pointRows ) {
		if ( r[0] !== "1" ) continue;
		const id = Number( r[1] ),
			ref = Number( r[3] ),
			region = Number( r[5] ),
			x = Number( r[6] ),
			z = Number( r[8] ),
			world = Number( r[WORLD_COLUMN] );
		if (
			!Number.isInteger( id ) || !Number.isFinite( x ) || !Number.isFinite( z ) || !Number.isInteger( region ) ||
			!Number.isInteger( world )
		) continue;
		const arrival = region === 0 ? npcAt( ref ) : toWorld( region, x, z );
		if ( !arrival ) continue;
		points.set( id, {
			id,
			codename: r[2] ?? "",
			ref,
			zoneSymbol: r[4] ?? "",
			arrival,
			world
		} );
	}
	const links: TeleportLink[] = [];
	for ( const r of linkRows ) {
		if ( r[0] !== "1" || r.length < 21 ) continue;
		const v = r.slice( 1, 21 ).map( Number );
		if ( v.some( n => !Number.isFinite( n ) ) ) continue;
		if ( (v[3] !== 1 && v[3] !== 0) || v[4] !== 0 ) continue;
		if ( !points.has( v[0] ) || !points.has( v[1] ) ) continue;
		let minLevel: number | undefined, maxLevel: number | undefined, noTransport = false;
		for ( let k = 0; k < 5; k++ ) {
			const kind = v[5 + k * 3], lo = v[6 + k * 3], hi = v[7 + k * 3];
			if ( kind === 1 ) {
				minLevel = lo || undefined;
				maxLevel = hi || undefined;
			}
			if ( kind === 2 ) noTransport = true;
		}
		links.push( { source: v[0], target: v[1], fee: v[2], minLevel, maxLevel, noTransport } );
	}
	return { points, links };
}

let cache: TeleportData | null = null;

export function loadTeleports( textdataDir: string ): TeleportData {
	if ( cache ) return cache;
	const pointsFile = join( textdataDir, "teleportdata.txt" ), linksFile = join( textdataDir, "teleportlink.txt" );
	cache = existsSync( pointsFile ) && existsSync( linksFile ) ?
		parseTeleports( readUtf16Rows( pointsFile ), readUtf16Rows( linksFile ), npcStand ) :
		{ points: new Map(), links: [] };
	return cache;
}

/*
================
npcStand

Where the NPC of a reference stands, from the NPC directory (names.ts places).
================
*/
function npcStand( ref: number ): WorldPoint | undefined {
	const place = ref ? places.find( p => refForCodename( p.codename ) === ref ) : undefined;
	return place ? toWorld( place.regionId, place.x, place.z ) : undefined;
}

export function linksFrom( data: TeleportData, source: number ): TeleportLink[] {
	return data.links.filter( l => l.source === source );
}
