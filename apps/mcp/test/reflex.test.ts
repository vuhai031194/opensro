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
import { buy, nearestPlace, potionCount, potionSlot, recallToTown } from "../src/actions";
import { places } from "../src/names";
import type { HeadlessClient } from "../src/client";
import { fromWorld } from "../src/geo";
import { ChatGuard } from "../src/policy";
import { Runtime, type HuntPlan } from "../src/runtime";

const TICK_MS = 300;
const PLAN = {
	center: { x: 6543, y: 1513, dungeon: false },
	radius: 60,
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
function scriptedCharacter() {
	const state = { dead: false, revision: 1, settled: true, at: { x: 6540, y: 1510 } };
	const commands: { kind: string; choice?: number; slot?: number; }[] = [];
	const notes: { kind: string; words: string; }[] = [];
	const events: { seq: number; kind: string; text: string; }[] = [];
	const client = {
		events,
		gameplay: { inventory: [] as unknown[], skills: [], skillCatalog: [] },
		kills: 0,
		entities: new Map(),
		inWorld: () => true,
		isDead: () => state.dead,
		eventsSince: ( seq: number ) => events.filter( e => e.seq > seq ),
		lastEventSeq: () => events.length,
		localGid: () => 1,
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
		store: null,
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

test("Something in the line of attack: the hunt steps up to the target, then takes another", () => {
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
		afterDefence: HuntPlan | null;
		hunt: { plan: HuntPlan; idleSince: number; };
		patrolTick( h: object, here: object, height: number, now: number ): void;
	};
	assert.equal( inner.underAttack(), false, "a monster near but no hit: walk on" );
	inner.hitAt = Date.now();
	assert.equal( inner.underAttack(), true );
	const far = { ...PLAN, center: { x: 7000, y: 1500, dungeon: false } };
	inner.startDefence( far );
	assert.ok( notes.some( n => /Attacked on the way: fighting back/.test( n.words ) ) );
	assert.equal( runtime.hunting(), true );
	assert.equal( inner.hunt.plan.radius, 15, "a short fight where it stands" );
	assert.ok( inner.hunt.plan.ranks.includes( "champion" ), "whatever hits back is fought" );
	assert.equal( inner.afterDefence, far );
	// Nothing left to fight: on to the hunt's own area (a walk, it is far).
	(client as unknown as Record<string, unknown>).tracked = () => [];
	inner.hunt.idleSince = Date.now() - 10000;
	inner.patrolTick( inner.hunt, { x: 6540, y: 1510, dungeon: false }, 0, Date.now() );
	assert.equal( inner.afterDefence, null );
	assert.match( runtime.task?.name ?? "", /walk to the hunting area/ );
});

test("A blocked line told only by the notice still moves the hunt on", () => {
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
