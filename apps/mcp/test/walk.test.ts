/*
===========================================================================

walk.test.ts - walking that arrives, and hunts that use the skills learned

The walk is driven against a scripted mover that behaves as the live one
does: a click ends a few units short of where it was aimed, and the pose
is published only when the click ends. The hunt's automatic rotation is
read from a scripted skill catalogue. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { HeadlessClient } from "../src/client";
import { fromWorld, toWorld, type WirePose } from "../src/geo";
import { npcOpen, walkTo, type NavQuery, newGround } from "../src/nav";
import { ChatGuard } from "../src/policy";
import { crossToward } from "../src/travel";
import { Runtime, type HuntPlan } from "../src/runtime";
import { holdFreshSkill, restBeforeNext, restingLine, selfHealTick } from "../src/runtime-control";
import { PLAN, scriptedCharacter } from "./reflex-fixture";

// A click carries the mover this share of the way, then it stops.
const CLICK_REACH = 0.8;
const CLICK_MS = 300;

/*
================
scriptedMover

A client whose own position jumps at the end of each click, CLICK_REACH
of the way to where the click aimed (or all of it when that is close).
================
*/
function scriptedMover( start: { x: number; y: number; }, clickMs = CLICK_MS ) {
	let at = { ...start }, moving = false, clicks = 0;
	const client = {
		entities: new Map(),
		gameplay: { moving: false } as { moving: boolean; },
		simTimeMs: 0,
		dead: false,
		isDead: () => client.dead,
		localEntity: () => ({ runSpeed: 50 }),
		localPosition() {
			return { point: { ...at, dungeon: false }, regionId: 0, height: 0, wire: fromWorld( at.x, at.y, 0 ) };
		},
		travelState: () => ({ revision: 0, settled: true }),
		command( command: { kind: string; destination?: WirePose; } ) {
			if ( command.kind !== "move" || !command.destination || client.dead ) return 0;
			clicks++;
			const to = toWorld( command.destination.regionId, command.destination.x, command.destination.z );
			moving = true;
			client.gameplay.moving = true;
			setTimeout( () => {
				const dx = to.x - at.x, dy = to.y - at.y, left = Math.hypot( dx, dy );
				const share = left <= 3 ? 1 : CLICK_REACH;
				at = { x: at.x + dx * share, y: at.y + dy * share };
				moving = false;
				client.gameplay.moving = moving;
			}, clickMs );
			return clicks;
		}
	};
	return { client: client as unknown as HeadlessClient, clicks: () => clicks, die: () => (client.dead = true) };
}

/*
================
oneLegRoutes

A route service that answers every route with a straight leg to the goal.
================
*/
function oneLegRoutes() {
	let routes = 0;
	const nav = {
		available: () => true,
		async ask( request: { op: string; to?: { region: number; x: number; y: number; z: number; }; } ) {
			// No surface kept here (surface.ts): routes are asked as before.
			if ( request.op === "owner" ) return { id: 0, ok: false };
			if ( request.op === "height" ) return { id: 0, ok: true, height: 0 };
			routes++;
			return { id: 0, ok: true, status: "ready", points: [ request.to ] };
		}
	};
	return { nav: nav as unknown as NavQuery, routes: () => routes };
}

test("Clicks that stop short of their aim still walk the leg, with no replanning", async () => {
	const { client, clicks } = scriptedMover( { x: 6300, y: 1140 } );
	const { nav, routes } = oneLegRoutes();
	const result = await walkTo( client, nav, { x: 6250, y: 1140 }, 30000 );
	assert.equal( result.arrived, true );
	assert.ok( Math.abs( result.at.x - 6250 ) <= 2.5 );
	assert.equal( routes(), 1, "one plan: a short click is headway, not a stall" );
	assert.ok( clicks() >= 3, "the leg took several re-aimed clicks" );
});

/*
================
glider

A client that walks at speed units a second all the way to its click, as
the server's legs are followed (client.ts followServerWalks).
================
*/
function glider( start: { x: number; y: number; }, speed: number ) {
	let from = { ...start }, to = { ...start }, since = Date.now();
	const now = () => {
		const length = Math.hypot( to.x - from.x, to.y - from.y );
		const share = length ? Math.min( 1, (Date.now() - since) / 1000 * speed / length ) : 1;
		return { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share, done: share >= 1 };
	};
	const turns: { x: number; y: number; }[] = [];
	const client = {
		entities: new Map(),
		gameplay: {
			movementSpeed: speed * 10,
			get moving() {
				return !now().done;
			}
		},
		simTimeMs: 0,
		isDead: () => false,
		localEntity: () => ({ runSpeed: 50 }),
		localPosition() {
			const { x, y } = now();
			return { point: { x, y, dungeon: false }, regionId: 0, height: 0, wire: fromWorld( x, y, 0 ) };
		},
		travelState: () => ({ revision: 0, settled: true }),
		command( command: { kind: string; destination?: WirePose; } ) {
			if ( command.kind !== "move" || !command.destination ) return 0;
			const { x, y } = now();
			turns.push( { x, y } );
			from = { x, y };
			to = toWorld( command.destination.regionId, command.destination.x, command.destination.z );
			since = Date.now();
			return 1;
		}
	};
	return { client: client as unknown as HeadlessClient, turns };
}

test("A corner of the route is walked to before the next leg, and a fast walker is not kept waiting", async () => {
	// A mount's 15 units a second: 20 units to the corner, 20 on.
	const { client, turns } = glider( { x: 6300, y: 1140 }, 15 );
	const corner = fromWorld( 6280, 1140, 0 );
	const nav = {
		available: () => true,
		async ask( request: { op: string; to?: unknown; } ) {
			if ( request.op === "owner" ) return { id: 0, ok: false };
			if ( request.op === "height" ) return { id: 0, ok: true, height: 0 };
			return {
				id: 0,
				ok: true,
				status: "ready",
				points: [ { region: corner.regionId, x: corner.x, y: 0, z: corner.z }, request.to ]
			};
		}
	};
	const began = Date.now();
	const result = await walkTo( client, nav as unknown as NavQuery, { x: 6280, y: 1160 }, 30000 );
	const took = Date.now() - began;
	assert.equal( result.arrived, true );
	assert.equal( turns.length, 2 );
	const off = Math.hypot( turns[1]!.x - 6280, turns[1]!.y - 1140 );
	assert.ok( off <= 0.2, `turned ${off.toFixed( 2 )} units short of the corner` );
	assert.ok( took < 2667 + 350, `${took} ms for 40 units at 15 a second` );
});

test("A hunt without a skill list fights with the attack skills learned, strongest first", () => {
	const row = ( id: number, level: number, extra: Record<string, unknown> = {} ) => ({
		id,
		level,
		name: `S${id}`,
		group: 0,
		spCost: 1,
		cooldownMs: 0,
		trainable: true,
		targetRequired: true,
		...extra
	});
	const client = {
		gameplay: {
			skills: [ 1, 10, 20, 30, 50 ],
			skillCatalog: [
				row( 1, 1, { trainable: false } ),
				row( 10, 3 ),
				row( 20, 5, { passive: true } ),
				row( 30, 7 ),
				row( 40, 9 ),
				row( 50, 4, { targetRequired: false, targetSelf: true } )
			]
		},
		lastEventSeq: () => 0
	};
	const rt = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: null,
		character: "Tester"
	} );
	const plan = { skills: [] as number[] } as unknown as HuntPlan;
	assert.deepEqual( rt.attackSkills( plan ), [ 30, 10 ] );
	assert.deepEqual( rt.attackSkills( { ...plan, skills: [ 10 ] } ), [ 10 ] );
	// A newly learned skill joins the rotation.
	client.gameplay.skills.push( 40 );
	assert.deepEqual( rt.attackSkills( plan ), [ 40, 30, 10 ] );
	// A heal or a resurrection cast at someone is no attack (playtest, 2026-11-30: a Force hunt
	// cast its resurrection at monsters).
	client.gameplay.skillCatalog.push(
		row( 60, 8, { name: "SKILL_CH_WATER_RESURRECTION_A_01" } ),
		row( 70, 8, { name: "SKILL_CH_WATER_HEAL_A_01" } )
	);
	client.gameplay.skills.push( 60, 70 );
	assert.deepEqual( rt.attackSkills( plan ), [ 40, 30, 10 ] );
});

test("A learned self heal is cast at low HP, before the potions", () => {
	const pressed: number[] = [];
	let hp = 900;
	const client = {
		gameplay: {
			skills: [ 5 ],
			skillCatalog: [
				{ id: 5, level: 3, name: "SKILL_CH_WATER_SELFHEAL_A_01", group: 0, trainable: true, targetSelf: true }
			],
			skillCooldowns: []
		},
		simTimeMs: 0,
		localVitals: () => ({ hp, maxHp: 1000, mp: 500 }),
		note: () => undefined,
		lastEventSeq: () => 0
	};
	const rt = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: null,
		character: "Tester"
	} );
	(rt as unknown as { pressSkill: ( id: number ) => void; }).pressSkill = id => pressed.push( id );
	assert.equal( selfHealTick( rt ), false, "HP is fine" );
	hp = 400;
	assert.equal( selfHealTick( rt ), true );
	assert.deepEqual( pressed, [ 5 ] );
});

test("Leaving town short of potions buys first, unless the purse is empty", () => {
	const gameplay: { inventory: unknown[]; progression?: { gold: number; }; } = { inventory: [] };
	const client = { gameplay, lastEventSeq: () => 0 };
	const rt = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: null,
		character: "Tester"
	} );
	// Progression not loaded yet: an unknown purse still tries.
	assert.equal( rt.leaveTownStock()?.item, "hp-potion" );
	gameplay.progression = { gold: 0 };
	assert.equal( rt.leaveTownStock(), null, "no gold: no walk to the Herbalist" );
	gameplay.progression = { gold: 500 };
	assert.deepEqual( rt.leaveTownStock(), { npc: "Herbalist", item: "hp-potion", quantity: 20 } );
	gameplay.inventory = [ { slot: 13, codename: "ITEM_ETC_HP_POTION_01", quantity: 9 } ];
	assert.equal( rt.leaveTownStock(), null, "enough potions: nothing to buy" );
});

test("A cancelled walk stops at its next leg, and a walk closes an open NPC first", async () => {
	const { client, clicks } = scriptedMover( { x: 6300, y: 1140 } );
	const { nav } = oneLegRoutes();
	let cancelled = false;
	setTimeout( () => (cancelled = true), 10 );
	const stopped = await walkTo( client, nav, { x: 6100, y: 1140 }, 30000, () => cancelled );
	assert.equal( stopped.arrived, false );
	assert.equal( stopped.note, "cancelled" );
	assert.ok( clicks() <= 2, "no more clicks once cancelled" );
	// A shop still open: the walk closes it before it sets off.
	const sent: string[] = [];
	const shopper = client as unknown as {
		gameplay: Record<string, unknown>;
		command: ( c: { kind: string; } ) => number;
		sleepUntil: ( p: () => boolean, ms: number ) => Promise<boolean>;
	};
	shopper.gameplay.shop = { npc: 7 };
	const move = shopper.command.bind( shopper );
	shopper.command = c => {
		sent.push( c.kind );
		if ( c.kind === "npc-close" ) shopper.gameplay.shop = undefined;
		return move( c );
	};
	shopper.sleepUntil = async p => p();
	await walkTo( client, nav, { x: 6290, y: 1140 }, 30000 );
	assert.equal( sent[0], "npc-close" );
	assert.ok( sent.includes( "move" ) );
});

test("A shop that was left is no open one, though the client keeps its goods", () => {
	// Live, 2026-12-04: after npc-close the shop stayed, the conversation read closed and the target was gone.
	const at = ( phase: string | undefined, target: number, shop: object | undefined = { npc: 7 } ) =>
		npcOpen( { gameplay: { npcConversation: phase && { phase }, target, shop } } as never );
	assert.equal( at( "menu", 7 ), true );
	assert.equal( at( "closed", 7 ), true, "the close is not answered yet" );
	assert.equal( at( "closed", 0 ), false );
	assert.equal( at( "closed", 12 ), false, "fighting since" );
	assert.equal( at( "menu", 7, undefined ), true );
	assert.equal( at( undefined, 0 ), true, "no word of the conversation: the shop alone tells" );
});

test("A walk without the route service stops once cancelled", async () => {
	const { client, clicks } = scriptedMover( { x: 6300, y: 1140 } );
	let cancelled = false;
	setTimeout( () => (cancelled = true), 10 );
	const stopped = await walkTo( client, null, { x: 6100, y: 1140 }, 30000, () => cancelled );
	assert.equal( stopped.arrived, false );
	assert.equal( stopped.note, "cancelled" );
	assert.ok( clicks() <= 2, "no more clicks once cancelled" );
});

test("A hunt fights only with skills the worn weapon can use, else normal attacks", () => {
	const SWORD = 2, SPEAR = 4, ANY = 0xff;
	const row = ( id: number, level: number, kinds: [number, number] ) => ({
		id,
		level,
		name: `S${id}`,
		group: 0,
		spCost: 1,
		cooldownMs: 0,
		trainable: true,
		targetRequired: true,
		admit: { weaponKinds: kinds }
	});
	const notes: string[] = [];
	const gameplay = {
		skills: [ 10, 20, 30 ],
		skillCatalog: [ row( 10, 3, [ SWORD, 3 ] ), row( 20, 9, [ SPEAR, SPEAR ] ), row( 30, 5, [ ANY, ANY ] ) ],
		// The starter sword in the weapon socket (the weapon kind rides bits 11-15).
		inventory: [ { slot: 6, typeFlags: SWORD << 11, durability: 30, quantity: 1 } ]
	};
	const client = { gameplay, lastEventSeq: () => 0, note: ( _k: string, w: string ) => notes.push( w ) };
	const rt = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: null,
		character: "Tester"
	} );
	const plan = { skills: [] as number[] } as unknown as HuntPlan;
	assert.deepEqual( rt.attackSkills( plan ), [ 30, 10 ], "the spear skill is left out" );
	assert.deepEqual( rt.attackSkills( { ...plan, skills: [ 20 ] } ), [] );
	assert.match( notes.join( "\n" ), /Skipping skills that are not attacks .*: 20 \(fighting with normal attacks\)/ );
	// With a spear in hand the spear skill comes back.
	gameplay.inventory = [ { slot: 6, typeFlags: SPEAR << 11, durability: 30, quantity: 1 } ];
	assert.deepEqual( rt.attackSkills( plan ), [ 20, 30 ] );
	// An imbue (cast on oneself) named among the skills is not an attack.
	gameplay.skillCatalog.push( { ...row( 60, 5, [ ANY, ANY ] ), targetRequired: false } );
	gameplay.skills.push( 60 );
	assert.deepEqual( rt.attackSkills( { ...plan, skills: [ 60, 30 ] } ), [ 30 ] );
});

test("A dead character does not walk: the walk ends at once, or where it fell", async () => {
	const { client, clicks, die } = scriptedMover( { x: 6300, y: 1140 } );
	const { nav } = oneLegRoutes();
	setTimeout( die, 10 );
	const fell = await walkTo( client, nav, { x: 6000, y: 1140 }, 30000 );
	assert.equal( fell.arrived, false );
	assert.equal( fell.note, "dead" );
	assert.ok( clicks() <= 2, "no clicks after the death" );
	const after = clicks();
	const again = await walkTo( client, nav, { x: 6000, y: 1140 }, 30000 );
	assert.equal( again.note, "dead" );
	assert.equal( clicks(), after, "a walk asked while dead sends nothing" );
});

test("A hunt casts the learned level of a skill's line and never presses a skill twice in flight", () => {
	const PIERCE = 196;
	const row = ( id: number, level: number ) => ({
		id,
		level,
		name: `S${id}`,
		group: PIERCE,
		spCost: 1,
		cooldownMs: 4000,
		trainable: true,
		targetRequired: true
	});
	const sent: number[] = [];
	const gameplay = { skills: [ 701 ], skillCatalog: [ row( 41, 1 ), row( 701, 2 ) ], skillCooldowns: [] };
	const client = {
		gameplay,
		simTimeMs: 0,
		lastEventSeq: () => 0,
		note: () => 0,
		isDead: () => false,
		localVitals: () => ({ mp: 100 }),
		command: ( c: { skillId?: number; } ) => (c.skillId && sent.push( c.skillId ), 1)
	};
	const rt = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: null,
		character: "Tester"
	} );
	const plan = { skills: [ 41 ] } as unknown as HuntPlan;
	// Level 1 named in the plan, level 2 learned: the hunt casts level 2.
	assert.deepEqual( rt.attackSkills( plan ), [ 701 ] );
	gameplay.skills = [ 41, 701 ];
	assert.deepEqual( rt.attackSkills( plan ), [ 701 ], "both levels listed: the higher one, once" );
	// A press holds the skill until the server answers.
	const inner = rt as unknown as {
		pressSkill( id: number, gid?: number ): void;
		skillRefused( now: number, code: number ): void;
		skillRefusals: Map<number, number>;
	};
	assert.equal( rt.readySkill( [ 701 ] ), 701 );
	inner.pressSkill( 701, 5 );
	assert.deepEqual( sent, [ 701 ] );
	assert.equal( rt.readySkill( [ 701 ] ), undefined, "pressed and unanswered: not pressed again" );
	// Refused for another reason (out of reach): free to press again.
	inner.skillRefused( Date.now(), 16 );
	assert.equal( rt.readySkill( [ 701 ] ), 701 );
	// Refused as early (cooldown): held a moment, and not a step towards a rest.
	inner.skillRefusals.clear();
	inner.pressSkill( 701, 5 );
	inner.skillRefused( Date.now(), 5 );
	inner.skillRefused( Date.now(), 5 );
	assert.equal( rt.readySkill( [ 701 ] ), undefined );
	assert.equal( inner.skillRefusals.size, 0, "cooldown refusals do not count towards a rest" );
});

test("A walk to a spot an NPC stands on arrives beside it", async () => {
	const { client, clicks } = scriptedMover( { x: 6617, y: 1103 } );
	const npc = fromWorld( 6613, 1103, 0 );
	(client.entities as Map<number, unknown>).set( 9, { gid: 9, tidWord: 0x244, ...npc } );
	const { nav } = oneLegRoutes();
	const result = await walkTo( client, nav, { x: 6613, y: 1103 }, 30000 );
	assert.equal( result.arrived, true, result.note ?? "arrived" );
	assert.ok( Math.hypot( result.at.x - 6613, result.at.y - 1103 ) <= 6, "beside the NPC" );
	assert.ok( clicks() <= 6, `no clicking on and on: ${clicks()}` );
});

test("A click whose end is told late is no stall: one plan, no sidestep", async () => {
	const { client, clicks } = scriptedMover( { x: 6620, y: 1129 }, 6000 );
	const { nav, routes } = oneLegRoutes();
	const result = await walkTo( client, nav, { x: 6611, y: 1129 }, 40000 );
	assert.equal( result.arrived, true, result.note ?? "arrived" );
	assert.equal( routes(), 1 );
	assert.ok( clicks() <= 3, "re-aimed once or twice, no sidestep: " + clicks() );
});

test("A spot beside an NPC is taken on the walker's side", async () => {
	const { client } = scriptedMover( { x: 6613, y: 1112 } );
	const npc = fromWorld( 6613, 1103, 0 );
	(client.entities as Map<number, unknown>).set( 9, { gid: 9, tidWord: 0x244, ...npc } );
	const { nav } = oneLegRoutes();
	const result = await walkTo( client, nav, { x: 6613, y: 1103 }, 30000 );
	assert.equal( result.arrived, true, result.note ?? "arrived" );
	assert.ok( result.at.y > 1104, "north of the NPC, where it came from: " + result.at.y.toFixed( 1 ) );
});

test("A spot with no route is stepped off, then the walk goes on", async () => {
	const { client, clicks } = scriptedMover( { x: 6300, y: 1140 } );
	let asked = 0;
	const nav = {
		available: () => true,
		async ask( request: { op: string; to?: { region: number; x: number; y: number; z: number; }; } ) {
			// No surface kept here (surface.ts): routes are asked as before.
			if ( request.op === "owner" ) return { id: 0, ok: false };
			if ( request.op === "height" ) return { id: 0, ok: true, height: 0 };
			// Walls all round: no step reaches the ground beside it.
			if ( request.op === "clip" ) return { id: 0, ok: true, clear: false };
			if ( asked++ === 0 ) return { id: 0, ok: false, status: "blocked" };
			return { id: 0, ok: true, status: "ready", points: [ request.to ] };
		}
	} as unknown as NavQuery;
	const result = await walkTo( client, nav, { x: 6270, y: 1140 }, 30000 );
	assert.equal( result.arrived, true );
	assert.equal( asked, 2 );
	assert.ok( clicks() >= 2, "one click off the spot, then the walk" );
});

test("A walker in a pocket no route leaves goes out by ground a step reaches", async () => {
	// sro-94, 2026-12-01: by Hotan's fortress walls every route from (-125, 772) read blocked, while routes went
	// from open ground 6 units south-west, the pocket's one open side.
	const start = { x: 6300, y: 1140 };
	const { client } = scriptedMover( start );
	const aims: { x: number; y: number; }[] = [];
	const command = client.command.bind( client );
	client.command = (c => {
		const destination = (c as { destination?: WirePose; }).destination;
		if ( destination ) aims.push( toWorld( destination.regionId, destination.x, destination.z ) );
		return command( c );
	}) as typeof client.command;
	type Pose = { region: number; x: number; y: number; z: number; };
	const nav = {
		available: () => true,
		async ask( request: { op: string; from?: Pose; to?: Pose; } ) {
			// No surface kept here (surface.ts): routes are asked as before.
			if ( request.op === "owner" ) return { id: 0, ok: false };
			if ( request.op === "height" ) return { id: 0, ok: true, height: 0 };
			const from = toWorld( request.from!.region, request.from!.x, request.from!.z );
			const to = toWorld( request.to!.region, request.to!.x, request.to!.z );
			if ( request.op === "clip" ) return { id: 0, ok: true, clear: to.x < start.x - 1 && to.y < start.y - 1 };
			if ( Math.hypot( from.x - start.x, from.y - start.y ) < 1 ) return { id: 0, ok: false, status: "blocked" };
			return { id: 0, ok: true, status: "ready", points: [ request.to ] };
		}
	} as unknown as NavQuery;
	const result = await walkTo( client, nav, { x: 6340, y: 1140 }, 30000 );
	assert.equal( result.arrived, true, result.note ?? "arrived" );
	const out = aims[0]!;
	assert.ok( Math.hypot( out.x - (start.x - 4.24), out.y - (start.y - 4.24) ) < 0.5, JSON.stringify( out ) );
});

test("A walk round by a landmark that is shut sets the landmark aside; one out of time does not", async () => {
	// sro-94, 2026-12-01: the walk round by Hotan's fortress gate stuck seven times, planned the same each time.
	const mark = { id: 151, codename: "GATE_KT_FORT_GATE2", ref: 1, zoneSymbol: "", arrival: { x: 6250, y: 1140 } };
	const run = async ( walkMs: number ) => {
		const { client } = scriptedMover( { x: 6300, y: 1140 } );
		const aside: unknown[] = [], notes: string[] = [];
		Object.assign( client, {
			journeys: {
				plan: async () => ({ walk: 50, round: mark }),
				setAside: ( way: unknown ) => aside.push( way ),
				holdRound: () => undefined,
				dropRound: () => undefined
			},
			note: ( kind: string, words: string ) => notes.push( `${kind}: ${words}` ),
			sleepUntil: async ( predicate: () => boolean, ms: number ) => {
				for ( let waited = 0; waited < ms && !predicate(); waited += 5 ) {
					await new Promise( resolve => setTimeout( resolve, 5 ) );
				}
				return predicate();
			}
		} );
		const nav = {
			available: () => true,
			async ask( request: { op: string; } ) {
				// No surface kept here (surface.ts): routes are asked as before.
				if ( request.op === "owner" ) return { id: 0, ok: false };
				if ( request.op === "height" ) return { id: 0, ok: true, height: 0 };
				return request.op === "clip" ?
					{ id: 0, ok: true, clear: false } :
					{ id: 0, ok: false, status: "blocked" };
			}
		} as unknown as NavQuery;
		const why = await crossToward( client, nav, { x: 5000, y: 1140, dungeon: false }, walkMs );
		return { why, aside, notes };
	};
	const shut = await run( 30000 );
	assert.match( shut.why ?? "", /walking round by GATE_KT_FORT_GATE2/ );
	assert.equal( shut.aside.length, 1 );
	assert.ok(
		shut.notes.some( n => /^route: GATE_KT_FORT_GATE2 left out of the way plans for 60 minutes/.test( n ) )
	);
	const late = await run( 1 );
	assert.equal( late.aside.length, 0, "a walk out of time goes on the same way" );
});

test("A walk to and fro finds no new ground; one that goes on does", () => {
	// Play, 2026-11-29: out of Hotan a walk went to and fro for five minutes.
	const ground = { seen: new Set<string>(), at: 0 };
	newGround( ground, { x: 58, y: 21 }, 1000 );
	newGround( ground, { x: 15, y: 132 }, 20000 );
	assert.equal( newGround( ground, { x: 58, y: 21 }, 90000 ), 20000 );
	assert.equal( newGround( ground, { x: 15, y: 132 }, 150000 ), 20000 );
	assert.equal( newGround( ground, { x: -205, y: 0 }, 160000 ), 160000 );
});

test("A walk the planner calls blocked from the walker's height is asked again from the ground", async () => {
	const { client } = scriptedMover( { x: 6300, y: 1140 } );
	const asked: number[] = [];
	const nav = {
		available: () => true,
		async ask( request: { op: string; from?: { y: number; }; to?: object; } ) {
			// No surface kept here (surface.ts): routes are asked as before.
			if ( request.op === "owner" ) return { id: 0, ok: false };
			if ( request.op === "height" ) return { id: 0, ok: true, height: 5 };
			asked.push( request.from!.y );
			return request.from!.y === 5 ?
				{ id: 0, ok: true, status: "ready", points: [ request.to ] } :
				{ id: 0, ok: false, status: "blocked" };
		}
	};
	const result = await walkTo( client, nav as unknown as NavQuery, { x: 6250, y: 1140 }, 30000 );
	assert.equal( result.arrived, true );
	assert.deepEqual( asked, [ 0, 5 ] );
});

test("A walker on a deck well above the ground is not sent a route from the ground below it", async () => {
	// sro-62, 2026-12-01: an archer on a flat 166 over the ground, and a nuker on a deck 6 over it, got routes from the
	// ground below, and every click toward them stayed on the deck.
	const { client } = scriptedMover( { x: 6300, y: 1140 } );
	const routesFrom: number[] = [];
	const nav = {
		available: () => true,
		async ask( request: { op: string; from?: { y: number; }; to?: object; } ) {
			// No surface kept here (surface.ts): routes are asked as before.
			if ( request.op === "owner" ) return { id: 0, ok: false };
			if ( request.op === "height" ) return { id: 0, ok: true, height: -10 };
			if ( request.op === "clip" ) return { id: 0, ok: true, clear: false };
			routesFrom.push( request.from!.y );
			return request.from!.y === -10 ?
				{ id: 0, ok: true, status: "ready", points: [ request.to ] } :
				{ id: 0, ok: false, status: "blocked" };
		}
	};
	const result = await walkTo( client, nav as unknown as NavQuery, { x: 6250, y: 1140 }, 30000 );
	assert.equal( result.arrived, false );
	assert.ok( !routesFrom.includes( -10 ), "no route from beneath the deck" );
});

test("A walker where the map has no ground walks to the nearest ground with a route first", async () => {
	// Playtest, 2026-11-30: an archer 45 units from its hunt's centre stood on no walkable ground.
	const start = { x: 6300, y: 1140 };
	const { client } = scriptedMover( start );
	const off = ( p: { region: number; x: number; z: number; } ) => {
		const w = toWorld( p.region, p.x, p.z );
		return Math.hypot( w.x - start.x, w.y - start.y );
	};
	const routes: number[] = [];
	const nav = {
		available: () => true,
		async ask(
			request: {
				op: string;
				at?: { region: number; x: number; z: number; };
				from?: { region: number; x: number; y: number; z: number; };
				to?: object;
			}
		) {
			// No surface kept here (surface.ts): routes are asked as before.
			if ( request.op === "owner" ) return { id: 0, ok: false };
			if ( request.op === "height" ) {
				return request.at && off( request.at ) < 3 ?
					{ id: 0, ok: false, error: "no walkable ground there" } :
					{ id: 0, ok: true, height: 4 };
			}
			const from = request.from!;
			routes.push( Math.round( off( from ) ) );
			return off( from ) < 3 ?
				{ id: 0, ok: false, status: "blocked" } :
				{ id: 0, ok: true, status: "ready", points: [ request.to ] };
		}
	};
	const result = await walkTo( client, nav as unknown as NavQuery, { x: 6250, y: 1140 }, 30000 );
	assert.equal( result.arrived, true );
	assert.deepEqual( routes.slice( 0, 2 ), [ 0, 6 ], "the walker's spot, then ground 6 units off" );
});

test("A level just learned that the server refuses as not learned is held a moment, benched on the third", () => {
	// Playtest, 2026-11-30: a new level of the best attack was benched until the next skill was learned.
	const rt = {
		client: { gameplay: { skills: [ 5 ] } },
		pressHeldUntil: new Map<number, number>()
	} as unknown as Runtime;
	assert.equal( holdFreshSkill( rt, 5, 1000 ), true );
	assert.equal( (rt as unknown as { pressHeldUntil: Map<number, number>; }).pressHeldUntil.get( 5 ), 4000 );
	assert.equal( holdFreshSkill( rt, 5, 2000 ), true );
	assert.equal( holdFreshSkill( rt, 5, 3000 ), false, "refused three times: benched" );
	assert.equal( holdFreshSkill( rt, 9, 3000 ), false, "a skill the client does not list is benched at once" );
});

test("A full-INT character with no target rests from under half HP to three quarters; others do not", () => {
	// Playtest, 2026-11-30: an INT nuker took a new target at 25% HP and died in a second.
	let hp = 300, stats = "int", level = 40;
	const notes: string[] = [];
	const rt = {
		client: {
			localVitals: () => ({ hp, maxHp: 1000 }),
			note: ( _: string, words: string ) => notes.push( words ),
			kills: 5,
			gameplay: {
				progression: {
					get level() {
						return level;
					}
				}
			}
		},
		deps: { store: { loadRecord: () => ({ key: "custom", masteries: [ 273 ], stats }) }, character: "Tester" },
		underAttack: () => false
	} as unknown as Runtime;
	const h = { target: 0, killsAtStart: 0 } as unknown as Parameters<typeof restBeforeNext>[1];
	assert.equal( restBeforeNext( rt, h, 1000 ), true );
	assert.match( notes[0]!, /resting to 75%/ );
	hp = 600;
	assert.equal( restBeforeNext( rt, h, 2000 ), true, "still under three quarters" );
	hp = 800;
	assert.equal( restBeforeNext( rt, h, 3000 ), false );
	hp = 300;
	stats = "str";
	assert.equal( restBeforeNext( rt, h, 4000 ), false, "a STR build fights on" );
	stats = "hybrid";
	assert.equal( restBeforeNext( rt, h, 5000 ), false, "a hybrid under level 50 too" );
	level = 51;
	assert.equal( restBeforeNext( rt, h, 6000 ), true, "from level 50 a hybrid rests" );
	hp = 800;
	restBeforeNext( rt, h, 7000 );
});

test("Every build rests to three quarters before a hunt's first kill when under 70% HP", () => {
	// Playtest, 2026-11-30: a level-51 hybrid started a hunt at 65% HP and died to its first monster.
	let hp = 650;
	const rt = {
		client: {
			localVitals: () => ({ hp, maxHp: 1000 }),
			note: () => {},
			kills: 3,
			gameplay: { progression: { level: 30 } }
		},
		deps: {
			store: { loadRecord: () => ({ key: "custom", masteries: [ 273 ], stats: "str" }) },
			character: "Tester"
		},
		underAttack: () => false
	} as unknown as Runtime;
	const fresh = { target: 0, killsAtStart: 3 } as unknown as Parameters<typeof restBeforeNext>[1];
	assert.equal( restBeforeNext( rt, fresh, 1000 ), true );
	hp = 760;
	assert.equal( restBeforeNext( rt, fresh, 2000 ), false, "rested" );
	hp = 650;
	const going = { target: 0, killsAtStart: 0 } as unknown as Parameters<typeof restBeforeNext>[1];
	assert.equal( restBeforeNext( rt, going, 3000 ), false, "after the first kill a STR build fights on" );
});

test("With a bow worn, the bow's own attacks go first, then the element's nukes", () => {
	// sro-94, 2026-11-30: a level-79 INT archer made 1.95M EXP a minute bow-first, 1.57M nukes-first.
	const BOW = 0x2c | 6 << 7 | 6 << 11;
	const row = ( id: number, level: number, name: string ) => ({
		id,
		level,
		name,
		group: 0,
		spCost: 1,
		cooldownMs: 0,
		trainable: true,
		targetRequired: true
	});
	const client = {
		gameplay: {
			skills: [ 1, 2, 3 ],
			skillCatalog: [
				row( 1, 12, "SKILL_CH_FIRE_GIGONGSUL_C_09" ),
				row( 2, 9, "SKILL_CH_BOW_CHAIN_C_09" ),
				row( 3, 10, "SKILL_CH_BOW_POWER_B_09" )
			],
			inventory: [ { slot: 6, typeFlags: BOW, quantity: 1, codename: "ITEM_CH_BOW_10_C_RARE" } ]
		},
		lastEventSeq: () => 0
	};
	const rt = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: null,
		character: "Tester"
	} );
	assert.deepEqual( rt.attackSkills( { skills: [] as number[] } as unknown as HuntPlan ), [ 3, 2, 1 ] );
});

test("Resting with plenty of HP potions drinks them up to three quarters; with few it waits", () => {
	// Playtest, 2026-11-30: a rest waited 45 s on regeneration with 3,000 potions in the bag.
	let held = 3000;
	const rt = {
		client: {
			localVitals: () => ({ hp: 400, maxHp: 1000 }),
			note: () => {},
			kills: 3,
			gameplay: {
				progression: { level: 30 },
				get inventory() {
					return [ { slot: 13, codename: "ITEM_ETC_HP_POTION_05", quantity: held } ];
				}
			}
		},
		deps: {
			store: { loadRecord: () => ({ key: "custom", masteries: [ 273 ], stats: "int" }) },
			character: "Tester"
		},
		underAttack: () => false
	} as unknown as Runtime;
	assert.equal( restingLine( rt ), 0, "not resting" );
	assert.equal( restBeforeNext( rt, { target: 0, killsAtStart: 0 } as never, 1000 ), true );
	assert.equal( restingLine( rt ), 75 );
	held = 10;
	assert.equal( restingLine( rt ), 0, "few potions: they are kept" );
});

test("After a fight on the way, the walk on waits for HP to come back", () => {
	// sro-94, 2026-12-01: clear of a pack at 9% HP, an archer walked straight back into it and died.
	const { client, runtime, notes } = scriptedCharacter();
	let hp = 300;
	(client as unknown as Record<string, unknown>).localVitals = () => ({ hp, maxHp: 1000 });
	const inner = runtime as unknown as {
		startDefence( plan: HuntPlan ): void;
		hunt: { idleSince: number; } | null;
		patrolTick( h: object, here: object, height: number, now: number ): void;
	};
	(runtime as unknown as { hitAt: number; }).hitAt = Date.now();
	(client as unknown as Record<string, unknown>).tracked = () => [];
	const far = { ...PLAN, center: { x: 7000, y: 1500, dungeon: false } };
	inner.startDefence( far );
	inner.hunt!.idleSince = Date.now() - 10000;
	inner.patrolTick( inner.hunt!, { x: 6540, y: 1510, dungeon: false }, 0, Date.now() );
	assert.ok( notes.some( n => /HP at 30%: recovering to 70% before walking on/.test( n.words ) ) );
	// Play, 2026-12-03: at 51%, over the rule's 50%, it stood 100 s with 4,600 potions in the bag.
	const bag = client.gameplay.inventory;
	assert.equal( restingLine( runtime ), 0, "no potions held" );
	client.gameplay.inventory = [ { slot: 13, codename: "ITEM_ETC_HP_POTION_05", quantity: 200 } ];
	assert.equal( restingLine( runtime ), 70, "potions are drunk for it" );
	client.gameplay.inventory = bag;
	assert.equal( runtime.task, null, "no walk yet" );
	hp = 800;
	inner.patrolTick( inner.hunt!, { x: 6540, y: 1510, dungeon: false }, 0, Date.now() );
	const task = runtime.task as { name: string; } | null;
	assert.match( task?.name ?? "", /walk to the hunting area/ );
	runtime.stop();
});

test("A pinned plan struck three times on the way by its own target species hunts where it stands", () => {
	// sro-94, 2026-12-01: a pinned archer walked 45 minutes through its own plan's species to reach the centre.
	const { client, runtime, notes, state } = scriptedCharacter();
	(client.gameplay as Record<string, unknown>).progression = { level: 80 };
	const monster = ( search: string ) => ({
		gid: 7,
		kind: "monster",
		level: 79,
		hp: 100,
		search,
		pos: { x: 6545, y: 1512, dungeon: false },
		raw: {}
	});
	let striking = monster( "niya shaman" );
	(client as unknown as Record<string, unknown>).tracked = () => [ striking ];
	(runtime as unknown as Record<string, unknown>).attackers = () => new Set( [ 7 ] );
	const inner = runtime as unknown as { startDefence( plan: HuntPlan ): void; hunt: { plan: HuntPlan; } | null; };
	const pinned = { ...PLAN, stay: true, targets: [ "Shaman" ], center: { x: 7000, y: 1500, dungeon: false } };
	striking = monster( "niya royal guard" );
	for ( const x of [ 6340, 6540, 6740 ] ) {
		state.at = { x, y: 1510 };
		inner.startDefence( pinned );
	}
	assert.ok( !notes.some( n => /hunting here/.test( n.words ) ), "another species: the pin holds" );
	striking = monster( "niya shaman" );
	for ( const x of [ 6340, 6540, 6740 ] ) {
		state.at = { x, y: 1510 };
		inner.startDefence( pinned );
	}
	assert.ok( notes.some( n => /struck 3 times on the way .*hunting here/.test( n.words ) ) );
	assert.deepEqual( [ inner.hunt?.plan.center.x, inner.hunt?.plan.stay ], [ 6740, true ] );
	runtime.stop();
});
