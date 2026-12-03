/*
===========================================================================

walk-chase.test.ts - what stops a walk to the hunting area (runtime-walk.ts
walkThreat): a monster that follows the walk, HP falling fast, and the
monsters far under the character that are walked away from. No game server
needed.

===========================================================================
*/
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { places } from "../src/names";
import { scriptedCharacter } from "./reflex-fixture";

test("On a walk, a weaker monster that keeps striking, or HP falling fast, is fought", () => {
	// sro-94, 2026-11-30: a level-84 archer walked back to its field for 95 s under the hits of monsters under its
	// level, drank potions at 44% and 47% HP and died: only HP under 40% or a stronger monster stopped a walk.
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime } = scriptedCharacter();
		(client.gameplay as Record<string, unknown>).progression = { level: 84 };
		let hp = 2600, striking = [ 7 ];
		const c = client as unknown as Record<string, unknown>;
		c.localVitals = () => ({ hp, maxHp: 5587 });
		c.tracked = () => [
			{ gid: 7, kind: "monster", level: 80, hp: 100, pos: { x: 6545, y: 1512, dungeon: false }, raw: {} }
		];
		(runtime as unknown as Record<string, unknown>).attackers = () => new Set( striking );
		const inner = runtime as unknown as { hitAt: number; walkThreat(): boolean; };
		const struck = () => {
			inner.hitAt = Date.now();
			return inner.walkThreat();
		};
		assert.equal( struck(), false, "a weaker monster's first hits are walked through" );
		mock.timers.tick( 3000 );
		assert.equal( struck(), false );
		mock.timers.tick( 3500 );
		assert.equal( struck(), true, "still striking 6 s on: it follows the walk" );
		// It stopped striking a while: struck again, it starts over.
		striking = [];
		inner.walkThreat();
		mock.timers.tick( 5000 );
		striking = [ 7 ];
		hp = 4000;
		assert.equal( struck(), false );
		mock.timers.tick( 1000 );
		hp = 3000;
		assert.equal( struck(), true, "a quarter of the HP gone in a second: no walking on" );
	} finally {
		mock.timers.reset();
	}
});

test("On a walk, a monster far under the character that follows it is walked away from while HP holds", () => {
	// sro-62, 2026-12-01: a level-39 glaive stopped 24 times in 14 minutes for monsters nine levels under it.
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime } = scriptedCharacter();
		(client.gameplay as Record<string, unknown>).progression = { level: 39 };
		let hp = 640;
		const c = client as unknown as Record<string, unknown>;
		c.localVitals = () => ({ hp, maxHp: 1000 });
		c.tracked = () => [
			{ gid: 7, kind: "monster", level: 30, hp: 100, pos: { x: 6545, y: 1512, dungeon: false }, raw: {} }
		];
		(runtime as unknown as Record<string, unknown>).attackers = () => new Set( [ 7 ] );
		const inner = runtime as unknown as { hitAt: number; walkThreat(): boolean; };
		const struck = () => {
			inner.hitAt = Date.now();
			return inner.walkThreat();
		};
		assert.equal( struck(), false );
		for ( let t = 0; t < 4; t++ ) {
			mock.timers.tick( 3000 );
			hp -= 5;
			assert.equal( struck(), false, "nine levels under, 12 s on: walking on" );
		}
		// Slowly under 60%: no fast fall, no WALK_FIGHT_HP, only the chase.
		hp = 595;
		mock.timers.tick( 3000 );
		assert.equal( struck(), true, "under 60% HP it is fought" );
	} finally {
		mock.timers.reset();
	}
});

test("A getaway struck during its run reads the scroll, though no cast is open at its end", async () => {
	// sro-62, 2026-12-01: between a giant's swings the run read "clear of them" without the scroll, and the pinned
	// hunt began again beside the giant, which killed the archer a minute later.
	const { client, runtime, state, commands } = scriptedCharacter();
	client.gameplay.inventory = [ { slot: 15, codename: "ITEM_ETC_SCROLL_RETURN_02", quantity: 1 } ];
	// A walker that stands where it is: the run gets nowhere in its six seconds.
	Object.assign( client, { localEntity: () => ({ runSpeed: 50 }) } );
	const command = client.command.bind( client );
	client.command = c => {
		if ( c.kind === "item-use" ) setTimeout( () => (state.revision++, state.at = { x: 6433, y: 1097 }), 50 );
		return command( c );
	};
	const before = places.length;
	places.push( {
		codename: "NPC_CH_POTION",
		name: "Herbalist Bori",
		search: "herbalist bori",
		regionId: 24744,
		x: 960,
		z: 960
	} );
	try {
		// Struck at the start and during the run; between swings at its end.
		let calls = 0;
		(runtime as unknown as Record<string, unknown>).attackers = () => new Set( calls++ < 3 ? [ 7 ] : [] );
		const said = await (runtime as unknown as { getAway(): Promise<string>; }).getAway();
		assert.equal( said, "read a return scroll to town" );
		assert.ok( commands.some( c => c.kind === "item-use" && c.slot === 15 ) );
	} finally {
		places.length = before;
	}
});

test("A walk struck between swings by a monster far under it walks on; one over its level stops it", () => {
	// sro-62, 2026-12-01: a level-25 archer's walk stopped 21 times for tigers eleven levels under it, with no cast
	// open at the moment of asking, HP never under 72%.
	const { client, runtime, state } = scriptedCharacter();
	(client.gameplay as Record<string, unknown>).progression = { level: 25 };
	const c = client as unknown as Record<string, unknown>;
	c.localVitals = () => ({ hp: 650, maxHp: 717 });
	let level = 14;
	c.tracked = () => [
		{ gid: 7, kind: "monster", level, hp: 100, pos: { x: state.at.x + 3, y: state.at.y, dungeon: false }, raw: {} }
	];
	(runtime as unknown as Record<string, unknown>).attackers = () => new Set();
	const inner = runtime as unknown as { hitAt: number; walkThreat(): boolean; };
	inner.hitAt = Date.now();
	assert.equal( inner.walkThreat(), false, "eleven levels under: walking on" );
	level = 30;
	inner.hitAt = Date.now();
	assert.equal( inner.walkThreat(), true, "over its level: fought" );
});
