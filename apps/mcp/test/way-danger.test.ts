/*
===========================================================================

way-danger.test.ts - strong monsters beside the road to a field

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { fromWorld } from "../src/geo";
import type { AtlasEntry } from "../src/guide";
import { askStrongOnWay, offRoad, strongOnWay } from "../src/way-danger";

const at = ( x: number, y: number ) => ({ x, y, dungeon: false });
const nest = ( name: string, level: number, x: number, y: number ) => {
	const wire = fromWorld( x, y, 0 );
	const points = [ { regionId: wire.regionId, x: wire.x, z: wire.z } ];
	return { refObjId: level, name, nameKey: name, level, points } as AtlasEntry;
};

test("How far a spot lies off a road is measured to its legs, not its corners", () => {
	const road = [ at( 0, 0 ), at( 100, 0 ), at( 100, 100 ) ];
	assert.equal( offRoad( at( 50, 20 ), road ), 20 );
	assert.equal( offRoad( at( 130, 50 ), road ), 30 );
	assert.equal( offRoad( at( -30, 40 ), road ), 50 );
});

test("The strongest monsters beside the road are named, the field's own and those near the level are not", () => {
	// Play, 2026-12-03: a level-39 archer to a level-43 field, through level 46.
	const road = [ at( 0, 0 ), at( 800, 0 ) ], q = { level: 39, goal: at( 800, 0 ), radius: 100 };
	const atlas = [
		nest( "Ape", 46, 400, 20 ),
		nest( "Wolf", 43, 300, 0 ),
		nest( "Lord", 50, 780, 0 ),
		nest( "Far", 60, 400, 300 )
	];
	const strong = strongOnWay( atlas, road, q )!;
	assert.deepEqual( [ strong.name, strong.level, Math.round( strong.at.x ), Math.round( strong.at.y ) ], [
		"Ape",
		46,
		400,
		20
	] );
	assert.equal( strongOnWay( atlas, road, { ...q, level: 42 } ), undefined );
});

test("A long walk is looked along by the road map, the way it will go", async () => {
	const points = [ at( 0, 600 ), at( 1000, 600 ), at( 1000, 0 ) ];
	const nav = {
		available: () => true,
		roads: { way: () => ({ points, length: 2200 }) },
		ask: async () => assert.fail( "the planner is not asked for what it cannot answer in time" )
	} as unknown as Parameters<typeof askStrongOnWay>[0];
	const atlas = [ nest( "Straight on", 50, 500, 0 ), nest( "Round", 46, 500, 610 ) ];
	const strong = await askStrongOnWay( nav, atlas, at( 0, 0 ), { level: 39, goal: at( 1000, 0 ), radius: 100 } );
	assert.equal( strong?.name, "Round" );
});
