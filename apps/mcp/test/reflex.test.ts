/*
===========================================================================

reflex.test.ts - the runtime's reflexes after a death and on long trips

A character that dies while hunting revives in town and goes back on its
own; a second death soon after stops in town for the model; a long walk
to an NPC reads a return scroll first. Driven with a scripted client and
mocked timers. No game server needed.

===========================================================================
*/
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { buy, nearestPlace, potionCount, potionSlot, recallToTown, sell } from "../src/actions";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadNames, masteryCost, places } from "../src/names";
import type { HeadlessClient } from "../src/client";
import { fromWorld } from "../src/geo";
import { MASTERY } from "../src/guide";
import { ChatGuard } from "../src/policy";
import { Runtime, type HuntPlan, type RuntimeDeps } from "../src/runtime";

const TICK_MS = 300;
const PLAN = {
	center: { x: 6543, y: 1513, dungeon: false },
	radius: 60,
	targets: [],
	skills: [],
	buffs: [],
	loot: false
} as unknown as HuntPlan;

/*
================
scriptedCharacter

A client that is dead or alive as the test says, records its commands
and notes, and travels to town when told.
================
*/
function scriptedCharacter( store: object | null = null ) {
	const state = { dead: false, revision: 1, settled: true, at: { x: 6540, y: 1510 } };
	const commands: { kind: string; choice?: number; slot?: number; }[] = [];
	const notes: { kind: string; words: string; }[] = [];
	const events: { seq: number; kind: string; text: string; }[] = [];
	const client = {
		events,
		gameplay: { inventory: [] as unknown[], skills: [], skillCatalog: [] },
		kills: 0,
		petFilters: [] as object[],
		petPickupFilter( filter: object ) {
			client.petFilters.push( filter );
		},
		expGained: 0,
		killLevelSum: 0,
		killsLevelled: 0,
		entities: new Map(),
		inWorld: () => true,
		isDead: () => state.dead,
		eventsSince: ( seq: number ) => events.filter( e => e.seq > seq ),
		lastEventSeq: () => events.length,
		localGid: () => 1,
		berserk: 0,
		berserkGauge: () => client.berserk,
		localVitals: () => undefined,
		tracked: () => [],
		localPosition: () => ({
			point: { ...state.at, dungeon: false },
			regionId: 0,
			height: 0,
			wire: fromWorld( state.at.x, state.at.y, 0 )
		}),
		travelState: () => ({ revision: state.revision, settled: state.settled }),
		command( command: { kind: string; choice?: number; slot?: number; } ) {
			commands.push( command );
			return commands.length;
		},
		note( kind: string, words: string ) {
			notes.push( { kind, words } );
		},
		sleepUntil: async ( predicate: () => boolean, timeoutMs: number ) => {
			const until = Date.now() + timeoutMs;
			while ( Date.now() < until ) {
				if ( predicate() ) return true;
				await new Promise( r => setTimeout( r, 20 ) );
			}
			return predicate();
		}
	};
	const runtime = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: store as RuntimeDeps["store"],
		character: "Tester"
	} );
	// A world without an Item Mall: supplies are bought with gold, as the
	// gold-path tests expect (the mall's own choice is tested apart).
	(runtime as unknown as { mallRefusedUntil: number; }).mallRefusedUntil = Infinity;
	// The revival: alive again after a travel. The scripted revive point
	// lies inside the hunting area, so the way back starts the hunt at once
	// instead of a walk (a walk's own tests are in walk.test.ts).
	const reviveInTown = () => {
		state.dead = false;
		state.revision++;
		state.at = { x: 6545, y: 1515 };
	};
	return { client, runtime, state, commands, notes, reviveInTown };
}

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
});

test("A pick-up pet out with its pickup on gets the drops; the character leaves them all, and junk too", () => {
	const { client, runtime, notes } = scriptedCharacter();
	runtime.startHunt( { ...PLAN, lootRadius: 25 }, false );
	// Type words: gold heap 0x2ec, HP herb 0x8ec, bolts 0x126c, an alchemy
	// material 0x1dec, gear 0x82c.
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
		turtleback = drop( 4, "ITEM_ETC_ARCHEMY_MATERIAL_CH_WATERGHOST2", 6541, 0x1dec );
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

test("A monster hitting the character comes first, whatever the hunt had chosen", () => {
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime, commands, notes } = scriptedCharacter();
		runtime.startHunt( PLAN, false );
		runtime.start();
		const monster = ( gid: number, x: number, level = 1 ) => ({
			gid,
			kind: "monster",
			name: `M${gid}`,
			level,
			hp: 80,
			maxHp: 80,
			pos: { x, y: 1510, dungeon: false },
			search: `m${gid}`,
			raw: {}
		});
		// The far one is the hunt's target; the near one, outside the hunt's
		// level limit, is the one striking.
		const far = monster( 5, 6595 ), striker = monster( 7, 6552, 9 );
		(client as unknown as Record<string, unknown>).tracked = () => [ far, striker ];
		const inner = runtime as unknown as { hunt: { target: number; targetSince: number; }; };
		inner.hunt.target = 5;
		inner.hunt.targetSince = Date.now();
		(client.gameplay as Record<string, unknown>).casts = [ { caster: 7, target: 1, token: 1, skill: 1 } ];
		mock.timers.tick( TICK_MS );
		assert.equal( inner.hunt.target, 7, "fights back" );
		assert.deepEqual( commands.filter( c => c.kind === "attack" ).at( -1 ), { kind: "attack", gid: 7 } );
		assert.ok( notes.some( n => /Attacked by M7: fighting back/.test( n.words ) ) );
		runtime.stop();
	} finally {
		mock.timers.reset();
	}
});

test("A target whose line is walled counts its walk around, or is left when there is none", () => {
	const { runtime } = scriptedCharacter();
	runtime.startHunt( {
		...PLAN,
		radius: 100,
		targets: [],
		avoid: [],
		ranks: [],
		maxLevelAbove: 5,
		avoidContested: false
	}, false );
	const monster = ( gid: number, x: number ) => ({
		gid,
		kind: "monster",
		name: `M${gid}`,
		level: 1,
		hp: 50,
		pos: { x, y: 1510, dungeon: false },
		search: `m${gid}`,
		raw: {}
	});
	const inner = runtime as unknown as {
		hunt: object;
		lines: Map<number, object>;
		pickTarget( all: object[], here: object, h: object, level: number ): { gid: number; } | undefined;
	};
	const here = { x: 6540, y: 1510, dungeon: false };
	const behind = monster( 1, 6548 ), open = monster( 2, 6570 );
	// No verdict yet: the nearest.
	assert.equal( inner.pickTarget( [ behind, open ], here, inner.hunt, 1 )?.gid, 1 );
	// Walled with a walk of 60 around (more than the open one's 30): the open one.
	inner.lines.set( 1, { clear: false, route: 20, at: Date.now(), from: here } );
	assert.equal( inner.pickTarget( [ behind, open ], here, inner.hunt, 1 )?.gid, 1, "a short way round is fine" );
	inner.lines.set( 1, { clear: false, route: 60, at: Date.now(), from: here } );
	assert.equal( inner.pickTarget( [ behind, open ], here, inner.hunt, 1 )?.gid, 2, "too far round: left" );
	inner.lines.set( 1, { clear: false, at: Date.now(), from: here } );
	assert.equal( inner.pickTarget( [ behind ], here, inner.hunt, 1 ), undefined, "no way at all" );
});

test("Quickslots: what the hunt uses, from F1 key 1, written only where the bar differs", () => {
	const { client, runtime, commands, notes } = scriptedCharacter();
	const gameplay = client.gameplay as Record<string, unknown>;
	gameplay.skills = [ 41, 107 ];
	gameplay.skillCatalog = [
		{ id: 41, level: 1, name: "SKILL_CH_SPEAR_PIERCE_A_01", group: 196, trainable: true, targetRequired: true },
		{
			id: 107,
			level: 1,
			name: "SKILL_CH_LIGHTNING_GIGONGTA_A_01",
			group: 254,
			trainable: true,
			targetRequired: false
		}
	];
	gameplay.inventory = [
		{ slot: 13, codename: "ITEM_ETC_HP_POTION_01", quantity: 20 },
		{ slot: 20, codename: "ITEM_ETC_SCROLL_RETURN_01", quantity: 2 }
	];
	// The player's own key 1 already holds the attack; their F4 binding stays theirs.
	gameplay.quickSlots = [ { slot: 1, kind: 0x49, payload: 41 }, { slot: 31, kind: 0x49, payload: 999 } ];
	const plan = { ...PLAN, skills: [ 41 ], buffs: [ 107 ] } as unknown as HuntPlan;
	runtime.syncQuickslots( plan, true );
	const sets = () =>
		commands.filter( c => c.kind === "quickslot-set" ) as unknown as {
			binding: { slot: number; kind: number; payload: number; };
		}[];
	assert.deepEqual( sets().map( c => c.binding ), [
		{ slot: 2, kind: 0x49, payload: 107 },
		{ slot: 3, kind: 0x46, payload: 0 },
		{ slot: 4, kind: 0x46, payload: 7 }
	], "key 1 already right; buff, HP potion and return scroll after it" );
	assert.ok( notes.some( n => /^Quickslots: F1 1 .*, 2 .*, 3 .*, 4 /.test( n.words ) ) );
	// The scroll is gone: its slot is cleared, as the AI wrote it; slot 31 is never touched.
	gameplay.inventory = [ { slot: 13, codename: "ITEM_ETC_HP_POTION_01", quantity: 20 } ];
	runtime.syncQuickslots( plan, true );
	assert.deepEqual( sets().at( -1 )?.binding, { slot: 4, kind: 0, payload: 0 } );
	assert.ok( !sets().some( c => c.binding.slot === 31 ) );
});

test("Dead with a resurrection scroll, the character revives where it fell; unanswered, in town", () => {
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime, state, commands, notes } = scriptedCharacter();
		client.gameplay.inventory = [ { slot: 21, codename: "ITEM_MALL_RESURRECTION_100P_SCROLL", quantity: 1 } ];
		runtime.startHunt( PLAN, false );
		runtime.start();
		state.dead = true;
		mock.timers.tick( TICK_MS );
		mock.timers.tick( 3000 );
		assert.deepEqual( commands.filter( c => c.kind === "item-use" ), [ { kind: "item-use", slot: 21 } ] );
		assert.equal( commands.filter( c => c.kind === "rebirth" ).length, 0, "no town revival yet" );
		assert.ok( notes.some( n => /reading .* to revive here/.test( n.words ) ) );
		// The scroll did nothing (refused): town after the wait.
		mock.timers.tick( 6500 );
		assert.equal( commands.filter( c => c.kind === "rebirth" ).length, 1 );
		runtime.stop();
	} finally {
		mock.timers.reset();
	}
});

test("Between fights the hunt spends points by the saved build, and not again where it spent nothing", async () => {
	const build = { key: "pacheon", masteries: [ MASTERY.pacheon ], stats: "str" };
	const { client, runtime, commands, notes } = scriptedCharacter( {
		loadPlaybook: () => undefined,
		loadRecord: ( kind: string ) => kind === "builds" ? build : undefined
	} );
	// Level 8: the masteries still keep up with the level (the owner's gap of
	// 5 starts at level 9, guide.ts masteryCap).
	masteryCost[7] ??= 100;
	const price = masteryCost[7];
	const progression = {
		level: 8,
		skillPoints: price + 5,
		statPoints: 0,
		masteries: [ { id: MASTERY.pacheon, level: 7 } ]
	};
	Object.assign( client.gameplay, { progression } );
	// The server's answer: the mastery level up, its price paid.
	client.command = ( command: { kind: string; id?: number; } ) => {
		commands.push( command );
		if ( command.kind === "mastery-train" ) {
			progression.masteries = [ { id: MASTERY.pacheon, level: progression.masteries[0].level + 1 } ];
			progression.skillPoints -= price;
		}
		return commands.length;
	};
	const inner = runtime as unknown as { buildTick( now: number ): void; building: boolean; buildCheckAt: number; };
	const settle = async () => {
		for ( let i = 0; i < 50 && inner.building; i++ ) await new Promise( r => setTimeout( r, 10 ) );
	};
	inner.buildTick( Date.now() );
	await settle();
	assert.deepEqual( commands.filter( c => c.kind === "mastery-train" ), [ {
		kind: "mastery-train",
		id: MASTERY.pacheon
	} ] );
	assert.ok( notes.some( n => n.words.endsWith( ` 7 -> 8 (${price} SP)` ) && n.words.startsWith( "Build: " ) ) );
	// At the character level now: nothing to spend, and no check for 30 s.
	inner.buildTick( Date.now() );
	inner.buildCheckAt = 0;
	inner.buildTick( Date.now() );
	await settle();
	assert.equal( commands.filter( c => c.kind === "mastery-train" ).length, 1 );
	// The player holding the controls ends a run before its first step.
	progression.level = 14;
	masteryCost[8] ??= 120;
	progression.skillPoints = masteryCost[8];
	runtime.hold( "player" );
	inner.buildCheckAt = 0;
	inner.buildTick( Date.now() );
	await settle();
	assert.equal( commands.filter( c => c.kind === "mastery-train" ).length, 1, "held: nothing sent" );
});

test("A hunt keeps one imbue: the build's element, its highest learned line", () => {
	const build = { key: "pacheon", masteries: [ MASTERY.pacheon, MASTERY.fire, MASTERY.cold ], stats: "str" };
	const { client, runtime, notes } = scriptedCharacter( {
		loadPlaybook: () => undefined,
		savePlaybook: () => undefined,
		loadRecord: ( kind: string ) => kind === "builds" ? build : undefined
	} );
	const skill = ( id: number, name: string, mastery: number, need: number ) => ({
		id,
		name,
		group: id,
		level: 1,
		masteries: [ { ID: mastery, Level: need } ]
	});
	Object.assign( client.gameplay, {
		skills: [ 90, 1370, 1380 ],
		skillCatalog: [
			skill( 90, "SKILL_CH_COLD_GIGONGTA_A_01", MASTERY.cold, 1 ),
			skill( 1370, "SKILL_CH_FIRE_GIGONGTA_A_02", MASTERY.fire, 1 ),
			skill( 1380, "SKILL_CH_FIRE_GIGONGTA_B_01", MASTERY.fire, 12 ),
			skill( 500, "SKILL_CH_COLD_SHIELD_A_01", MASTERY.cold, 1 )
		]
	} );
	runtime.startHunt( { ...PLAN, buffs: [ 500, 1370, 90 ] } as unknown as HuntPlan, false );
	assert.deepEqual( runtime.lastPlan?.buffs, [ 500, 1380 ], "Fire, the higher line; the shield stays" );
	assert.ok( notes.some( n => /^Buffs: one imbue at a time; kept .*, dropped .*, .*/.test( n.words ) ) );
	// One imbue already: nothing to say.
	const said = notes.length;
	runtime.startHunt( { ...PLAN, buffs: [ 500, 90 ] } as unknown as HuntPlan, false );
	assert.deepEqual( runtime.lastPlan?.buffs, [ 500, 90 ] );
	assert.equal(
		notes.filter( n => n.words.startsWith( "Buffs:" ) ).length,
		notes.slice( 0, said ).filter( n => n.words.startsWith( "Buffs:" ) ).length
	);
});

test("A sale waits until the shop's open is answered: one sent meanwhile is dropped", async () => {
	const { client, commands } = scriptedCharacter();
	const g = client.gameplay as unknown as Record<string, unknown>;
	Object.assign( g, {
		shop: { npc: 9, offers: [] },
		inventoryPending: true,
		progression: { gold: "100" },
		inventory: [ { slot: 20, codename: "ITEM_CH_M_LIGHT_01_CA_A", refObjId: 5, quantity: 1 } ]
	} );
	setTimeout( () => {
		g.inventoryPending = false;
	}, 100 );
	const pendingAtSale: unknown[] = [];
	client.command = ( command: { kind: string; } ) => {
		commands.push( command );
		if ( command.kind === "shop-sell" ) {
			pendingAtSale.push( g.inventoryPending );
			g.inventory = [];
			g.progression = { gold: "160" };
		}
		return commands.length;
	};
	const sold = await sell( client as unknown as HeadlessClient, 20, 1 );
	assert.deepEqual( pendingAtSale, [ false ] );
	assert.equal( sold.earned, 60 );
});

test("A speed effect already on: the long walk reads no speed scroll", async () => {
	const { client, runtime, commands } = scriptedCharacter();
	const SPEED_SKILL = 5411, far = { x: 6540 + 1000, y: 1510 };
	const g = client.gameplay as unknown as Record<string, unknown>;
	g.inventory = [ { slot: 21, codename: "ITEM_MALL_MOVE_SPEED_UP_100", quantity: 1 } ];
	g.skillCatalog = [ { id: SPEED_SKILL, speedBuff: { active: true } } ];
	// Still on from before a revive or a new MCP process: speedUntil knows nothing of it.
	g.buffSlots = [ { serial: 1, state: "active", secondary: false, effect: { skill: SPEED_SKILL, token: 1 } } ];
	const r = runtime as unknown as { speedUp( goal: { x: number; y: number; } ): Promise<void>; };
	await r.speedUp( far );
	assert.deepEqual( commands, [] );
	// The effect ran out: the scroll the bag holds is read.
	g.buffSlots = [];
	await r.speedUp( far );
	assert.deepEqual( commands, [ { kind: "item-use", slot: 21 } ] );
});

test("Thin even at the widest, the hunt moves to a better farm spot it remembers", () => {
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { runtime, notes } = scriptedCharacter();
		const inner = runtime as unknown as {
			spots: object[];
			hunt: { idleSince: number; };
			widenTick( h: object, now: number, level: number ): boolean;
		};
		inner.spots = [
			{
				x: 7140,
				y: 1510,
				radius: 70,
				level: 10,
				minutes: 20,
				kills: 100,
				deaths: 0,
				exp: 9000,
				seenAt: "2026-11-27"
			}
		];
		runtime.startHunt( { ...PLAN, radius: 100 }, false );
		const h = inner.hunt;
		h.idleSince = Date.now();
		let moved = false;
		for ( let t = 0; t < 121000 / TICK_MS && !moved; t++ ) {
			mock.timers.tick( TICK_MS );
			moved = inner.widenTick( h, Date.now(), 10 );
		}
		assert.equal( moved, true );
		assert.ok( notes.some( n => /moving to the remembered farm spot \(7140, 1510\) radius 70/.test( n.words ) ) );
		assert.equal( runtime.lastPlan?.center.x, 7140 );
		assert.equal( runtime.lastPlan?.radius, 70 );
		assert.match( runtime.task?.name ?? "", /walk to the hunting area/ );
		runtime.cancelTask( "test over" );
	} finally {
		mock.timers.reset();
	}
});

test("A plan that says stay keeps its thin area and tells the model", () => {
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { runtime, notes } = scriptedCharacter();
		const inner = runtime as unknown as {
			spots: object[];
			hunt: { idleSince: number; };
			widenTick( h: object, now: number, level: number ): boolean;
		};
		inner.spots = [
			{ x: 7140, y: 1510, radius: 70, level: 10, minutes: 20, kills: 100, deaths: 0, exp: 9000, seenAt: "x" }
		];
		runtime.startHunt( { ...PLAN, radius: 100, stay: true }, false );
		const h = inner.hunt;
		h.idleSince = Date.now();
		for ( let t = 0; t < 121000 / TICK_MS; t++ ) {
			mock.timers.tick( TICK_MS );
			assert.equal( inner.widenTick( h, Date.now(), 10 ), false );
		}
		assert.ok( notes.some( n => /choose another area for level 10/.test( n.words ) ) );
		runtime.stopHunt( "test over" );
	} finally {
		mock.timers.reset();
	}
});

// A refused event as the client journals it (client.ts).
function refuse( client: { events: { seq: number; kind: string; text: string; }[]; }, text: string ) {
	client.events.push( { seq: client.events.length + 1, kind: "refused", text: `Game refused an action: ${text}` } );
}

type Refusing = {
	lastCastSkill: number;
	lastCastAt: number;
	tick(): void;
	useItem( slot: number ): boolean;
	hunt: { target: number; skipped: Set<number>; } | null;
};

test("A skill refused for the worn gear waits until the weapon or shield changes", () => {
	const { client, runtime, notes } = scriptedCharacter();
	const g = client.gameplay as unknown as Record<string, unknown>;
	g.skills = [ 900 ];
	g.inventory = [ { slot: 6, refObjId: 100, codename: "ITEM_CH_BOW_01_A", quantity: 1, typeFlags: 6 << 11 } ];
	const inner = runtime as unknown as Refusing;
	inner.lastCastSkill = 900;
	inner.lastCastAt = Date.now();
	refuse( client, "Cast rejected: 13" );
	inner.tick();
	assert.equal( runtime.readySkill( [ 900 ] ), undefined );
	assert.ok( notes.some( n => /leaving skill .* alone until the weapon or shield changes/.test( n.words ) ) );
	g.inventory = [ { slot: 6, refObjId: 101, codename: "ITEM_CH_SWORD_01_A", quantity: 1, typeFlags: 2 << 11 } ];
	assert.equal( runtime.readySkill( [ 900 ] ), 900 );
});

test("An item refused because its effect is on waits for the effects to change; the skill is not blamed", () => {
	const { client, runtime, commands } = scriptedCharacter();
	const g = client.gameplay as unknown as Record<string, unknown>;
	g.skills = [ 900 ];
	g.inventory = [ { slot: 21, codename: "ITEM_ETC_SCROLL_DAMAGE_UP_A", quantity: 3 } ];
	const inner = runtime as unknown as Refusing;
	inner.lastCastSkill = 900;
	inner.lastCastAt = Date.now() - 5000;
	assert.equal( inner.useItem( 21 ), true );
	refuse( client, "Cast rejected: 12" );
	refuse( client, "Inventory rejected: 5" );
	inner.tick();
	assert.equal( inner.useItem( 21 ), false, "benched" );
	assert.equal( commands.filter( c => c.kind === "item-use" ).length, 1 );
	assert.equal( runtime.readySkill( [ 900 ] ), 900, "the last skill pressed is not the one refused" );
	g.buffSlots = [ { serial: 1, state: "active", secondary: false, effect: { skill: 77, token: 1 } } ];
	assert.equal( inner.useItem( 21 ), true, "the effects changed" );
});

test("Refused three times in a row with no answer of its own: benched ten minutes, one alert", () => {
	const { client, runtime, notes } = scriptedCharacter();
	const g = client.gameplay as unknown as Record<string, unknown>;
	g.skills = [ 900 ];
	const inner = runtime as unknown as Refusing;
	inner.lastCastSkill = 900;
	for ( let i = 0; i < 3; i++ ) {
		refuse( client, "Cast rejected: 8" );
		inner.tick();
	}
	const alerts = notes.filter( n => n.kind === "alert" );
	assert.equal( alerts.length, 1 );
	assert.match( alerts[0].words, /^Refused 3× \(level too low for the skill\): stopped skill .* for 10 min$/ );
	assert.equal( runtime.readySkill( [ 900 ] ), undefined );
});

test("A broken weapon sends a repair errand; a lost target is left for another", () => {
	const { client, runtime } = scriptedCharacter();
	const inner = runtime as unknown as Refusing;
	runtime.startHunt( { ...PLAN, targets: [], avoid: [], ranks: [], maxLevelAbove: 5 }, false );
	inner.hunt!.target = 55;
	client.events.push( {
		seq: client.events.length + 1,
		kind: "target-lost",
		text: "The server cannot find the target"
	} );
	inner.tick();
	assert.equal( inner.hunt?.target, 0 );
	assert.ok( inner.hunt?.skipped.has( 55 ) );
	inner.lastCastSkill = 900;
	refuse( client, "Cast rejected: 15" );
	inner.tick();
	assert.equal( runtime.task?.name, "repair the broken weapon" );
	runtime.cancelTask( "test over" );
});

test("Too few arrows for a skill: the bag's stack tops the socket up at once", () => {
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime, commands } = scriptedCharacter();
		const BOW = 6;
		const g = client.gameplay as unknown as Record<string, unknown>;
		g.inventory = [
			{ slot: 6, typeFlags: BOW << 11, durability: 30, quantity: 1, codename: "ITEM_CH_BOW_01_A" },
			{ slot: 7, codename: "ITEM_ETC_AMMO_ARROW_01", quantity: 2, typeFlags: 0, durability: 0 },
			{ slot: 20, codename: "ITEM_ETC_AMMO_ARROW_01", quantity: 250, typeFlags: 0, durability: 0 }
		];
		runtime.startHunt( PLAN, false );
		runtime.start();
		mock.timers.tick( TICK_MS );
		assert.equal( commands.filter( c => c.kind === "inventory-move" ).length, 0, "two loaded: shoot on" );
		(runtime as unknown as Refusing).lastCastSkill = 900;
		refuse( client, "Cast rejected: 14" );
		mock.timers.tick( TICK_MS );
		mock.timers.tick( TICK_MS );
		assert.deepEqual( commands.filter( c => c.kind === "inventory-move" ), [
			{ kind: "inventory-move", source: 20, destination: 7, quantity: 0, activation: true }
		] );
		runtime.stop();
	} finally {
		mock.timers.reset();
	}
});

test("A learned speed skill is kept up like a buff, before any walk, and no scroll is bought", async () => {
	const { client, runtime, commands } = scriptedCharacter();
	const GHOST_WALK = 113, g = client.gameplay as unknown as Record<string, unknown>;
	g.skills = [ GHOST_WALK ];
	g.skillCatalog = [ { id: GHOST_WALK, group: 1, level: 1, speedBuff: { active: true }, targetRequired: false } ];
	g.inventory = [];
	const inner = runtime as unknown as {
		mallRefusedUntil: number;
		speedUp( goal: { x: number; y: number; } ): Promise<void>;
		usableBuffs( plan: HuntPlan ): number[];
	};
	inner.mallRefusedUntil = 0;
	assert.deepEqual( inner.usableBuffs( PLAN ), [ GHOST_WALK ], "on the quickslots and kept up between fights" );
	// A short walk too: the skill costs MP only.
	await inner.speedUp( { x: 6540 + 50, y: 1510 } );
	assert.deepEqual( commands, [ { kind: "skill", skillId: GHOST_WALK } ] );
	// On: nothing more, and never a scroll from the mall.
	g.buffSlots = [ { serial: 1, state: "active", secondary: false, effect: { skill: GHOST_WALK, token: 1 } } ];
	await inner.speedUp( { x: 6540 + 1000, y: 1510 } );
	assert.equal( commands.length, 1 );
	assert.ok( !commands.some( c => c.kind === "mall-open" || c.kind === "item-use" ) );
});

test("On an errand's walk the speed skill is cast again once it lapses", () => {
	const { client, runtime, commands } = scriptedCharacter();
	const GHOST_WALK = 113, g = client.gameplay as unknown as Record<string, unknown>;
	g.skills = [ GHOST_WALK ];
	g.skillCatalog = [ { id: GHOST_WALK, group: 1, level: 1, speedBuff: { active: true }, targetRequired: false } ];
	runtime.runTask( "an errand", () => new Promise( () => {} ) );
	g.moving = true;
	(runtime as unknown as { tick(): void; }).tick();
	assert.deepEqual( commands.filter( c => c.kind === "skill" ), [ { kind: "skill", skillId: GHOST_WALK } ] );
	runtime.cancelTask( "test over" );
});

test("A patrol that cannot move says so and walks back to the centre; stuck again soon, the hunt stops", () => {
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { runtime, notes } = scriptedCharacter();
		const inner = runtime as unknown as {
			hunt: object | null;
			patrolTick(
				h: object,
				here: { x: number; y: number; dungeon: boolean; },
				height: number,
				now: number
			): void;
		};
		const here = { x: 6540, y: 1510, dungeon: false };
		// The clicks go out, the character never leaves its spot.
		const patrol = ( ms: number ) => {
			for ( let t = 0; t < ms / TICK_MS && inner.hunt; t++ ) {
				mock.timers.tick( TICK_MS );
				inner.patrolTick( inner.hunt, here, 0, Date.now() );
			}
		};
		runtime.startHunt( PLAN, false );
		patrol( 3000 + 19000 );
		assert.ok( !notes.some( n => n.kind === "stuck" ), "not before PATROL_FROZEN_MS" );
		patrol( 2000 );
		assert.ok( notes.some( n => n.kind === "stuck" && /Patrol stuck at \(6540, 1510\)/.test( n.words ) ) );
		assert.equal( runtime.task?.name, "walk back to the hunting area's centre" );
		runtime.cancelTask( "test over" );
		// Back at the centre and frozen again within five minutes: the hunt
		// stops for the model to choose another centre.
		runtime.startHunt( PLAN, false );
		patrol( 3000 + 21000 );
		assert.equal( runtime.hunting(), false );
		assert.equal(
			notes.filter( n => n.kind === "task" && /centre started/.test( n.words ) ).length,
			1,
			"no second walk"
		);
		assert.ok(
			notes.some( n => n.kind === "hunt-stopped" && /keeps getting stuck: choose another centre/.test( n.words ) )
		);
	} finally {
		mock.timers.reset();
	}
});

test("A target left for a wall is not fought back for a while, even while it strikes", () => {
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime } = scriptedCharacter();
		runtime.startHunt( PLAN, false );
		const tiger = {
			gid: 5,
			kind: "monster",
			name: "Tiger",
			hp: 100,
			pos: { x: 6550, y: 1520, dungeon: false },
			raw: {}
		};
		const c = client as unknown as Record<string, unknown>;
		c.tracked = () => [ tiger ];
		(client.gameplay as unknown as Record<string, unknown>).casts = [ { caster: 5, target: 1 } ];
		const inner = runtime as unknown as {
			hunt: { target: number; };
			lineBlocked(): void;
			nearestAttacker( all: object[], here: object ): { gid: number; } | undefined;
		};
		const here = { x: 6540, y: 1510, dungeon: false };
		assert.equal( inner.nearestAttacker( [ tiger ], here )?.gid, 5 );
		inner.hunt.target = 5;
		for ( let i = 0; i < 4; i++ ) inner.lineBlocked();
		assert.equal( inner.hunt.target, 0 );
		assert.equal( inner.nearestAttacker( [ tiger ], here ), undefined, "left, not taken back at once" );
		mock.timers.tick( 30000 );
		assert.equal( inner.nearestAttacker( [ tiger ], here )?.gid, 5, "a while later it may be tried again" );
		runtime.stopHunt( "test over" );
	} finally {
		mock.timers.reset();
	}
});

// A bag row for the full-bag tests: a stone (sold on a full bag's trip)
// or an HP herb (kept). The shop pays for the stone: its itemdata row
// (CodeName in column 2, price in column 26) is loaded for these tests.
const STONE = "ITEM_ETC_ARCHEMY_MAGICSTONE_STR_01";
function loadStonePrice() {
	const dir = mkdtempSync( join( tmpdir(), "sro-mcp-names-" ) );
	const columns = Array.from( { length: 34 }, () => "0" );
	columns[1] = "9001";
	columns[2] = STONE;
	columns[26] = "120";
	writeFileSync(
		join( dir, "itemdata_5000.txt" ),
		`${columns.join( "	" )}
`
	);
	loadNames( dir, "en" );
}

function bagRow( slot: number, codename: string, typeFlags: number ) {
	return { slot, codename, refObjId: 2000 + slot, typeFlags, quantity: 1, plus: 0, magic: [] };
}

test("A nearly full bag goes to town while the pet's bag still has room", () => {
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime, notes } = scriptedCharacter();
		const g = client.gameplay as unknown as Record<string, unknown>;
		const inner = runtime as unknown as { hunt: object; bagTick( h: object, now: number ): boolean; };
		loadStonePrice();
		g.inventorySlotCount = 13 + 5;
		g.inventory = [ 13, 14, 15 ].map( s => bagRow( s, STONE, 0x0dec ) );
		g.cosRecords = [ { gid: 7, band: 4, commandMode: 0xc7, status: 1, inventory: [] } ];
		runtime.startHunt( PLAN, false );
		assert.equal( inner.bagTick( inner.hunt, Date.now() ), true );
		assert.ok( notes.some( n => n.words === "Bag full (2 free): going to town to sell and repair" ) );
		runtime.cancelTask( "test over" );
		runtime.stopHunt( "test over" );
	} finally {
		mock.timers.reset();
	}
});

test("A full bag with the pet's bag full goes to town to sell and repair; with nothing to sell it says so once", () => {
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime, notes } = scriptedCharacter();
		const g = client.gameplay as unknown as Record<string, unknown>;
		const inner = runtime as unknown as { hunt: object; bagTick( h: object, now: number ): boolean; };
		loadStonePrice();
		const stones = [ 13, 14, 15 ].map( s => bagRow( s, STONE, 0x0dec ) );
		g.inventorySlotCount = 13 + 5;
		g.inventory = stones;
		const pet = {
			gid: 7,
			band: 4,
			commandMode: 0xc7,
			status: 1,
			inventory: [ bagRow( 0, "ITEM_ETC_HP_POTION_01", 0x8ec ) ]
		};
		g.cosRecords = [ pet ];
		runtime.startHunt( PLAN, false );
		assert.equal( inner.bagTick( inner.hunt, Date.now() ), true );
		assert.ok( notes.some( n => n.words === "Bag full (2 free, pet bag full): going to town to sell and repair" ) );
		assert.equal( runtime.task?.name, "bag full: sell and repair" );
		runtime.cancelTask( "test over" );
		// Herbs only: kept, so no walk, and a word once.
		g.inventory = [ 13, 14, 15 ].map( s => bagRow( s, "ITEM_ETC_HP_POTION_01", 0x8ec ) );
		runtime.startHunt( PLAN, false );
		mock.timers.tick( 6000 );
		assert.equal( inner.bagTick( inner.hunt, Date.now() ), false );
		mock.timers.tick( 6000 );
		inner.bagTick( inner.hunt, Date.now() );
		assert.equal( notes.filter( n => /with nothing to sell/.test( n.words ) ).length, 1 );
		runtime.stopHunt( "test over" );
	} finally {
		mock.timers.reset();
	}
});

test("A full pet bag beside a bag with room hands its load over, so the pet picks on", async () => {
	const { client, runtime, commands, notes } = scriptedCharacter();
	const g = client.gameplay as unknown as Record<string, unknown>;
	const inner = runtime as unknown as { hunt: object; bagTick( h: object, now: number ): boolean; };
	g.inventorySlotCount = 13 + 10;
	g.inventory = [];
	const pet = {
		gid: 7,
		band: 4,
		commandMode: 0xc7,
		status: 2,
		inventory: [ bagRow( 0, "ITEM_ETC_HP_POTION_01", 0x8ec ), bagRow( 1, "ITEM_ETC_HP_POTION_01", 0x8ec ) ]
	};
	g.cosRecords = [ pet ];
	const send = client.command.bind( client );
	(client as unknown as Record<string, unknown>).command = ( command: { kind: string; source?: number; } ) => {
		if ( command.kind === "cos-transfer" ) {
			const item = pet.inventory.find( i => i.slot === command.source )!;
			pet.inventory = pet.inventory.filter( i => i !== item );
			g.inventory = [ ...(g.inventory as object[]), { ...item, slot: 13 + (g.inventory as object[]).length } ];
		}
		return send( command as never );
	};
	runtime.startHunt( PLAN, false );
	assert.equal( inner.bagTick( inner.hunt, Date.now() ), false, "no trip" );
	await new Promise( resolve => setTimeout( resolve, 100 ) );
	assert.equal( commands.filter( c => c.kind === "cos-transfer" ).length, 2 );
	assert.ok( notes.some( n => n.words === "The pet bag was full: took 2 items into the bag so the pet picks on" ) );
	runtime.stopHunt( "test over" );
});

test("An out pet under the old mode is set once to take gear too, unless the model chose its mode", async () => {
	const { client, runtime, commands, notes } = scriptedCharacter();
	const g = client.gameplay as unknown as Record<string, unknown>;
	const inner = runtime as unknown as { petTick(): void; };
	const pet = { gid: 7, band: 4, commandMode: 0xc5, status: 20, inventory: [] };
	g.cosRecords = [ pet ];
	const send = client.command.bind( client );
	(client as unknown as Record<string, unknown>).command = ( command: { kind: string; mode?: number; } ) => {
		if ( command.kind === "cos-behavior" ) pet.commandMode = command.mode!;
		return send( command as never );
	};
	inner.petTick();
	await new Promise( resolve => setTimeout( resolve, 60 ) );
	assert.deepEqual( commands.filter( c => c.kind === "cos-behavior" ), [ {
		kind: "cos-behavior",
		gid: 7,
		mode: 0xc7
	} ] );
	assert.ok(
		notes.some( n => n.words === "The pet now picks up gold, gear, herbs, elixirs and the worn bow's ammunition" )
	);
	// The owner's list went to the pet's filter: gold and gear, herbs and elixirs.
	const filters = (client as unknown as { petFilters: { kinds: number; types: number[]; }[]; }).petFilters;
	assert.equal( filters.at( -1 )?.kinds, 3 );
	assert.ok( filters.at( -1 )?.types.includes( 0x8ec ) );
	// Once per pet; and a new pet whose mode the model set is left alone.
	pet.commandMode = 0xc5;
	inner.petTick();
	const other = { ...pet, gid: 8 };
	g.cosRecords = [ other ];
	runtime.petPickupChosen( 8 );
	inner.petTick();
	await new Promise( resolve => setTimeout( resolve, 60 ) );
	assert.equal( commands.filter( c => c.kind === "cos-behavior" ).length, 1 );
});

test("Without the speed skill a held speed scroll is read whenever the speed lapses, hunting included", async () => {
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime, commands, notes } = scriptedCharacter();
		const g = client.gameplay as unknown as Record<string, unknown>;
		const inner = runtime as unknown as { speedTick( now: number ): void; };
		g.inventory = [ { slot: 20, codename: "ITEM_MALL_MOVE_SPEED_UP_100", refObjId: 3000, quantity: 3 } ];
		inner.speedTick( Date.now() );
		await new Promise( resolve => setImmediate( resolve ) );
		assert.deepEqual( commands.filter( c => c.kind === "item-use" ), [ { kind: "item-use", slot: 20 } ] );
		assert.ok( notes.some( n => /^Used .+ \(speed lapsed\)$/.test( n.words ) ) );
		// Within its hour: nothing more, even past the next look.
		mock.timers.tick( 10 * 60000 );
		inner.speedTick( Date.now() );
		await new Promise( resolve => setImmediate( resolve ) );
		assert.equal( commands.filter( c => c.kind === "item-use" ).length, 1 );
		// The skill learned: the skill only, never a scroll.
		mock.timers.tick( 60 * 60000 );
		g.skills = [ 113 ];
		g.skillCatalog = [ { id: 113, group: 1, level: 1, speedBuff: { active: true }, targetRequired: false } ];
		inner.speedTick( Date.now() );
		await new Promise( resolve => setImmediate( resolve ) );
		assert.equal( commands.filter( c => c.kind === "item-use" ).length, 1 );
	} finally {
		mock.timers.reset();
	}
});
