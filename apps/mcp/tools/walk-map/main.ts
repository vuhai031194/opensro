/*
===========================================================================

main.ts - ask every walk the area search may want, once (walk-map.mjs)

Hubs: each town's Blacksmith and every outdoor teleport's landing. Goals:
the centre of every field huntAreas makes for any level and window, merged
where they stand close together, and the hubs themselves. Each pair within
PAIR_MOST in a straight line is asked of the server's planner through
src/areas.ts Walks, as the game asks it. What is known already in the output
file is kept, so an interrupted run goes on.

	walk-map-main.mjs <textdata> <world-authority> <navquery> <atlas.json> <out.json> [jobs] [--count]

===========================================================================
*/
import { readFileSync, writeFileSync } from "node:fs";
import { placePoints } from "../../src/actions";
import { Walks } from "../../src/areas";
import { distance, type WorldPoint } from "../../src/geo";
import { huntAreas, parseAtlas } from "../../src/guide";
import { loadNames, namesLoaded } from "../../src/names";
import { NavQuery } from "../../src/nav";
import { loadTeleports } from "../../src/teleports";
import { WALK_MAP_FORMAT, type WalkMapFile } from "../../src/walk-map";

const PAIR_MOST = 2600;
const HUB_APART = 250;
const GOAL_APART = 90;
const SAVE_EVERY = 200;
const JOBS = 8;
// Every window the hunt and the guide look with: farm.ts, outgrown.ts,
// int-farm.ts (its ceiling goes down a few levels) and the plain ones.
const WINDOWS = [
	{ below: 2, above: 1 },
	{ below: 2, above: 2 },
	{ below: 1, above: 3 },
	{ below: 0, above: 3 },
	{ below: 0, above: 4 },
	{ below: -1, above: 5 },
	{ below: 3, above: 0 },
	{ below: 6, above: 0 },
	{ below: 6, above: -2 }
] as const;

const [textdata, authority, navquery, atlasFile, out, jobs] = process.argv.slice( 2 );
loadNames( textdata, "en" );
const atlas = parseAtlas( JSON.parse( readFileSync( atlasFile, "utf8" ) ) );
const merged = ( points: readonly WorldPoint[], apart: number ) => {
	const kept: WorldPoint[] = [];
	for ( const p of points ) if ( !kept.some( k => distance( k, p ) < apart ) ) kept.push( p );
	return kept;
};
const teleports = loadTeleports( namesLoaded() );
const linked = new Set( teleports.links.flatMap( l => [ l.source, l.target ] ) );
const hubs = merged(
	[
		...placePoints( "Blacksmith" ),
		...[ ...teleports.points.values() ].filter( p => linked.has( p.id ) && !p.arrival.dungeon ).map( p =>
			p.arrival
		)
	],
	HUB_APART
);
const centres: WorldPoint[] = [];
const top = Math.max( ...atlas.map( a => a.level ) );
for ( let level = 1; level <= top; level++ ) {
	for ( const window of WINDOWS ) {
		const areas = huntAreas( atlas, { level, from: hubs[0]!, ...window, limit: 100000, maxDistance: 0 } );
		centres.push( ...areas.map( a => a.center ) );
	}
}
const goals = [ ...hubs, ...merged( centres, GOAL_APART ) ];
const pairs: [number, number][] = [];
for ( const [h, hub] of hubs.entries() ) {
	for ( const [g, goal] of goals.entries() ) {
		const off = distance( hub, goal );
		// Between two hubs one way round is enough (walk-map.ts length).
		if ( off > 1 && off <= PAIR_MOST && !(g < hubs.length && g < h) ) pairs.push( [ h, g ] );
	}
}
const round = ( p: WorldPoint ): [number, number] => [ Math.round( p.x ), Math.round( p.y ) ];
const walks = hubs.map( () => new Map<number, number>() );
try {
	const old = JSON.parse( readFileSync( out, "utf8" ) ) as WalkMapFile;
	const same =
		JSON.stringify( [ old.hubs, old.goals ] ) === JSON.stringify( [ hubs.map( round ), goals.map( round ) ] );
	if ( same ) { for ( const [h, row] of old.walks.entries() ) for ( const [g, w] of row ) walks[h]!.set( g, w ); }
} catch {
	// A first run.
}
const todo = pairs.filter( ( [h, g] ) => !walks[h]!.has( g ) )
	.sort( ( a, b ) => distance( hubs[a[0]]!, goals[a[1]]! ) - distance( hubs[b[0]]!, goals[b[1]]! ) );
console.error( `${hubs.length} hubs, ${goals.length} goals, ${pairs.length} walks, ${todo.length} to ask` );
if ( process.argv.includes( "--count" ) ) process.exit( 0 );

const save = () =>
	writeFileSync(
		out,
		JSON.stringify( {
			format: WALK_MAP_FORMAT,
			version: 1,
			hubs: hubs.map( round ),
			goals: goals.map( round ),
			walks: walks.map( m => [ ...m ].sort( ( a, b ) => a[0] - b[0] ) )
		} )
	);
const began = Date.now();
let done = 0, next = 0, silent = 0;
await Promise.all( Array.from( { length: Number( jobs ) || JOBS }, async () => {
	const planner = new Walks( new NavQuery( navquery, authority ) );
	while ( next < todo.length ) {
		const [h, g] = todo[next++]!;
		const walk = await planner.length( hubs[h]!, goals[g]! );
		// The service could not say: left out, asked in play.
		if ( walk === undefined ) silent++;
		else walks[h]!.set( g, walk === null ? -1 : Math.round( walk ) );
		if ( ++done % SAVE_EVERY === 0 ) {
			save();
			const left = (Date.now() - began) / done * (todo.length - done) / 60000;
			console.error( `${done}/${todo.length}, ${silent} unanswered, about ${left.toFixed( 0 )} min left` );
		}
	}
} ) );
save();
console.error(
	`done: ${todo.length} walks in ${((Date.now() - began) / 60000).toFixed( 1 )} min, ${silent} unanswered`
);
process.exit( 0 );
