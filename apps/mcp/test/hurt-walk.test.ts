/*
===========================================================================

hurt-walk.test.ts - low HP across the fights on the way (runtime-escape.ts
swarmed). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { threatTick } from "../src/runtime-escape";

test("HP low across several short fights still makes the character get clear", () => {
	const kites: unknown[] = [];
	const runtime = {
		attackers: () => new Set( [ 9 ] ),
		escapeFrom: () => false,
		scares: [] as number[],
		fireBerserk: () => false,
		client: { localVitals: () => ({ hp: 225, maxHp: 1033 }), isDead: () => false, note: () => {} }
	} as unknown as ThisParameterType<typeof threatTick>;
	const mob = { gid: 9, kind: "monster", hp: 100, pos: { x: 1, y: 1, dungeon: false } };
	const here = { point: { x: 0, y: 0, dungeon: false } } as unknown as Parameters<typeof threatTick>[2];
	const fight = ( now: number ) => {
		// every fight on the way is a new hunt state
		const h = {} as Parameters<typeof threatTick>[0];
		const held = threatTick.call( runtime, h, [ mob ] as never, here, 34, now );
		if ( held ) kites.push( h.kite );
		return held;
	};
	assert.equal( fight( 1000 ), false );
	assert.equal( fight( 4000 ), false );
	assert.equal( fight( 7500 ), true );
	assert.equal( kites.length, 1 );
});
