/*
===========================================================================

pill-trip.test.ts - a hunt goes for universal pills before they run out
(runtime-cure.ts pillTrip). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { pillTrip } from "../src/runtime-cure";
import type { HuntPlan } from "../src/runtime";
import type { HuntState } from "../src/runtime-shared";
import { PLAN, scriptedCharacter } from "./reflex-fixture";

test("A hunt that met effects goes for pills between fights, once in a while", () => {
	const tasks: string[] = [];
	const runtime = ( met: number ) =>
		({
			curedAt: { points: met, none: 0 },
			client: { gameplay: { inventory: [] }, localGid: () => 1, simTimeMs: 0, note: () => {} },
			restockAffordable: () => null,
			runTask: ( name: string ) => (tasks.push( name ), true)
		}) as unknown as Parameters<typeof pillTrip>[0];
	assert.equal( pillTrip( runtime( 0 ), false, 1000 ), false, "never met an effect" );
	const hunting = runtime( 5 );
	assert.equal( pillTrip( hunting, true, 1000 ), false, "mid-fight, not a zombie" );
	assert.equal( pillTrip( hunting, false, 2000 ), true );
	assert.equal( pillTrip( hunting, false, 3000 ), false, "just gone" );
	assert.deepEqual( tasks, [ "low on universal pills: restock" ] );
});

test("A fight on the way to the area does not go for pills: they wait for the area", () => {
	// sro-62, 2026-12-01: a glaive with 39 pills went back to its town from the middle of a valley walked 14 minutes.
	const tasks: string[] = [];
	const { client, runtime } = scriptedCharacter();
	Object.assign( client, { localVitals: () => ({ hp: 1000, maxHp: 1000, mp: 500, maxMp: 500 }) } );
	Object.assign( runtime, {
		curedAt: { points: 5, none: 0 },
		restockAffordable: () => null,
		// The pill trips only: the bag holds no HP potions either.
		runTask: ( name: string ) => (/pills/.test( name ) && tasks.push( name ), true)
	} );
	const hunt = ( returnTo: HuntPlan | null ) => ({ target: 0, returnTo, plan: PLAN }) as unknown as HuntState;
	runtime.supplyTick( hunt( PLAN ), 1000 );
	assert.deepEqual( tasks, [], "on the way" );
	runtime.supplyTick( hunt( null ), 2000 );
	assert.deepEqual( tasks, [ "low on universal pills: restock" ], "at the area, between fights" );
});
