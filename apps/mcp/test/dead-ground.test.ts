/*
===========================================================================

dead-ground.test.ts - leaving ground where shots do no damage
(runtime-combat.ts stallTick). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { stallTick } from "../src/runtime-combat";

test("Three targets that take no damage about one place make the hunt leave it", () => {
	const left: unknown[] = [], excluded: unknown[] = [];
	const runtime = {
		walledUntil: new Map<number, number>(),
		stuckCentres: excluded,
		unsticking: null,
		client: { note: () => {} },
		stepAround: async () => {},
		leaveStuckArea: async ( h: unknown ) => void left.push( h )
	} as unknown as ThisParameterType<typeof stallTick>;
	const h = {
		plan: { stay: false, targets: [] },
		skipped: new Set<number>(),
		stall: null,
		target: 0
	} as unknown as Parameters<typeof stallTick>[0];
	const here = { x: 7100, y: 1600, dungeon: false };
	let now = 1000;
	const giveUp = ( gid: number ) => {
		const target = { gid, hp: 50, name: "Stone", pos: here } as unknown as Parameters<typeof stallTick>[1];
		stallTick.call( runtime, h, target, here, now );
		now += 60000;
		assert.equal( stallTick.call( runtime, h, target, here, now ), true );
	};
	giveUp( 1 );
	giveUp( 2 );
	assert.equal( left.length, 0 );
	giveUp( 3 );
	assert.equal( left.length, 1 );
	assert.equal( excluded.length, 3 );
});
