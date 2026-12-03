/*
===========================================================================

reflex.test.ts - the runtime's reflexes after a death and on long trips

A character that dies while hunting revives in town and goes back on its
own; a second one soon after moves to an easier area (a pinned hunt stops for the model); a long walk
to an NPC reads a return scroll first. Driven with a scripted client and
mocked timers. No game server needed.

===========================================================================
*/
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { buy, nearestPlace, potionCount, potionSlot, recallToTown } from "../src/actions";
import { lastRecall } from "../src/reverse";
import { places } from "../src/names";
import type { HeadlessClient } from "../src/client";
import { fromWorld } from "../src/geo";
import { type HuntPlan } from "../src/runtime";
import { TICK_MS, PLAN, scriptedCharacter } from "./reflex-fixture";
import { leaveDeadGround } from "../src/runtime-field";
import { newWay } from "../src/runtime-walk";

test("A death while hunting revives in town and goes back to the hunt", () => {
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { runtime, state, commands, notes, reviveInTown } = scriptedCharacter();
		runtime.startHunt( PLAN, false );
		runtime.start();
		state.dead = true;
		mock.timers.tick( TICK_MS );
		assert.equal( runtime.hunting(), false );
		assert.ok( notes.some( n => n.kind === "task" && /Died hunting around \(6543, 1513\)/.test( n.words ) ) );
		assert.equal( commands.filter( c => c.kind === "rebirth" ).length, 0, "a moment first" );
		mock.timers.tick( 3000 );
		assert.deepEqual( commands.filter( c => c.kind === "rebirth" ), [ { kind: "rebirth", choice: 1 } ] );
		// A corpse not yet settled refuses: ask again, but not every tick.
		mock.timers.tick( 3000 );
		assert.equal( commands.filter( c => c.kind === "rebirth" ).length, 1 );
		mock.timers.tick( 7500 );
		assert.equal( commands.filter( c => c.kind === "rebirth" ).length, 2 );
		// In town, but the travel there has not settled yet: wait.
		reviveInTown();
		state.settled = false;
		mock.timers.tick( TICK_MS );
		assert.equal( runtime.hunting(), false );
		state.settled = true;
		mock.timers.tick( TICK_MS );
		assert.equal( runtime.hunting(), true, "back to the hunt" );
		runtime.stop();
	} finally {
		mock.timers.reset();
	}
});

test("A second death within half an hour revives in town and stays there for the model", () => {
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { runtime, state, commands, notes, reviveInTown } = scriptedCharacter();
		// Pinned: ten minutes with no kill would move an unpinned hunt (watchdog).
		runtime.startHunt( { ...PLAN, stay: true }, false );
		runtime.start();
		const dieAndRevive = () => {
			state.dead = true;
			mock.timers.tick( TICK_MS );
			mock.timers.tick( 3000 );
			reviveInTown();
			mock.timers.tick( TICK_MS );
		};
		dieAndRevive();
		assert.equal( runtime.hunting(), true, "the first death goes back" );
		mock.timers.tick( 10 * 60000 );
		dieAndRevive();
		assert.equal( commands.filter( c => c.kind === "rebirth" ).length, 2, "revived both times" );
		assert.ok( notes.some( n => n.kind === "hunt-stopped" && /Died 2 times in 30 minutes/.test( n.words ) ) );
		assert.equal( runtime.hunting(), false, "the second stays in town" );
		runtime.stop();
	} finally {
		mock.timers.reset();
	}
});

test("sro_hunt_stop during the way back still revives, but does not go back", () => {
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { runtime, state, commands, notes, reviveInTown } = scriptedCharacter();
		runtime.startHunt( PLAN, false );
		runtime.start();
		state.dead = true;
		mock.timers.tick( TICK_MS );
		runtime.stopHunt( "the model asked" );
		mock.timers.tick( 3000 );
		assert.equal( commands.filter( c => c.kind === "rebirth" ).length, 1 );
		reviveInTown();
		mock.timers.tick( TICK_MS );
		assert.equal( runtime.hunting(), false );
		runtime.stop();
	} finally {
		mock.timers.reset();
	}
});

test("A return scroll is read only when the bag holds one, never the Thief Den scroll", async () => {
	const { client, state, commands } = scriptedCharacter();
	client.gameplay.inventory = [ { slot: 14, codename: "ITEM_ETC_SCROLL_RETURN_THIEFDEN_01", quantity: 3 } ];
	assert.equal( await recallToTown( client as unknown as HeadlessClient ), false );
	assert.equal( commands.length, 0 );
	client.gameplay.inventory.push( { slot: 15, codename: "ITEM_ETC_SCROLL_RETURN_02", quantity: 1 } );
	const command = client.command.bind( client );
	client.command = c => {
		// The cast ends with a travel to town.
		if ( c.kind === "item-use" ) setTimeout( () => (state.revision++, state.at = { x: 6433, y: 1097 }), 50 );
		return command( c );
	};
	assert.equal( await recallToTown( client as unknown as HeadlessClient ), true );
	assert.deepEqual( commands, [ { kind: "item-use", slot: 15 } ] );
	assert.deepEqual( state.at, { x: 6433, y: 1097 } );
	// Refused (a cast still open): tried again once, then the walk, at once.
	commands.length = 0;
	client.command = c => {
		if ( c.kind === "item-use" ) {
			client.events.push( {
				seq: client.events.length + 1,
				kind: "refused",
				text: "Game refused an action: Inventory rejected: 2"
			} );
		}
		return command( c );
	};
	const started = Date.now();
	assert.equal( await recallToTown( client as unknown as HeadlessClient ), false );
	assert.ok( Date.now() - started < 2000, "a refusal does not hold the walk" );
	assert.equal( commands.filter( c => c.kind === "item-use" ).length, 2 );
	// Dead: nothing is read.
	commands.length = 0;
	state.dead = true;
	assert.equal( await recallToTown( client as unknown as HeadlessClient ), false );
	assert.equal( commands.length, 0 );
});

test("A return whose arrival was not seen still leaves the recall point", async () => {
	// Play, 2026-11-29: the player's window reloaded on the teleport; the walk back ignored the reverse return.
	const { client, state } = scriptedCharacter();
	client.gameplay.inventory = [ { slot: 15, codename: "ITEM_ETC_SCROLL_RETURN_02", quantity: 1 } ];
	const farm = { ...state.at };
	client.sleepUntil = async () => false;
	assert.equal( await recallToTown( client as unknown as HeadlessClient ), false );
	assert.deepEqual( lastRecall( client as unknown as HeadlessClient ), { ...farm, dungeon: false } );
});

test("A restock waits for gold, and buys what the purse allows", async () => {
	const { client, runtime } = scriptedCharacter();
	const gameplay = client.gameplay as Record<string, unknown>;
	assert.equal( runtime.restockAffordable( "hp-potion" ), null, "an unknown purse still tries" );
	gameplay.progression = { gold: 0 };
	assert.match( runtime.restockAffordable( "hp-potion" ) ?? "", /no gold/ );
	gameplay.progression = { gold: 118 };
	assert.equal( runtime.restockAffordable( "hp-potion" ), null );
	// At the shop: 20 asked, 60 gold each, 118 gold: one line of 1.
	const bought: number[] = [];
	gameplay.shop = { npc: 7, offers: [ { tab: 0, slot: 0, price: 60, name: "HP herb", refObjId: 1 } ] };
	client.command = ( c: { kind: string; quantity?: number; } ) => {
		if ( c.kind === "shop-buy" ) {
			bought.push( c.quantity ?? 0 );
			gameplay.progression = { gold: 118 - 60 * (c.quantity ?? 0) };
		}
		return 1;
	};
	const result = await buy( client as unknown as HeadlessClient, { name: "hp herb" }, 20 );
	assert.deepEqual( bought, [ 1 ] );
	assert.equal( result.bought, 1 );
	gameplay.progression = { gold: 40 };
	await assert.rejects(
		buy( client as unknown as HeadlessClient, { name: "hp herb" }, 20 ),
		/Not enough gold: HP herb costs 60 gold and you have 40/
	);
});

test("A codename finds that NPC exactly, though other codenames start with it", () => {
	const { client } = scriptedCharacter();
	const at = ( x: number, y: number ) => {
		const w = fromWorld( x, y, 0 );
		return { regionId: w.regionId, x: w.x, z: w.z };
	};
	const added = [
		{ codename: "NPC_CH_GENARAL_SW", name: "Quách Uy", search: "quách uy npc_ch_genaral_sw", ...at( 6545, 1515 ) },
		{ codename: "NPC_CH_GENARAL", name: "Tôn Huyền", search: "tôn huyền npc_ch_genaral", ...at( 6600, 1515 ) }
	];
	places.push( ...added );
	try {
		const c = client as unknown as HeadlessClient;
		assert.equal(
			nearestPlace( c, "npc_ch_genaral" )?.name,
			"Tôn Huyền",
			"the exact codename, not the nearer one"
		);
		assert.equal( nearestPlace( c, "quách" )?.name, "Quách Uy", "a name still matches in part" );
	} finally {
		places.splice( places.length - added.length, added.length );
	}
});

test("A bow hunt loads arrows from the bag, and with none left goes to buy more", () => {
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime, commands, notes } = scriptedCharacter();
		const BOW = 6;
		const gameplay = client.gameplay as Record<string, unknown>;
		gameplay.inventory = [
			{ slot: 6, typeFlags: BOW << 11, durability: 30, quantity: 1, codename: "ITEM_CH_BOW_01_A" },
			{ slot: 20, codename: "ITEM_ETC_AMMO_ARROW_01", quantity: 250, typeFlags: 0, durability: 0 }
		];
		runtime.startHunt( PLAN, false );
		runtime.start();
		mock.timers.tick( TICK_MS );
		assert.deepEqual( commands.filter( c => c.kind === "inventory-move" ), [
			{ kind: "inventory-move", source: 20, destination: 7, quantity: 0, activation: true }
		] );
		assert.ok( notes.some( n => /Loaded .* x250/.test( n.words ) ) );
		// Loaded: the hunt goes on.
		gameplay.inventory = [
			{ slot: 6, typeFlags: BOW << 11, durability: 30, quantity: 1, codename: "ITEM_CH_BOW_01_A" },
			{ slot: 7, codename: "ITEM_ETC_AMMO_ARROW_01", quantity: 250, typeFlags: 0, durability: 0 }
		];
		mock.timers.tick( TICK_MS );
		assert.equal( runtime.hunting(), true );
		// Shot out, nothing in the bag, no gold: the hunt stops and says why.
		gameplay.inventory = [ {
			slot: 6,
			typeFlags: BOW << 11,
			durability: 30,
			quantity: 1,
			codename: "ITEM_CH_BOW_01_A"
		} ];
		gameplay.progression = { gold: 0 };
		mock.timers.tick( TICK_MS );
		assert.equal( runtime.hunting(), false );
		assert.ok( notes.some( n => n.kind === "hunt-stopped" && /out of arrows: no gold/.test( n.words ) ) );
		runtime.stop();
	} finally {
		mock.timers.reset();
	}
});

test("A party member's position comes from the party roster, in sight or not", () => {
	const { client, runtime } = scriptedCharacter();
	const wire = fromWorld( 7171, 871, 0 );
	(client.gameplay as Record<string, unknown>).social = {
		members: [ { id: 1, name: "AI_Spear06", level: 7, region: wire.regionId, x: wire.x, y: 0, z: wire.z } ]
	};
	const at = runtime.partyMemberAt( "ai_spear06" );
	assert.ok( at && Math.abs( at.x - 7171 ) < 1 && Math.abs( at.y - 871 ) < 1 );
	assert.equal( runtime.partyMemberAt( "Nobody" ), undefined );
});

test("A follower whose leader is out of sight asks the way there by ferries and gates", async () => {
	// Playtest, 2026-11-30: a follower walked 2,600 units through monsters after a leader gone to Jangan by gate.
	const { client, runtime } = scriptedCharacter();
	const wire = fromWorld( 6433, 1097, 0 );
	(client.gameplay as Record<string, unknown>).social = {
		members: [ { id: 1, name: "AI_SwdStr", level: 40, region: wire.regionId, x: wire.x, y: 0, z: wire.z } ]
	};
	const asked: { x: number; y: number; }[] = [];
	(client as unknown as Record<string, unknown>).journeys = {
		plan: async ( _: unknown, goal: { x: number; y: number; } ) => {
			asked.push( goal );
			return undefined;
		}
	};
	runtime.followTick( { name: "AI_SwdStr", distance: 5 } );
	assert.match( runtime.task?.name ?? "", /walk toward AI_SwdStr/ );
	await new Promise( resolve => setImmediate( resolve ) );
	assert.ok( asked.length && Math.abs( asked[0]!.x - 6433 ) < 1, "the journey planner was asked" );
	runtime.cancelTask( "test over" );
});

test("A hunt goes for potions while a minute and a half of them is left, between fights", () => {
	const setUp = () => {
		const { client, runtime, notes } = scriptedCharacter();
		const fake = client as unknown as Record<string, unknown>;
		const vitals = { hp: 400, maxHp: 500 };
		fake.localVitals = () => vitals;
		const gameplay = client.gameplay as Record<string, unknown>;
		gameplay.progression = { gold: 5000 };
		const potions = ( quantity: number ) => {
			gameplay.inventory = [ { slot: 13, codename: "ITEM_ETC_HP_POTION_01", quantity } ];
		};
		const inner = runtime as unknown as {
			supplyTick( h: object, now: number ): boolean;
			hpDrinks: number[];
		};
		return { runtime, notes, vitals, potions, inner };
	};
	const now = Date.now();
	const hunt = ( target: number, potionsAtStart = 20 ) => ({ target, startedAt: now - 60000, potionsAtStart });
	const { runtime, vitals, potions, inner } = setUp();
	potions( 3 );
	assert.equal( inner.supplyTick( hunt( 0 ), now ), false, "three left at a slow burn: hunting on" );
	potions( 2 );
	assert.equal( inner.supplyTick( hunt( 7 ), now ), false, "in a fight with HP to spare: finish it first" );
	assert.equal( inner.supplyTick( hunt( 0, 2 ), now ), false, "no more than the hunt began with: no second trip" );
	vitals.hp = 200;
	assert.equal( inner.supplyTick( hunt( 7 ), now ), true, "HP low: at once" );
	assert.equal( runtime.task?.name, "low on potions: restock" );
	// Six potions a minute: it leaves with a minute and a half left (nine),
	// and buys ten minutes' worth.
	const fast = setUp();
	fast.inner.hpDrinks = Array.from( { length: 12 }, ( _, i ) => now - i * 5000 );
	fast.potions( 10 );
	assert.equal( fast.inner.supplyTick( hunt( 0 ), now ), false );
	fast.potions( 9 );
	assert.equal( fast.inner.supplyTick( hunt( 0 ), now ), true );
	assert.ok( fast.notes.some( n => /9 HP potions left .*going for 60 more/.test( n.words ) ) );
});

test("A death on an errand ends it and revives in town; a dead character fires only revive rules", () => {
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { runtime, state, commands, notes } = scriptedCharacter();
		runtime.rules = [ {
			name: "buy",
			when: { hp_potions_below: 3 },
			do: { action: "restock", npc: "Herbalist", item: "hp-potion", quantity: 20 }
		} ];
		runtime.startHunt( PLAN, false );
		runtime.start();
		runtime.runTask( "low on potions: restock", () => new Promise<string>( () => {} ) );
		state.dead = true;
		mock.timers.tick( TICK_MS );
		assert.ok( notes.some( n => /cancelled \(character died\)/.test( n.words ) ) );
		assert.ok( notes.some( n => /Died hunting around/.test( n.words ) ) );
		mock.timers.tick( 3000 );
		assert.equal( commands.filter( c => c.kind === "rebirth" ).length, 1, "revived in town" );
		runtime.stop();
		// No errand, no hunt: the restock rule still does not fire on a corpse.
		const idle = scriptedCharacter();
		idle.runtime.rules = runtime.rules;
		idle.runtime.start();
		idle.state.dead = true;
		mock.timers.tick( TICK_MS );
		assert.ok( !idle.notes.some( n => /Rule "buy" fired/.test( n.words ) ), "no restock rule on a corpse" );
		idle.state.dead = false;
		mock.timers.tick( 60000 );
		assert.ok( idle.notes.some( n => /Rule "buy" fired/.test( n.words ) ), "alive, it fires" );
		idle.runtime.stop();
	} finally {
		mock.timers.reset();
	}
});

test("With no potions and no gold for one, the hunt goes on and rests between fights", () => {
	const { client, runtime, notes, commands } = scriptedCharacter();
	const vitals = { hp: 250, maxHp: 500 };
	(client as unknown as Record<string, unknown>).localVitals = () => vitals;
	(client.gameplay as Record<string, unknown>).progression = { gold: 0 };
	const inner = runtime as unknown as { supplyTick( h: object, now: number ): boolean; };
	const now = Date.now();
	const h = { target: 0, startedAt: now - 60000, potionsAtStart: 0, resting: false, restHp: 0 };
	assert.equal( inner.supplyTick( h, now ), true, "half HP, no fight: rest" );
	assert.equal( runtime.task, null, "no walk to a shop that sells nothing to this purse" );
	assert.ok( notes.some( n => n.kind === "no-potion" && /no gold to buy with/.test( n.words ) ) );
	vitals.hp = 300;
	assert.equal( inner.supplyTick( h, now ), true, "still resting while HP comes back" );
	vitals.hp = 280;
	assert.equal( inner.supplyTick( h, now ), false, "a hit ends the rest: fight back" );
	vitals.hp = 200;
	h.target = 9;
	assert.equal( inner.supplyTick( h, now ), false, "in a fight it fights" );
	h.target = 0;
	assert.equal( inner.supplyTick( h, now ), true );
	vitals.hp = 460;
	assert.equal( inner.supplyTick( h, now ), false, "HP back: hunting again" );
	assert.equal( commands.length, 0 );
});

test("A hunt takes a clear target before one standing beside a champion it does not fight", () => {
	const { runtime } = scriptedCharacter();
	const monster = ( gid: number, x: number, rank?: string ) => ({
		gid,
		kind: "monster",
		pos: { x, y: 1510, dungeon: false },
		level: 1,
		hp: 100,
		maxHp: 100,
		search: `scarecrow ${gid}`,
		...(rank ? { rank } : {}),
		raw: {}
	});
	const plan = { center: { x: 6540, y: 1510 }, radius: 100, ranks: [], targets: [], avoid: [], maxLevelAbove: 5 };
	const h = { plan, skipped: new Set<number>() };
	const inner = runtime as unknown as {
		pickTarget( all: object[], here: object, h: object, level: number ): { gid: number; } | undefined;
	};
	const here = { x: 6540, y: 1510, dungeon: false };
	const beside = monster( 1, 6545 ), champion = monster( 2, 6547, "champion" ), clear = monster( 3, 6570 );
	assert.equal( inner.pickTarget( [ beside, champion, clear ], here, h, 1 )?.gid, 3 );
	assert.equal( inner.pickTarget( [ beside, champion ], here, h, 1 )?.gid, 1, "with no other, still a target" );
});

test("Something in the line of attack: the hunt steps up to the target, then takes another", async () => {
	const { client, runtime, commands, notes } = scriptedCharacter();
	runtime.startHunt( PLAN, false );
	const target = { gid: 5, kind: "monster", name: "Scarecrow", pos: { x: 6550, y: 1520, dungeon: false }, raw: {} };
	(client as unknown as Record<string, unknown>).tracked = () => [ target ];
	const inner = runtime as unknown as {
		hunt: { target: number; skipped: Set<number>; };
		lineBlocked(): void;
	};
	inner.hunt.target = 5;
	inner.lineBlocked();
	assert.equal( commands.filter( c => c.kind === "move" ).length, 0, "once may be a passing body" );
	inner.lineBlocked();
	// The step asks the route service first (none here: a straight step).
	await new Promise( resolve => setImmediate( resolve ) );
	assert.equal( commands.filter( c => c.kind === "move" ).length, 1, "twice: step up to it" );
	inner.lineBlocked();
	inner.lineBlocked();
	assert.equal( inner.hunt.target, 0 );
	assert.ok( inner.hunt.skipped.has( 5 ), "four times: another target" );
	assert.ok( notes.some( n => /Something blocks the line to Scarecrow/.test( n.words ) ) );
});

test("A pickup the server refuses for good is not tried again", () => {
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime } = scriptedCharacter();
		runtime.startHunt( PLAN, false );
		runtime.start();
		const inner = runtime as unknown as { hunt: { picking: number; pickupTries: Map<number, number>; }; };
		inner.hunt.picking = 9;
		inner.hunt.pickupTries.set( 9, 1 );
		client.events.push( {
			seq: client.events.length + 1,
			kind: "refused",
			text: "Game refused an action: Inventory rejected: 18 (the drop still belongs to another player)"
		} );
		mock.timers.tick( TICK_MS );
		assert.equal( inner.hunt.pickupTries.get( 9 ), 2, "given up" );
		assert.notEqual( inner.hunt.picking, 9 );
		runtime.stop();
	} finally {
		mock.timers.reset();
	}
});

test("After a trip that brought barely more than the mark, the hunt goes on to the last potion", () => {
	const { client, runtime, notes } = scriptedCharacter();
	(client as unknown as Record<string, unknown>).localVitals = () => ({ hp: 400, maxHp: 500 });
	const gameplay = client.gameplay as Record<string, unknown>;
	gameplay.progression = { gold: 5000 };
	const inner = runtime as unknown as { supplyTick( h: object, now: number ): boolean; hpDrinks: number[]; };
	const now = Date.now();
	// Five a minute: the mark is ceil(7.5) = 8, and the trip brought 8.
	inner.hpDrinks = Array.from( { length: 10 }, ( _, i ) => now - i * 6000 );
	const h = { target: 0, startedAt: now - 60000, potionsAtStart: 8, resting: false, restHp: 0 };
	gameplay.inventory = [ { slot: 13, codename: "ITEM_ETC_HP_POTION_01", quantity: 7 } ];
	assert.equal( inner.supplyTick( h, now ), false, "no turning round at once" );
	assert.ok( notes.some( n => /8 HP potions last under 2 minutes here/.test( n.words ) ) );
	gameplay.inventory = [];
	assert.equal( inner.supplyTick( h, now ), true, "the last one gone: now the trip" );
});

test("Hit on the way to a hunt, the character fights back, then walks on", () => {
	const { client, runtime, notes } = scriptedCharacter();
	const attacker = {
		gid: 7,
		kind: "monster",
		name: "Wolf",
		hp: 80,
		pos: { x: 6545, y: 1512, dungeon: false },
		raw: {}
	};
	(client as unknown as Record<string, unknown>).tracked = () => [ attacker ];
	const inner = runtime as unknown as {
		hitAt: number;
		underAttack(): boolean;
		startDefence( plan: HuntPlan ): void;
		hunt: { plan: HuntPlan; idleSince: number; returnTo: HuntPlan | null; } | null;
		patrolTick( h: object, here: object, height: number, now: number ): void;
	};
	assert.equal( inner.underAttack(), false, "a monster near but no hit: walk on" );
	inner.hitAt = Date.now();
	assert.equal( inner.underAttack(), true );
	const far = { ...PLAN, center: { x: 7000, y: 1500, dungeon: false } };
	inner.startDefence( far );
	assert.ok( notes.some( n => /Attacked on the way: fighting back/.test( n.words ) ) );
	assert.equal( runtime.hunting(), true );
	assert.equal( inner.hunt?.plan.radius, 15, "a short fight where it stands" );
	assert.ok( inner.hunt?.plan.ranks.includes( "champion" ), "whatever hits back is fought" );
	assert.equal( inner.hunt?.returnTo, far );
	assert.equal( runtime.lastPlan, far, "the fight is not the saved plan" );
	assert.ok( !notes.some( n => /Hunt started: radius 15/.test( n.words ) ) );
	// Nothing left to fight: on to the hunt's own area (a walk, it is far),
	// without patrolling the fight's ring.
	(client as unknown as Record<string, unknown>).tracked = () => [];
	inner.hunt!.idleSince = Date.now() - 10000;
	inner.patrolTick( inner.hunt!, { x: 6540, y: 1510, dungeon: false }, 0, Date.now() );
	assert.ok( !notes.some( n => /patrolling/.test( n.words ) ) );
	assert.match( runtime.task?.name ?? "", /walk to the hunting area/ );
});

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

test("A death in the area keeps the area as a danger for the others; the first still goes back", () => {
	// Playtest, 2026-11-30: packs of Earth Ghosts were in many deaths.
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { runtime, state, notes } = scriptedCharacter();
		const inner = runtime as unknown as { dangers: { x: number; y: number; }[]; };
		runtime.startHunt( PLAN, false );
		runtime.start();
		state.dead = true;
		mock.timers.tick( TICK_MS );
		assert.ok( notes.some( n => /Died hunting around \(6543, 1513\)/.test( n.words ) ) );
		assert.deepEqual( inner.dangers.map( d => [ Math.round( d.x ), Math.round( d.y ) ] ), [ [ 6543, 1513 ] ] );
		runtime.stop();
	} finally {
		mock.timers.reset();
	}
});

test("A death on the way to an area keeps the spot and hunts another area", () => {
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { runtime, state, notes } = scriptedCharacter();
		const inner = runtime as unknown as { startDefence( plan: HuntPlan ): void; dangers: unknown[]; };
		inner.startDefence( { ...PLAN, center: { x: 7000, y: 1500, dungeon: false } } );
		runtime.start();
		state.dead = true;
		mock.timers.tick( TICK_MS );
		assert.ok( notes.some( n => /Died on the way to \(7000, 1500\) at \(6540, 1510\)/.test( n.words ) ) );
		assert.equal( inner.dangers.length, 1 );
		runtime.stop();
	} finally {
		mock.timers.reset();
	}
});

test("An errand during a fight on the way comes back to the plan, not to the fight", () => {
	const { runtime } = scriptedCharacter();
	const inner = runtime as unknown as { startDefence( plan: HuntPlan ): void; };
	const far = { ...PLAN, center: { x: 7000, y: 1500, dungeon: false } };
	inner.startDefence( far );
	runtime.runTask( "an errand", () => new Promise( () => {} ) );
	assert.equal( runtime.task?.plan, far );
	runtime.cancelTask( "test over" );
});

test("A thin area widens the search step by step, and steps back when busy", () => {
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { runtime, notes } = scriptedCharacter();
		runtime.startHunt( { ...PLAN, radius: 30 }, false );
		const inner = runtime as unknown as {
			hunt: { reach: number; idleSince: number; target: number; windowAt: number; lastTickAt: number; };
			widenTick( h: object, now: number, level: number ): boolean;
		};
		const h = inner.hunt;
		const run = ( ms: number ) => {
			for ( let t = 0; t < ms / TICK_MS; t++ ) {
				mock.timers.tick( TICK_MS );
				inner.widenTick( h, Date.now(), 10 );
			}
		};
		// Nothing to fight for WIDEN_IDLE_MS: one step, and none sooner.
		h.idleSince = Date.now();
		run( 29000 );
		assert.equal( h.reach, 30 );
		run( 1500 );
		assert.equal( h.reach, 45 );
		assert.ok( notes.some( n => /Few monsters here: widening the search to radius 45/.test( n.words ) ) );
		run( 60000 );
		assert.equal( h.reach, 100, "two more steps, capped" );
		// The window ends still thin at the widest, no farm spot remembered:
		// said once, and another area is looked for.
		run( 30000 );
		assert.equal( notes.filter( n => /stays thin even at radius 100/.test( n.words ) ).length, 1 );
		assert.ok( notes.some( n => /looking for another area a walk reaches/.test( n.words ) ) );
		// A busy window (a target all along) steps back towards the plan's.
		h.idleSince = 0;
		h.target = 9;
		run( 120000 );
		assert.ok( Math.abs( h.reach - 100 / 1.5 ) < 0.01 );
		assert.ok( notes.some( n => /plentiful again: search radius back to 67/.test( n.words ) ) );
		runtime.stopHunt( "test over" );
	} finally {
		mock.timers.reset();
	}
});

test("A fight on the way never widens", () => {
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { runtime } = scriptedCharacter();
		const inner = runtime as unknown as {
			startDefence( plan: HuntPlan ): void;
			hunt: { reach: number; idleSince: number; };
			widenTick( h: object, now: number, level: number ): boolean;
		};
		inner.startDefence( { ...PLAN, center: { x: 7000, y: 1500, dungeon: false } } );
		inner.hunt.idleSince = Date.now();
		mock.timers.tick( 60000 );
		inner.widenTick( inner.hunt, Date.now(), 10 );
		assert.equal( inner.hunt.reach, 15 );
	} finally {
		mock.timers.reset();
	}
});

test("A blocked line told only by the notice still moves the hunt on", async () => {
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime, commands } = scriptedCharacter();
		runtime.startHunt( PLAN, false );
		runtime.start();
		const target = {
			gid: 5,
			kind: "monster",
			name: "Scarecrow",
			hp: 90,
			pos: { x: 6550, y: 1520, dungeon: false },
			raw: {}
		};
		(client as unknown as Record<string, unknown>).tracked = () => [ target ];
		const inner = runtime as unknown as { hunt: { target: number; targetSince: number; skipped: Set<number>; }; };
		inner.hunt.target = 5;
		inner.hunt.targetSince = Date.now();
		const blocked = () => {
			client.events.push( {
				seq: client.events.length + 1,
				kind: "blocked",
				text: "Something blocks the line of attack"
			} );
			mock.timers.tick( TICK_MS );
		};
		blocked();
		blocked();
		await new Promise( resolve => setImmediate( resolve ) );
		assert.ok( commands.some( c => c.kind === "move" ), "stepped up to the target" );
		blocked();
		blocked();
		assert.ok( inner.hunt.skipped.has( 5 ), "then another target" );
		runtime.stop();
	} finally {
		mock.timers.reset();
	}
});

test("Mall potion bags: the largest whose drink is at most half the pool, then smaller, then larger", () => {
	const { client, runtime } = scriptedCharacter();
	const vitals = { hp: 1200, maxHp: 1200, mp: 600, maxMp: 600 };
	(client as unknown as Record<string, unknown>).localVitals = () => vitals;
	assert.deepEqual( runtime.potionBagsWanted(), [
		"ITEM_MALL_HP_SUPERSET_4_BAG",
		"ITEM_MALL_HP_SUPERSET_3_BAG",
		"ITEM_MALL_HP_SUPERSET_2_BAG",
		"ITEM_MALL_HP_SUPERSET_5_BAG",
		"ITEM_MALL_MP_SUPERSET_2_BAG",
		"ITEM_MALL_MP_SUPERSET_3_BAG",
		"ITEM_MALL_MP_SUPERSET_4_BAG",
		"ITEM_MALL_MP_SUPERSET_5_BAG"
	] );
	// A bag that still holds plenty is not bought again; the potion slot prefers it.
	client.gameplay.inventory = [
		{ slot: 13, codename: "ITEM_ETC_HP_POTION_01", quantity: 20 },
		{ slot: 14, codename: "ITEM_MALL_HP_SUPERSET_4_BAG", quantity: 900 }
	];
	assert.deepEqual( runtime.potionBagsWanted().filter( c => c.includes( "_HP_" ) ), [] );
	assert.equal( potionSlot( client as unknown as HeadlessClient, "hp" ), 14 );
	assert.equal( potionCount( client as unknown as HeadlessClient, "hp" ), 920 );
	// A pool grown past the held size asks for the bigger bag, once in a while.
	vitals.maxHp = 1700;
	assert.equal( runtime.potionBagsWanted()[0], "ITEM_MALL_HP_SUPERSET_5_BAG" );
	assert.deepEqual( runtime.potionBagsWanted().filter( c => c.includes( "_HP_" ) ), [] );
});

test("A pick-up pet out with its pickup on gets the drops; the character leaves them all, and junk too", () => {
	const { client, runtime, notes } = scriptedCharacter();
	runtime.startHunt( { ...PLAN, lootRadius: 25 }, false );
	// Type words: gold heap 0x2ec, HP herb 0x8ec, bolts 0x126c, an alchemy
	// material 0x25ec, gear 0x82c.
	const drop = ( gid: number, codename: string, x: number, typeFlags: number ) => ({
		gid,
		kind: "item",
		codename,
		pos: { x, y: 1510, dungeon: false },
		raw: { groundItem: { typeFlags } }
	});
	const gold = drop( 1, "ITEM_ETC_GOLD_01", 6542, 0x2ec ), herb = drop( 2, "ITEM_ETC_HP_POTION_01", 6546, 0x8ec );
	const inner = runtime as unknown as {
		hunt: object;
		nearestLoot( all: object[], here: object, h: object ): { gid: number; } | undefined;
	};
	const here = { x: 6540, y: 1510, dungeon: false };
	const gameplay = client.gameplay as Record<string, unknown>;
	// No pet: the nearest drop on the owner's list. Bolts with no crossbow
	// and an alchemy material lie nearer, and stay.
	const bolts = drop( 3, "ITEM_ETC_AMMO_BOLT_01", 6540, 0x126c ),
		turtleback = drop( 4, "ITEM_ETC_ARCHEMY_MATERIAL_CH_WATERGHOST2", 6541, 0x25ec );
	assert.equal( inner.nearestLoot( [ bolts, turtleback, gold, herb ], here, inner.hunt )?.gid, 1 );
	// Pickup on (0x80), whatever it takes: the character picks nothing,
	// even what the pet's mode leaves.
	gameplay.cosRecords = [ { band: 4, commandMode: 0x81 } ];
	assert.equal( inner.nearestLoot( [ gold, herb ], here, inner.hunt ), undefined );
	gameplay.cosRecords = [ { band: 4, commandMode: 0x87 } ];
	assert.equal( inner.nearestLoot( [ gold, herb ], here, inner.hunt ), undefined );
	// Gear off (gold and other): a rare piece is said once, not picked.
	gameplay.cosRecords = [ { band: 4, commandMode: 0x85 } ];
	const rare = drop( 5, "ITEM_CH_BOW_02_A_RARE", 6543, 0x82c );
	assert.equal( inner.nearestLoot( [ rare ], here, inner.hunt ), undefined );
	assert.equal( inner.nearestLoot( [ rare ], here, inner.hunt ), undefined );
	assert.equal( notes.filter( n => /A rare .* lies on the ground.*sro_pickup gid=5/.test( n.words ) ).length, 1 );
	// Pickup off: the character loots again.
	gameplay.cosRecords = [ { band: 4, commandMode: 0x07 } ];
	assert.equal( inner.nearestLoot( [ gold, herb ], here, inner.hunt )?.gid, 1 );
});

test("A full Berserk gauge fires into a crowd or at a ranked monster, and on a rule", () => {
	const { client, runtime, commands, notes } = scriptedCharacter();
	const monster = ( gid: number, x: number, rank?: string ) => ({
		gid,
		kind: "monster",
		name: `M${gid}`,
		hp: 50,
		pos: { x, y: 1510, dungeon: false },
		...(rank ? { rank } : {}),
		raw: {}
	});
	const inner = runtime as unknown as { berserkTick( target: object, all: object[] ): void; berserkAt: number; };
	const lone = monster( 1, 6550 );
	client.berserk = 4;
	inner.berserkTick( lone, [ lone, monster( 2, 6555 ), monster( 3, 6558 ) ] );
	assert.equal( commands.filter( c => c.kind === "berserk" ).length, 0, "not full yet" );
	client.berserk = 5;
	inner.berserkTick( lone, [ lone ] );
	assert.equal( commands.filter( c => c.kind === "berserk" ).length, 0, "one plain monster: keep it" );
	inner.berserkTick( lone, [ lone, monster( 2, 6555 ), monster( 3, 6558 ) ] );
	assert.equal( commands.filter( c => c.kind === "berserk" ).length, 1, "three around the target" );
	assert.ok( notes.some( n => /Berserk: 3 monsters around M1/.test( n.words ) ) );
	inner.berserkAt = 0;
	const giant = monster( 9, 6550, "giant" );
	inner.berserkTick( giant, [ giant ] );
	assert.equal( commands.filter( c => c.kind === "berserk" ).length, 2, "a giant" );
	// A rule fires it too, and says so when the gauge is short.
	inner.berserkAt = 0;
	client.berserk = 2;
	runtime.rules = [ { name: "zerk", when: { hp_below: 101 }, do: { action: "berserk" } } ];
	(runtime as unknown as { fire( rule: object ): void; }).fire( runtime.rules[0] );
	assert.ok( notes.some( n => /Rule "zerk": the Berserk gauge is 2\/5/.test( n.words ) ) );
});

test("A second death in a free hunt revives in town and moves to an easier area", () => {
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { runtime, state, commands, notes, reviveInTown } = scriptedCharacter();
		const moves: unknown[][] = [];
		(runtime as unknown as Record<string, unknown>).moveOn = async ( ...args: unknown[] ) =>
			void moves.push( args );
		runtime.startHunt( PLAN, false );
		runtime.start();
		const dieAndRevive = () => {
			state.dead = true;
			mock.timers.tick( TICK_MS );
			mock.timers.tick( 3000 );
			reviveInTown();
			mock.timers.tick( TICK_MS );
		};
		dieAndRevive();
		assert.equal( moves.length, 0, "the first death goes back" );
		mock.timers.tick( 60000 );
		dieAndRevive();
		assert.equal( commands.filter( c => c.kind === "rebirth" ).at( -1 )!.choice, 1, "in town" );
		assert.equal( moves.length, 1 );
		assert.equal( moves[0]![1], true, "it must leave the area that killed twice" );
		assert.ok( notes.some( n => /then hunting an easier area/.test( n.words ) ) );
		assert.ok( !notes.some( n => /staying there/.test( n.words ) ) );
		// Playtest, 2026-11-30: a third death that stayed in town left a level-51 hybrid idle.
		runtime.startHunt( PLAN, false );
		mock.timers.tick( 60000 );
		dieAndRevive();
		assert.equal( moves.length, 2, "a third death moves on too" );
		assert.ok( !notes.some( n => /staying there/.test( n.words ) ), "nor does it stay in town" );
		runtime.stop();
	} finally {
		mock.timers.reset();
	}
});

test("Targets that took no damage leave a field only when it no longer pays", () => {
	// Playtest, 2026-11-30: a hybrid left a field giving 720,000 EXP a minute after three blocked targets.
	const { runtime, notes } = scriptedCharacter();
	runtime.startHunt( PLAN, false );
	const inner = runtime as unknown as {
		hunt: Parameters<typeof leaveDeadGround>[1];
		areaRate: { x: number; y: number; samples: { minutes: number; exp: number; }[]; best: number; };
		leaveStuckArea(): Promise<void>;
	};
	let left = 0;
	inner.leaveStuckArea = async () => void left++;
	const sample = ( exp: number ) => Array.from( { length: 5 }, () => ({ minutes: 1, exp }) );
	inner.areaRate = { x: PLAN.center.x, y: PLAN.center.y, samples: sample( 720_000 ), best: 800_000 };
	const here = { x: PLAN.center.x + 10, y: PLAN.center.y, dungeon: false };
	for ( let i = 0; i < 3; i++ ) leaveDeadGround( runtime, inner.hunt, here, 1_000 + i );
	assert.equal( left, 0 );
	assert.ok( notes.some( n => /pays 720000 EXP a minute: those are skipped and the hunt stays/.test( n.words ) ) );
	inner.areaRate = { ...inner.areaRate, samples: sample( 100_000 ) };
	for ( let i = 0; i < 3; i++ ) leaveDeadGround( runtime, inner.hunt, here, 2_000 + i );
	assert.equal( left, 1, "fallen to an eighth of its best: left" );
	runtime.stop();
});

test("No damage scroll is read while its effect still shows on the character", () => {
	// Playtest, 2026-11-30: a scroll read with "+20% damage" still up was refused (Inventory rejected: 5).
	const { client, runtime, notes } = scriptedCharacter();
	const used: number[] = [];
	const inner = runtime as unknown as Record<string, unknown>;
	inner.bagItem = () => ({ slot: 20, codename: "ITEM_MALL_DAMAGE_INC_20P_SCROLL" });
	inner.useItem = ( slot: number ) => used.push( slot ) > 0;
	const gameplay = client.gameplay as Record<string, unknown>;
	gameplay.skillCatalog = [ { id: 3109, name: "SKILL_MALL_DAMAGE_INC_20P_SCROLL_01" } ];
	gameplay.buffSlots = [ { state: "active", effect: { skill: 3109 } } ];
	const giant = { rank: "giant", name: "Tiger Woman" } as Parameters<typeof runtime.damageScroll>[0];
	runtime.damageScroll( giant );
	assert.equal( used.length, 0, "the effect from before is still on" );
	gameplay.buffSlots = [];
	runtime.damageScroll( giant );
	assert.deepEqual( used, [ 20 ] );
	assert.ok( notes.some( n => /\+20% damage against giant Tiger Woman/.test( n.words ) ) );
});

test("A character no one set hunting starts on its own after three idle minutes; one told to stop does not", () => {
	// Telemetry, 2026-11-30: players' AIs stood idle 38 of 42 minutes, the model having ended its turn.
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	const wait = ( ms: number ) => {
		for ( let waited = 0; waited < ms; waited += TICK_MS ) mock.timers.tick( TICK_MS );
	};
	try {
		const { runtime, notes } = scriptedCharacter();
		const moves: unknown[][] = [];
		(runtime as unknown as Record<string, unknown>).moveOn = async ( ...args: unknown[] ) =>
			void moves.push( args );
		runtime.start();
		wait( 2 * 60000 );
		assert.equal( moves.length, 0, "two minutes: still waiting for the model" );
		wait( 90000 );
		assert.equal( moves.length, 1 );
		assert.equal( moves[0]![1], true, "to another area, not where it stands" );
		assert.ok( notes.some( n => /hunting the best area for the level on its own/.test( n.words ) ) );
		runtime.stop();
		const told = scriptedCharacter();
		const toldMoves: unknown[][] = [];
		(told.runtime as unknown as Record<string, unknown>).moveOn = async ( ...args: unknown[] ) =>
			void toldMoves.push( args );
		told.runtime.stopHunt( "asked to stop" );
		told.runtime.start();
		wait( 10 * 60000 );
		assert.equal( toldMoves.length, 0, "a stop asked for is kept" );
		told.runtime.stop();
		// Playtest, 2026-11-30: the idle restart walked a character off the meeting with its partner.
		const meeting = scriptedCharacter();
		const meetingMoves: unknown[][] = [];
		(meeting.runtime as unknown as Record<string, unknown>).moveOn = async ( ...args: unknown[] ) =>
			void meetingMoves.push( args );
		(meeting.client as unknown as { partners: Set<string>; }).partners = new Set( [ "ai_swdforce" ] );
		meeting.runtime.start();
		wait( 9 * 60000 );
		assert.equal( meetingMoves.length, 0, "an allowed partner not in the party yet: waiting" );
		wait( 2 * 60000 );
		assert.equal( meetingMoves.length, 1, "ten idle minutes: the partner may have left the game" );
		meeting.runtime.stop();
	} finally {
		mock.timers.reset();
	}
});

test("A free hunt whose walk back fails goes on to another area instead of waiting for the model", async () => {
	// Owner, 2026-11-30: idle is a fault; "Could not get back to the hunting area" left characters standing.
	const { runtime, notes } = scriptedCharacter();
	const inner = runtime as unknown as Record<string, unknown>;
	const moves: unknown[][] = [];
	inner.moveOn = async ( ...args: unknown[] ) => void moves.push( args );
	inner.walkToArea = async () => ({ reached: false, attacked: false, at: { x: 10, y: 20, dungeon: false } });
	assert.ok( runtime.runTask( "an errand", async () => "done", false, PLAN ) );
	for ( let i = 0; i < 200 && runtime.task; i++ ) await new Promise( resolve => setImmediate( resolve ) );
	assert.equal( runtime.task, null );
	assert.equal( moves.length, 1 );
	assert.ok(
		notes.some( n =>
			/Could not get back to the hunting area: stopped at \(10, 20\): another area next/.test( n.words )
		)
	);
	assert.ok( !notes.some( n => n.kind === "hunt-stopped" && /Could not get back/.test( n.words ) ) );
});
