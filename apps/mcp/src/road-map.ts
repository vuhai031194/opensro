/*
===========================================================================

road-map.ts - the long ways of the open world, worked out beforehand

The route planner answers some hundred units in well under a second and gives
up on two thousand. Long walks then went a stride at a time straight at the
goal: from Hotan to a field 2,082 units north-east, into a dead end in the
north and back, seven minutes (play, 2026-12-03). The server tool sro-roadmap
laid a lattice of spots, 100 units apart, over the land around every field and
town and asked the planner which of them a walk joins; the fields and towns are
spots too. The way over the whole map is found here in milliseconds; the walk then asks the planner for its
next few hundred units only (nav-stride.ts roadStride).

Lengths are a little over the planner's own (3% in the middle of 6,268 walks
of walk-map.json): the lattice goes round its corners. The file belongs to one
world, as walk-map.json does, and is made again after it:

	cd apps/server && go run ./cmd/tools/sro-roadmap -world-authority <dir> \
		-walks ../mcp/walk-map.json -out ../mcp/road-map.json

===========================================================================
*/
import { readFileSync } from "node:fs";
import { distance, type WorldPoint } from "./geo";

export const ROAD_MAP_FORMAT = "sro-road-map";
// A way starts and ends at spots this near its ends, in a straight line; of two
// such spots the nearer is better than its distance says, for nothing is known
// of the ground up to it.
const SPOT_REACH = 150;
const OFF_ROAD = 1.3;
// On a spot: a field's own, or where a walk was measured from. Its ways are the
// only ones: the field of (-4023, 153) has a spot 148 units off over a cliff, and
// its way read as 907 units where it is 3,000 round the mountain. A hunt sent
// there walked to and fro under the cliff (play, 2026-12-04).
const ON_SPOT = 10;
export interface RoadMapFile {
	readonly format: typeof ROAD_MAP_FORMAT;
	readonly version: 1;
	readonly step: number;
	readonly spots: readonly (readonly [number, number])[];
	// Two spots and the length of the way between them.
	readonly ways: readonly (readonly [number, number, number])[];
}

// A way over the map: its spots, the goal last, and its length.
export interface Way {
	readonly points: readonly WorldPoint[];
	readonly length: number;
}

interface Near {
	readonly spot: number;
	readonly off: number;
}

const key = ( x: number, y: number ) => `${x},${y}`;

/*
================
OpenSpots

The spots still to look at, the one of the least way first (a binary heap).
================
*/
class OpenSpots {
	private readonly heap: (readonly [number, number])[] = [];

	push( cost: number, spot: number ) {
		const heap = this.heap;
		let at = heap.push( [ cost, spot ] ) - 1;
		while ( at > 0 ) {
			const up = (at - 1) >> 1;
			if ( heap[up]![0] <= heap[at]![0] ) break;
			[heap[up], heap[at]] = [ heap[at]!, heap[up]! ];
			at = up;
		}
	}

	pop(): number | undefined {
		const heap = this.heap, top = heap[0], last = heap.pop();
		if ( !top || !last ) return undefined;
		if ( heap.length ) {
			heap[0] = last;
			for ( let at = 0;; ) {
				let down = 2 * at + 1;
				if ( down >= heap.length ) break;
				if ( down + 1 < heap.length && heap[down + 1]![0] < heap[down]![0] ) down++;
				if ( heap[at]![0] <= heap[down]![0] ) break;
				[heap[at], heap[down]] = [ heap[down]!, heap[at]! ];
				at = down;
			}
		}
		return top[1];
	}
}

/*
================
RoadMap
================
*/
export class RoadMap {
	private readonly step: number;
	private readonly spots: readonly WorldPoint[];
	private readonly byCell = new Map<string, number[]>();
	private readonly joins: { readonly to: number; readonly length: number; }[][];

	constructor( file: RoadMapFile ) {
		this.step = file.step;
		this.spots = file.spots.map( ( [x, y] ) => ({ x, y, dungeon: false }) );
		this.joins = this.spots.map( () => [] );
		for ( const [a, b, length] of file.ways ) {
			this.joins[a]!.push( { to: b, length } );
			this.joins[b]!.push( { to: a, length } );
		}
		for ( const [i, p] of this.spots.entries() ) {
			const cell = key( Math.round( p.x / this.step ), Math.round( p.y / this.step ) ),
				there = this.byCell.get( cell );
			if ( there ) there.push( i );
			else this.byCell.set( cell, [ i ] );
		}
	}

	// The joined spots within SPOT_REACH of a point, or the one it stands on.
	private near( p: WorldPoint ): Near[] {
		const out: Near[] = [], cells = Math.ceil( SPOT_REACH / this.step );
		const cx = Math.round( p.x / this.step ), cy = Math.round( p.y / this.step );
		for ( let x = cx - cells; x <= cx + cells; x++ ) {
			for ( let y = cy - cells; y <= cy + cells; y++ ) {
				for ( const spot of this.byCell.get( key( x, y ) ) ?? [] ) {
					const off = distance( this.spots[spot]!, p );
					if ( off <= SPOT_REACH && this.joins[spot]!.length ) out.push( { spot, off } );
				}
			}
		}
		const on = out.filter( n => n.off <= ON_SPOT ).sort( ( a, b ) => a.off - b.off )[0];
		return on ? [ on ] : out;
	}

	/*
	================
	way

	The shortest way over the map between two outdoor points; undefined where it
	knows none, which does not say there is none.
	================
	*/
	way( from: WorldPoint, to: WorldPoint ): Way | undefined {
		if ( from.dungeon || to.dungeon ) return undefined;
		const ends = new Map( this.near( to ).map( n => [ n.spot, n.off * OFF_ROAD ] ) );
		if ( !ends.size ) return undefined;
		const cost = new Map<number, number>(), before = new Map<number, number>(), open = new OpenSpots();
		const reach = ( spot: number, length: number, by: number ) => {
			if ( length >= (cost.get( spot ) ?? Infinity) ) return;
			cost.set( spot, length );
			before.set( spot, by );
			open.push( length + distance( this.spots[spot]!, to ), spot );
		};
		for ( const n of this.near( from ) ) reach( n.spot, n.off * OFF_ROAD, -1 );
		const done = new Set<number>();
		let best = Infinity, last = -1;
		for ( let at = open.pop(); at !== undefined; at = open.pop() ) {
			if ( done.has( at ) ) continue;
			done.add( at );
			const here = cost.get( at )!;
			// Nothing open is nearer than this one, the rest of its way straight.
			if ( here + distance( this.spots[at]!, to ) >= best ) break;
			const end = ends.get( at );
			if ( end !== undefined && here + end < best ) {
				best = here + end;
				last = at;
			}
			for ( const j of this.joins[at]! ) if ( !done.has( j.to ) ) reach( j.to, here + j.length, at );
		}
		if ( last < 0 ) return undefined;
		const points: WorldPoint[] = [ to ];
		for ( let at = last; at >= 0; at = before.get( at )! ) points.unshift( this.spots[at]! );
		return { points, length: best };
	}
}

/*
================
loadRoadMap

The map beside the bundle; null without one, or with one of another kind.
================
*/
export function loadRoadMap( file: string ): RoadMap | null {
	try {
		const map = JSON.parse( readFileSync( file, "utf8" ) ) as RoadMapFile;
		return map.format === ROAD_MAP_FORMAT && map.version === 1 ? new RoadMap( map ) : null;
	} catch {
		return null;
	}
}
