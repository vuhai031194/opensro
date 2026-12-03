/*
===========================================================================

dead-ground.test.ts - leaving ground where shots do no damage
(runtime-stall.ts stallTick). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { stallTick, stepAround } from "../src/runtime-stall";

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

test("A step toward the target walks before the hunt presses again", async () => {
	// sro-62, 2026-12-01: a press sent at once replaced the step's move; 331 "no damage while standing still" in a round.
	const moves: unknown[] = [];
	const gameplay = { moving: false };
	const runtime = {
		walledUntil: new Map<number, number>(),
		deps: { nav: null },
		client: {
			gameplay,
			note: () => {},
			localPosition: () => ({ point: { x: 7100, y: 1600, dungeon: false }, height: 0 }),
			command: ( c: unknown ) => moves.push( c )
		}
	} as unknown as ThisParameterType<typeof stallTick>;
	const target = { gid: 9, hp: 50, name: "Bee", pos: { x: 7130, y: 1600, dungeon: false } };
	const h = { skipped: new Set<number>(), stall: null, target: 9 } as unknown as Parameters<typeof stallTick>[0];
	(runtime as unknown as { hunt: unknown; }).hunt = h;
	await stepAround.call( runtime, h, target as never );
	assert.equal( moves.length, 1, "the step's move went out" );
	const here = { x: 7100, y: 1600, dungeon: false }, now = Date.now();
	assert.equal( stallTick.call( runtime, h, target as never, here, now ), true, "held: no press yet" );
	gameplay.moving = true;
	assert.equal( stallTick.call( runtime, h, target as never, here, now + 500 ), true, "walking" );
	gameplay.moving = false;
	assert.equal( stallTick.call( runtime, h, target as never, here, now + 1500 ), false, "walked: the presses go on" );
});
