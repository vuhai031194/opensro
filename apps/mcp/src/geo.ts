/*
===========================================================================

geo.ts - Silkroad coordinates as players read them

The wire speaks region-local positions: a region id (low byte X sector,
high byte Y sector, bit 15 a dungeon) and x/z in tenths of a unit inside
the 192-unit region. Players and guides use the world map coordinates
instead, which is what the AI sees and types.

===========================================================================
*/

export const REGION_SIZE = 192;
const SECTOR_X_ORIGIN = 135;
const SECTOR_Y_ORIGIN = 92;
const DUNGEON_BIT = 0x8000;

export interface WorldPoint {
	readonly x: number;
	readonly y: number;
	readonly dungeon: boolean;
}

export interface WirePose {
	readonly regionId: number;
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly angle: number;
}

/*
================
toWorld
================
*/
export function toWorld( regionId: number, x: number, z: number ): WorldPoint {
	if ( regionId & DUNGEON_BIT ) {
		return { x: x / 10, y: z / 10, dungeon: true };
	}
	const sx = regionId & 0xff, sy = (regionId >> 8) & 0x7f;
	return {
		x: (sx - SECTOR_X_ORIGIN) * REGION_SIZE + x / 10,
		y: (sy - SECTOR_Y_ORIGIN) * REGION_SIZE + z / 10,
		dungeon: false
	};
}

/*
================
fromWorld

A field point back to the wire's region-local pose. Height is the
caller's: the server settles the mover on the ground it finds.
================
*/
export function fromWorld( x: number, y: number, height: number ): WirePose {
	const sx = Math.floor( x / REGION_SIZE ) + SECTOR_X_ORIGIN;
	const sy = Math.floor( y / REGION_SIZE ) + SECTOR_Y_ORIGIN;
	return {
		regionId: (sy << 8) | sx,
		x: (x - (sx - SECTOR_X_ORIGIN) * REGION_SIZE) * 10,
		y: height,
		z: (y - (sy - SECTOR_Y_ORIGIN) * REGION_SIZE) * 10,
		angle: 0
	};
}

/*
================
distance
================
*/
export function distance( a: WorldPoint, b: WorldPoint ): number {
	return Math.hypot( a.x - b.x, a.y - b.y );
}

/*
================
distanceToSegment

How near p comes to the straight walk from a to b.
================
*/
export function distanceToSegment(
	p: { x: number; y: number; },
	a: { x: number; y: number; },
	b: { x: number; y: number; }
): number {
	const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
	const t = length ? Math.max( 0, Math.min( 1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length ) ) : 0;
	return Math.hypot( p.x - (a.x + t * dx), p.y - (a.y + t * dy) );
}

const COMPASS = [ "E", "NE", "N", "NW", "W", "SW", "S", "SE" ];

/*
================
direction

Compass direction from a to b (north is +y on the world map).
================
*/
export function direction( a: WorldPoint, b: WorldPoint ): string {
	const dx = b.x - a.x, dy = b.y - a.y;
	if ( Math.hypot( dx, dy ) < 0.5 ) return "here";
	const sector = Math.round( Math.atan2( dy, dx ) / (Math.PI / 4) );
	return COMPASS[(sector + 8) % 8] ?? "?";
}
