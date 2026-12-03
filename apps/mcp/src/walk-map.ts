/*
===========================================================================

walk-map.ts - walk lengths worked out beforehand

Choosing the next hunting area asks how long the walk from a town is to a
dozen fields, one route search after another, 1 to 10 seconds each: at x100
EXP the answer came after the levels it was for (owner, 2026-12-03: "tính
bằng giây"). The ground does not change, so tools/walk-map.mjs asks them all
once: from every hub (a town, a teleport's landing) to every field the spawn
atlas makes for any level. A question near a hub and near such a field is
then a lookup; everything else is asked of the route service as before
(areas.ts Walks).

The file belongs to one spawn atlas and one world: made again when either
changes (the tool's header says how).

===========================================================================
*/
import { readFileSync } from "node:fs";
import type { Walk } from "./areas";
import { distance, type WorldPoint } from "./geo";

export const WALK_MAP_FORMAT = "sro-walk-map";
// A start this near a hub, and a goal this near a mapped one, are answered
// from the map, the rest of the way added in a straight line.
const HUB_REACH = 350;
export const GOAL_REACH = 100;

export interface WalkMapFile {
	readonly format: typeof WALK_MAP_FORMAT;
	readonly version: 1;
	readonly hubs: readonly (readonly [number, number])[];
	readonly goals: readonly (readonly [number, number])[];
	// Per hub, goal index then length; -1: no walk reaches it.
	readonly walks: readonly (readonly (readonly [number, number])[])[];
}

interface Goal {
	readonly at: WorldPoint;
	readonly index: number;
}

const point = ( [x, y]: readonly [number, number] ): WorldPoint => ({ x, y, dungeon: false });
const cell = ( x: number, y: number ) => `${Math.floor( x / GOAL_REACH )},${Math.floor( y / GOAL_REACH )}`;

/*
================
WalkMap
================
*/
export class WalkMap {
	private readonly hubs: readonly WorldPoint[];
	private readonly grid = new Map<string, Goal[]>();
	private readonly walks: readonly ReadonlyMap<number, number>[];

	constructor( file: WalkMapFile ) {
		this.hubs = file.hubs.map( point );
		this.walks = file.walks.map( row => new Map( row ) );
		for ( const [index, goal] of file.goals.entries() ) {
			const at = point( goal ), key = cell( at.x, at.y );
			const bucket = this.grid.get( key );
			if ( bucket ) bucket.push( { at, index } );
			else this.grid.set( key, [ { at, index } ] );
		}
	}

	/*
	================
	length

	The walk between two points, either way round; null where none leads,
	undefined where the map does not know.
	================
	*/
	length( from: WorldPoint, to: WorldPoint ): Walk {
		if ( from.dungeon || to.dungeon ) return undefined;
		const out = this.fromHub( from, to );
		return out === undefined ? this.fromHub( to, from ) : out;
	}

	private fromHub( from: WorldPoint, to: WorldPoint ): Walk {
		let hub = -1, near = HUB_REACH;
		for ( const [i, at] of this.hubs.entries() ) {
			const off = distance( at, from );
			if ( off > near ) continue;
			hub = i;
			near = off;
		}
		if ( hub < 0 ) return undefined;
		let best: Walk, off = GOAL_REACH;
		const gx = Math.floor( to.x / GOAL_REACH ), gy = Math.floor( to.y / GOAL_REACH );
		for ( let dx = -1; dx <= 1; dx++ ) {
			for ( let dy = -1; dy <= 1; dy++ ) {
				for ( const goal of this.grid.get( `${gx + dx},${gy + dy}` ) ?? [] ) {
					const walk = this.walks[hub].get( goal.index ), beside = distance( goal.at, to );
					if ( walk === undefined || beside > off ) continue;
					off = beside;
					best = walk < 0 ? null : walk + near + beside;
				}
			}
		}
		return best;
	}
}

/*
================
loadWalkMap

The map beside the bundle; null without one, or with one of another kind.
================
*/
export function loadWalkMap( file: string ): WalkMap | null {
	try {
		const map = JSON.parse( readFileSync( file, "utf8" ) ) as WalkMapFile;
		return map.format === WALK_MAP_FORMAT && map.version === 1 ? new WalkMap( map ) : null;
	} catch {
		return null;
	}
}
