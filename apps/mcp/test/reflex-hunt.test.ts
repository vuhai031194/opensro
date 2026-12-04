/*
===========================================================================

reflex-hunt.test.ts - the runtime's hunt: gear, areas, targets and walks

The second half of the runtime's tests; reflex.test.ts holds the first.

===========================================================================
*/
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { sell } from "../src/actions";
import { fromWorld } from "../src/geo";
import { masteryCost } from "../src/names";
import type { HeadlessClient } from "../src/client";
import { MASTERY } from "../src/guide";
import { type HuntPlan } from "../src/runtime";
import {
	holdField,
	TICK_MS,
	PLAN,
	scriptedCharacter,
	refuse,
	Refusing,
	STONE,
	loadStonePrice,
	bagRow
} from "./reflex-fixture";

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
		holdField( runtime, PLAN.center );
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
	// Level 8: the masteries still keep up with the level (the owner's gap
	// starts at level 9, guide.ts masteryCap).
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
		assert.match( runtime.task?.name ?? "", /walk to the hunting area/, JSON.stringify( notes ) );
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

test("Few arrows loaded: the bag's biggest stack tops the socket up, before it runs out", () => {
	// Playtest, 2026-11-30: down to 11 loaded with 3,450 in the bag, the shots stopped and the hunt
	// read the field as walled.
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime, commands } = scriptedCharacter();
		const BOW = 6;
		const g = client.gameplay as unknown as Record<string, unknown>;
		g.inventory = [
			{ slot: 6, typeFlags: BOW << 11, durability: 30, quantity: 1, codename: "ITEM_CH_BOW_01_A" },
			{ slot: 7, codename: "ITEM_ETC_AMMO_ARROW_01", quantity: 500, typeFlags: 0, durability: 0 },
			{ slot: 20, codename: "ITEM_ETC_AMMO_ARROW_01", quantity: 40, typeFlags: 0, durability: 0 },
			{ slot: 21, codename: "ITEM_ETC_AMMO_ARROW_01", quantity: 250, typeFlags: 0, durability: 0 }
		];
		runtime.startHunt( PLAN, false );
		runtime.start();
		mock.timers.tick( TICK_MS );
		assert.equal( commands.filter( c => c.kind === "inventory-move" ).length, 0, "plenty loaded: shoot on" );
		(g.inventory as { slot: number; quantity: number; }[])[1]!.quantity = 11;
		mock.timers.tick( TICK_MS );
		assert.deepEqual( commands.filter( c => c.kind === "inventory-move" ), [
			{ kind: "inventory-move", source: 21, destination: 7, quantity: 0, activation: true }
		] );
		runtime.stop();
	} finally {
		mock.timers.reset();
	}
});

test("With no speed scroll to be had the learned speed skill is kept up like a buff, before any walk", async () => {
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
	// The mall's scroll doubles the speed, the skill adds a fifth (owner, 2026-12-03).
	inner.mallRefusedUntil = 0;
	assert.deepEqual( inner.usableBuffs( PLAN ), [], "the mall can be asked for a scroll" );
	inner.mallRefusedUntil = Number.MAX_SAFE_INTEGER;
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
	(runtime as unknown as { mallRefusedUntil: number; }).mallRefusedUntil = Number.MAX_SAFE_INTEGER;
	runtime.runTask( "an errand", () => new Promise( () => {} ) );
	g.moving = true;
	(runtime as unknown as { tick(): void; }).tick();
	assert.deepEqual( commands.filter( c => c.kind === "skill" ), [ { kind: "skill", skillId: GHOST_WALK } ] );
	runtime.cancelTask( "test over" );
});

test("A patrol that cannot move says so and walks back to the centre; stuck again soon, the centre moves", () => {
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
		patrol( 1000 + 7000 );
		assert.ok( !notes.some( n => n.kind === "stuck" ), "not before PATROL_FROZEN_MS" );
		patrol( 2000 );
		assert.ok( notes.some( n => n.kind === "stuck" && /Patrol stuck at \(6540, 1510\)/.test( n.words ) ) );
		assert.equal( runtime.task?.name, "walk back to the hunting area's centre" );
		runtime.cancelTask( "test over" );
		// Back at the centre and frozen again within five minutes: the hunt
		// goes on round a moved centre, not stopped for the model
		// (playtest, 2026-11-30: two archers waited idle).
		runtime.startHunt( PLAN, false );
		patrol( 1000 + 9000 );
		assert.equal( runtime.hunting(), true );
		assert.equal(
			notes.filter( n => n.kind === "task" && /centre started/.test( n.words ) ).length,
			1,
			"no second walk"
		);
		assert.ok( notes.some( n => n.kind === "hunt" && /keeps getting stuck: its centre moves to/.test( n.words ) ) );
		assert.ok( !notes.some( n => n.kind === "hunt-stopped" ) );
	} finally {
		mock.timers.reset();
	}
});

test("Frozen again on the very spot with a return scroll held: out by the scroll, on to another area", async () => {
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { runtime, notes, client } = scriptedCharacter();
		(client.gameplay as unknown as { inventory: object[]; }).inventory.push( {
			slot: 30,
			codename: "ITEM_ETC_SCROLL_RETURN_01",
			quantity: 5,
			typeFlags: 0
		} );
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
		patrol( 1000 + 7000 );
		assert.ok( !notes.some( n => n.kind === "stuck" ), "not before PATROL_FROZEN_MS" );
		patrol( 2000 );
		assert.ok( notes.some( n => n.kind === "stuck" && /Patrol stuck at \(6540, 1510\)/.test( n.words ) ) );
		assert.equal( runtime.task?.name, "walk back to the hunting area's centre" );
		runtime.cancelTask( "test over" );
		// The cancelled walk ends at its next step.
		const taskName = (): string | undefined => runtime.task?.name;
		while ( taskName() ) await new Promise( done => setTimeout( done, 50 ) );
		// Frozen again on the same spot within five minutes: trapped (playtest, 2026-11-30).
		runtime.startHunt( PLAN, false );
		patrol( 1000 + 9000 );
		assert.equal( taskName(), "out of a trap by return scroll" );
		assert.ok( notes.some( n => n.kind === "stuck" && /trapped there, out by return scroll/.test( n.words ) ) );
		runtime.cancelTask( "test over" );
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

test("The game's full-bag refusal hands the pet's load over short of the counted capacity", () => {
	const { client, runtime } = scriptedCharacter();
	const g = client.gameplay as unknown as Record<string, unknown>;
	const inner = runtime as unknown as {
		hunt: object;
		bagTick( h: object, now: number ): boolean;
		handOver( gid: number ): void;
	};
	g.inventorySlotCount = 13 + 10;
	g.inventory = [];
	g.cosRecords = [ { gid: 7, band: 4, commandMode: 0xc7, status: 140, inventory: [] } ];
	const handed: number[] = [];
	inner.handOver = gid => handed.push( gid );
	runtime.startHunt( PLAN, false );
	const now = Date.now();
	inner.bagTick( inner.hunt, now );
	assert.deepEqual( handed, [], "not full by the count" );
	(client as unknown as { petBagRefusedAt: number; }).petBagRefusedAt = now + 5000;
	inner.bagTick( inner.hunt, now + 6000 );
	inner.bagTick( inner.hunt, now + 12000 );
	assert.deepEqual( handed, [ 7 ], "once a refusal" );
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
		notes.some( n =>
			n.words === "The pet now picks up gold, gear, herbs, elixirs, scraps and the worn bow's ammunition"
		)
	);
	// The owner's list went to the pet's filter: gold and gear, herbs and elixirs.
	const filters = (client as unknown as { petFilters: { kinds: number; types: number[]; }[]; }).petFilters;
	assert.equal( filters.at( -1 )?.kinds, 3 );
	assert.ok( filters.at( -1 )?.types.includes( 0x8ec ) );
	// And the monsters' scraps, to sell.
	assert.ok( filters.at( -1 )?.types.includes( 0x25ec ) );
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

test("A held speed scroll is read whenever the speed lapses, hunting included, the speed skill learned or not", async () => {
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
		// The skill learned: the faster scroll all the same.
		mock.timers.tick( 60 * 60000 );
		g.skills = [ 113 ];
		g.skillCatalog = [ { id: 113, group: 1, level: 1, speedBuff: { active: true }, targetRequired: false } ];
		inner.speedTick( Date.now() );
		await new Promise( resolve => setImmediate( resolve ) );
		assert.equal( commands.filter( c => c.kind === "item-use" ).length, 2 );
		assert.ok( !commands.some( c => c.kind === "skill" ) );
	} finally {
		mock.timers.reset();
	}
});

test("Of the speed items held one of +100% is used first, a slower one only when the mall has none", async () => {
	// Play, 2026-12-03: the Magic POP's +50% scrolls were read while the mall sells +100%.
	const slow = { slot: 20, codename: "ITEM_ETC_E051123_SPEED_UP_SCROLL", refObjId: 3000, quantity: 19 };
	const full = { slot: 21, codename: "ITEM_MALL_MOVE_SPEED_UP_100", refObjId: 3001, quantity: 1 };
	for ( const [bag, slot] of [ [ [ slow, full ], 21 ], [ [ slow ], 20 ] ] as const ) {
		const { client, runtime, commands } = scriptedCharacter();
		(client.gameplay as unknown as Record<string, unknown>).inventory = bag;
		await (runtime as unknown as { useSpeedItem( why: string ): Promise<void>; }).useSpeedItem( "(test)" );
		assert.deepEqual( commands.filter( c => c.kind === "item-use" ), [ { kind: "item-use", slot } ] );
	}
});

test("A patrol stuck twice moves the hunt to another area a walk reaches", async () => {
	// Play, 2026-11-28: the hunt stopped on the second stuck patrol and the character stood idle for hours.
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	const realFetch = globalThis.fetch;
	try {
		const { client, runtime, notes } = scriptedCharacter();
		const far = fromWorld( PLAN.center.x + 600, PLAN.center.y, 0 );
		const spawn = { regionId: far.regionId, x: far.x, z: far.z };
		globalThis.fetch = (async () =>
			new Response( JSON.stringify( {
				format: "sro-hunting-guide",
				version: 1,
				rows: [ { refObjId: 1, name: "m", nameKey: "m", level: 10, points: [ spawn, spawn ] } ]
			} ) )) as typeof fetch;
		Object.assign( client, { session: { huntingGuide: { url: "http://atlas.test/stuck" } } } );
		Object.assign( client.gameplay, { progression: { level: 10, gold: 100000 } } );
		Object.assign( runtime, { journeys: { lengthFor: () => ({ length: async () => 600 }) } } );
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
		const patrol = ( ms: number ) => {
			for ( let t = 0; t < ms / TICK_MS && inner.hunt; t++ ) {
				mock.timers.tick( TICK_MS );
				inner.patrolTick( inner.hunt, here, 0, Date.now() );
			}
		};
		runtime.startHunt( PLAN, false );
		patrol( 3000 + 21000 );
		runtime.cancelTask( "test over" );
		runtime.startHunt( PLAN, false );
		patrol( 3000 + 21000 );
		for ( let i = 0; i < 50 && !notes.some( n => /moving the hunt to/.test( n.words ) ); i++ ) {
			await new Promise( r => setImmediate( r ) );
		}
		assert.ok( notes.some( n => n.kind === "hunt" && /keeps getting stuck: moving the hunt to/.test( n.words ) ) );
		// Far from here, so the new hunt starts with the walk there (which the
		// scripted character cannot finish).
		assert.ok( notes.some( n => n.kind === "task" && /walk to the hunting area started/.test( n.words ) ) );
		assert.ok( notes.some( n => n.words.includes( "moving the hunt to (7143, 1513)" ) ) );
		assert.ok( !notes.some( n => /choose another centre/.test( n.words ) ) );
		runtime.cancelTask( "test over" );
	} finally {
		globalThis.fetch = realFetch;
		mock.timers.reset();
	}
});

test("A target the character neither moves to nor hurts is attacked again at once, then left", () => {
	// Owner, 2026-11-28: standing still without attacking must be seen and handled at once; the hunt waited
	// 45 s on a target no shot reached.
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime, commands, notes } = scriptedCharacter();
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
			hp: 80,
			maxHp: 80,
			pos: { x, y: 1510, dungeon: false },
			search: `m${gid}`,
			raw: {}
		});
		const near = monster( 5, 6560 ), next = monster( 6, 6570 );
		(client as unknown as Record<string, unknown>).tracked = () => [ near, next ];
		const inner = runtime as unknown as {
			hunt: { target: number; skipped: Set<number>; };
			huntTick( h: object ): void;
		};
		const run = ( ms: number, hit = false ) => {
			for ( let t = 0; t < ms; t += TICK_MS ) {
				mock.timers.tick( TICK_MS );
				if ( hit && t % 1500 === 0 ) near.hp--;
				inner.huntTick( inner.hunt );
			}
		};
		const attacks = () => commands.filter( c => c.kind === "attack" ).length;
		// Every shot lands: the target is kept and nothing is called stuck.
		run( 12000, true );
		assert.equal( inner.hunt.target, 5 );
		assert.ok( !notes.some( n => n.kind === "stuck" ) );
		// The shots stop landing: the attack goes out again before the slow re-attack, then the target is left.
		const before = attacks();
		run( 3300 );
		assert.ok( attacks() > before );
		assert.equal( inner.hunt.target, 5 );
		run( 6000 );
		assert.ok( inner.hunt.skipped.has( 5 ) );
		assert.equal( inner.hunt.target, 6 );
		assert.ok( notes.some( n => n.kind === "stuck" && /No damage on M5/.test( n.words ) ) );
	} finally {
		mock.timers.reset();
	}
});

// An errand that fails `failures` times before it succeeds, run for a character holding `potions` HP herbs.
async function failingErrand( failures: number, potions: number ) {
	const { client, runtime, notes } = scriptedCharacter();
	const herb = { ...bagRow( 20, "ITEM_ETC_HP_POTION_01", 0 ), quantity: potions };
	client.gameplay.inventory = potions ? [ herb ] : [];
	let runs = 0;
	runtime.runTask(
		"an errand",
		async () => {
			if ( ++runs <= failures ) throw new Error( "stuck at a gate" );
			return "done";
		},
		false,
		PLAN
	);
	for ( let i = 0; i < 400 && runtime.task; i++ ) await new Promise( r => setTimeout( r, 20 ) );
	runtime.stopHunt( "test over" );
	return { runs, notes };
}

test("A failed errand is tried once more, with potions enough for the way", async () => {
	// Owner, 2026-11-28: a town trip stuck at a gate once left the hunt stopped and the character idle.
	const once = await failingErrand( 1, 50 );
	assert.equal( once.runs, 2 );
	assert.ok( once.notes.some( n => n.kind === "task" && /an errand: trying once more/.test( n.words ) ) );
	assert.ok( once.notes.some( n => n.kind === "task-done" ) );
	assert.ok( !once.notes.some( n => n.words.includes( "the hunt waits here" ) ) );
	const twice = await failingErrand( 2, 50 );
	assert.equal( twice.runs, 2, "no third try" );
	assert.ok( twice.notes.some( n => n.kind === "hunt-stopped" && n.words.includes( "the hunt waits here" ) ) );
});

test("A failed errand is not tried again short of potions", async () => {
	// A walk back without potions killed characters (playtest, 2026-11-27).
	const short = await failingErrand( 1, 5 );
	assert.equal( short.runs, 1 );
	assert.ok( short.notes.some( n => n.kind === "hunt-stopped" && n.words.includes( "the hunt waits here" ) ) );
});

test("A walk back that stops short is walked once more before the hunt gives up", async () => {
	const { client, runtime, notes } = scriptedCharacter();
	client.gameplay.inventory = [ { ...bagRow( 20, "ITEM_ETC_HP_POTION_01", 0 ), quantity: 50 } ];
	let walks = 0;
	Object.assign( runtime, {
		walkToArea: async () => ({ reached: ++walks > 1, attacked: false, at: { x: 0, y: 0, dungeon: false } })
	} );
	runtime.runTask( "an errand", async () => "done", false, PLAN );
	for ( let i = 0; i < 200 && runtime.task; i++ ) await new Promise( r => setTimeout( r, 20 ) );
	assert.equal( walks, 2 );
	assert.equal( runtime.hunting(), true );
	assert.ok( !notes.some( n => n.kind === "hunt-stopped" ) );
	runtime.stopHunt( "test over" );
});
