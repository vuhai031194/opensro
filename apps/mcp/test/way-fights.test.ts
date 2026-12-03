/*
===========================================================================

way-fights.test.ts - struck on the way to a hunt: a pack, a field or a
retreat (runtime-walk.ts). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { HuntPlan } from "../src/runtime";
import { newWay } from "../src/runtime-walk";
import { PLAN, scriptedCharacter } from "./reflex-fixture";

test("Struck three times about one spot on the way, the hunt leaves that way for another area", async t => {
	t.mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	// Playtest, 2026-11-30: six fights in two minutes at one ferry dock, then a death there.
	const { client, runtime, notes } = scriptedCharacter();
	(client.gameplay as Record<string, unknown>).progression = { level: 39 };
	let attacker = 28;
	(client as unknown as Record<string, unknown>).tracked = () => [
		{ gid: 7, kind: "monster", level: attacker, hp: 100, pos: { x: 6545, y: 1510, dungeon: false }, raw: {} }
	];
	(runtime as unknown as Record<string, unknown>).attackers = () => new Set( [ 7 ] );
	// The area search is moveOn's own test: here only that it is asked for, from the errand.
	const moves: unknown[][] = [];
	(runtime as unknown as Record<string, unknown>).moveOn = async ( ...args: unknown[] ) => void moves.push( args );
	const inner = runtime as unknown as { startDefence( plan: HuntPlan ): void; dangers: unknown[]; };
	const far = { ...PLAN, center: { x: 7000, y: 1500, dungeon: false } };
	// Playtest, 2026-11-30: level 27-30 monsters "held the way" of a level-39 blade, each time a return scroll.
	for ( let i = 0; i < 3; i++ ) inner.startDefence( far );
	assert.ok( !notes.some( n => /monsters hold the way/.test( n.words ) ), "11 levels under at full HP: no pack" );
	attacker = 35;
	const fight = ( apartMs: number ) => {
		t.mock.timers.tick( apartMs );
		inner.startDefence( far );
	};
	// Play, 2026-12-03: struck again within seconds, one fight read as three.
	for ( const apart of [ 0, 2000, 2000, 2000 ] ) fight( apart );
	fight( 9000 );
	assert.ok( !notes.some( n => /monsters hold the way/.test( n.words ) ), "two fights are no pack yet" );
	// A hunt ordered anew counts its own way only.
	newWay( runtime );
	fight( 9000 );
	fight( 9000 );
	assert.ok( !notes.some( n => /monsters hold the way/.test( n.words ) ), "the order began the count again" );
	fight( 9000 );
	assert.ok( notes.some( n => /Attacked 3 times around \(6540, 1510\) .*monsters hold the way/.test( n.words ) ) );
	assert.equal( runtime.task?.name, "away from monsters on the way" );
	// Packs roam: the spot only makes the fields by it risky (areaCaution).
	assert.equal( inner.dangers.length, 0, "a pack is no place fled from" );
	runtime.cancelTask( "test over" );
	await new Promise( resolve => setImmediate( resolve ) );
	assert.deepEqual(
		moves.map( m => m.slice( 1 ) ),
		[ [ true, true ] ],
		"another area, its hunt started after the errand"
	);
});

test("Hurt on the way by monsters far over its level, it heals in town and hunts another area, never back there", async () => {
	// Play, 2026-12-03: healed in four seconds, a level-39 archer read the reverse return back among level 46 and died.
	for ( const [level, pinned] of [ [ 46, false ], [ 46, true ], [ 40, false ] ] as const ) {
		const { client, runtime, notes } = scriptedCharacter();
		(client.gameplay as Record<string, unknown>).progression = { level: 39 };
		client.gameplay.inventory = [
			{ slot: 20, codename: "ITEM_ETC_SCROLL_RETURN_01", refObjId: 2000, quantity: 5, typeFlags: 0 }
		];
		Object.assign( client, {
			localVitals: () => ({ hp: 700, maxHp: 2000 }),
			tracked: () => [
				{ gid: 7, kind: "monster", level, hp: 100, pos: { x: 6545, y: 1510, dungeon: false }, raw: {} }
			]
		} );
		(runtime as unknown as Record<string, unknown>).attackers = () => new Set( [ 7 ] );
		const inner = runtime as unknown as {
			startDefence( plan: HuntPlan ): void;
			dangers: { x: number; y: number; }[];
			watch: { wanted: boolean; reason: string; };
		};
		inner.startDefence( { ...PLAN, center: { x: 7000, y: 1500, dungeon: false }, stay: pinned } );
		assert.ok( notes.some( n => /Attacked on the way under 40% HP: back to town to heal first/.test( n.words ) ) );
		assert.deepEqual( inner.dangers.map( d => [ d.x, d.y ] ), [ [ 6540, 1510 ] ], "no reverse return goes there" );
		const away = level === 46 && !pinned;
		assert.equal( notes.some( n => /then another area: strong monsters hold this way/.test( n.words ) ), away );
		assert.equal( inner.watch.reason === "monsters on the way", away );
		runtime.cancelTask( "test over" );
		runtime.stop();
	}
});

test("Monsters of its own level striking an unhurt character three times on one walk are a field: it hunts there", () => {
	// sro-62, 2026-12-01: a level-38 glaive was stopped 25 times along one way, never three at one spot.
	const { client, runtime, notes, state } = scriptedCharacter();
	(client.gameplay as Record<string, unknown>).progression = { level: 38 };
	(client as unknown as Record<string, unknown>).tracked = () => [
		{ gid: 7, kind: "monster", level: 39, hp: 100, pos: { x: 6545, y: 1510, dungeon: false }, raw: {} }
	];
	(runtime as unknown as Record<string, unknown>).attackers = () => new Set( [ 7 ] );
	const inner = runtime as unknown as {
		startDefence( plan: HuntPlan ): void;
		hunt: { plan: HuntPlan; } | null;
	};
	const far = { ...PLAN, center: { x: 7000, y: 1500, dungeon: false } };
	for ( const x of [ 6340, 6540, 6740 ] ) {
		state.at = { x, y: 1510 };
		inner.startDefence( far );
	}
	assert.ok( notes.some( n => /Monsters of your level struck 3 times on the way .*hunting here/.test( n.words ) ) );
	assert.ok( !notes.some( n => /monsters hold the way, so the hunt goes/.test( n.words ) ) );
	assert.deepEqual( [ inner.hunt?.plan.center.x, inner.hunt?.plan.center.y ], [ 6740, 1510 ] );
	runtime.stop();
});

test("A fight on the way whose hit is already over still counts toward the field", () => {
	// sro-62, 2026-12-01: four fights with Tuyết Yêu in two minutes read no attackers, and no field was counted.
	const { client, runtime, notes, state } = scriptedCharacter();
	(client.gameplay as Record<string, unknown>).progression = { level: 38 };
	(client as unknown as Record<string, unknown>).tracked = () => [
		{ gid: 7, kind: "monster", level: 39, hp: 100, pos: { x: state.at.x + 5, y: 1510, dungeon: false }, raw: {} }
	];
	(runtime as unknown as Record<string, unknown>).attackers = () => new Set();
	const far = { ...PLAN, center: { x: 7000, y: 1500, dungeon: false } };
	for ( const x of [ 6340, 6540, 6740 ] ) {
		state.at = { x, y: 1510 };
		(runtime as unknown as { startDefence( plan: HuntPlan ): void; }).startDefence( far );
	}
	assert.ok( notes.some( n => /Monsters of your level struck 3 times on the way .*hunting here/.test( n.words ) ) );
	runtime.stop();
});
