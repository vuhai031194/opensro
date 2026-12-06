/*
===========================================================================

shop-gate.test.ts - no potion lost to a busy bag, no shop for a co-operator

MoonLight, 2026-12-06: the AI entered with its control key while the
player's own window played the character, so it followed that window. Its
Item Mall and shop opens were answered to the window, never to the AI; the
client's item lane waited on them and refused every potion, while the notes
said "Drank" - five deaths. A use the lane would refuse is now held back and
said once, a co-operator opens no shop or mall and says why, and no routine
mall visit starts in a fight. Driven with a scripted client and runtime.
No game server needed.

===========================================================================
*/
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { openShop } from "../src/actions";
import type { HeadlessClient } from "../src/client";
import type { Ctx, ToolResult } from "../src/context";
import { openMall } from "../src/mall";
import { ChatGuard } from "../src/policy";
import { Runtime } from "../src/runtime";
import { cooperatorText, midFight } from "../src/shop-gate";
import { registerMallTools } from "../src/tools-mall";
import { registerTownTools } from "../src/tools-town";

const HP_POTION = "ITEM_ETC_HP_POTION_01", MP_POTION = "ITEM_ETC_MP_POTION_01";
const OWN_WINDOW = /^Your own game window is playing this character, so shops and the Item Mall answer it, not the AI/;
const TICK_MS = 300;

/*
================
character

A character at 30% HP with HP and MP potions, its bag lane as the test
sets it, playing alone or as a co-operator.
================
*/
function character( role: "alone" | "cooperator" = "alone" ) {
	const commands: { kind: string; slot?: number; }[] = [];
	const notes: { kind: string; words: string; }[] = [];
	const vitals = { hp: 300, maxHp: 1000, mp: 1000, maxMp: 1000 };
	const gameplay = {
		inventory: [
			{ slot: 13, codename: HP_POTION, quantity: 50, refObjId: 1 },
			{ slot: 14, codename: MP_POTION, quantity: 50, refObjId: 2 }
		],
		inventoryPending: false,
		itemUseBusy: false as boolean | undefined,
		revision: undefined as number | undefined,
		casts: [] as { caster: number; target: number; }[],
		cosRecords: [],
		itemCooldowns: [],
		abnormalRecords: []
	};
	const client = {
		gameplay,
		session: {
			phase: "world",
			keySession: "control" as "control" | "view" | undefined,
			mirror: { role, paused: false, status: "" }
		},
		simTimeMs: 1000,
		heldByPlayer: false,
		inWorld: () => true,
		isDead: () => false,
		localGid: () => 1,
		localVitals: () => vitals,
		localPosition: () => ({ point: { x: 100, y: 100, dungeon: false }, regionId: 0, height: 0 }),
		tracked: () => [],
		eventsSince: () => [],
		lastEventSeq: () => 0,
		travelState: () => ({ revision: 1, settled: true }),
		note: ( kind: string, words: string ) => notes.push( { kind, words } ),
		command: ( c: { kind: string; slot?: number; } ) => commands.push( c ),
		// Nothing the test does not script ever answers.
		sleepUntil: async ( done: () => boolean ) => done()
	};
	const rt = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: null,
		character: "Tester"
	} );
	rt.potion = { enabled: true, hpBelow: 50, mpBelow: 30 };
	const uses = () => commands.filter( c => c.kind === "item-use" ).map( c => c.slot );
	const drank = () => notes.filter( n => n.words.startsWith( "Drank" ) ).length;
	return { client, rt, gameplay, vitals, commands, notes, uses, drank };
}

test("A potion the bag's lane would refuse is not sent, not noted as drunk, and said once", () => {
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { rt, gameplay, notes, uses, drank } = character();
		gameplay.inventoryPending = true;
		gameplay.itemUseBusy = true;
		for ( let t = 0; t < 10; t++ ) {
			rt.drinkPotions();
			mock.timers.tick( TICK_MS );
		}
		assert.deepEqual( uses(), [], "nothing reaches a lane that would drop it" );
		assert.equal( drank(), 0, "no Drank for a potion not taken" );
		const told = notes.filter( n => n.words.startsWith( "Could not drink" ) );
		assert.equal( told.length, 1, "the wait is said once" );
		assert.match( told[0]!.words, /the bag has waited [23] s/ );
		// The lane frees: the very next tick drinks, and says so.
		gameplay.inventoryPending = false;
		gameplay.itemUseBusy = false;
		rt.drinkPotions();
		assert.deepEqual( uses(), [ 13 ] );
		assert.equal( drank(), 1 );
	} finally {
		mock.timers.reset();
	}
});

test("A shop's or the mall's catalogue read still out holds no potion", () => {
	const { rt, gameplay, uses, drank } = character();
	// The whole bag waits on the read; the item lane does not.
	gameplay.inventoryPending = true;
	gameplay.itemUseBusy = false;
	rt.drinkPotions();
	assert.deepEqual( uses(), [ 13 ] );
	assert.equal( drank(), 1 );
});

test("A second use under the same publication waits for the next one", () => {
	const { rt, gameplay, vitals, uses, drank } = character();
	vitals.mp = 100;
	gameplay.revision = 5;
	rt.drinkPotions();
	assert.deepEqual( uses(), [ 13 ], "the MP potion would meet the HP potion's lane" );
	assert.equal( drank(), 1 );
	assert.equal( rt.useItem( 14, false, "mp" ), false );
	gameplay.revision = 6;
	rt.drinkPotions();
	assert.deepEqual( uses(), [ 13, 14 ], "the next publication lets it go" );
});

test("A co-operator opens no shop or Item Mall and says why in plain words", async () => {
	const { client, rt, commands, notes } = character( "cooperator" );
	const c = client as unknown as HeadlessClient;
	await assert.rejects( openMall( c ), { message: OWN_WINDOW } );
	await assert.rejects( openShop( c ), { message: OWN_WINDOW } );
	assert.equal( rt.mallUsable(), false );
	await rt.ensureStock();
	await rt.ensureStock();
	assert.match( await rt.mallSupplies( [ "ITEM_MALL_HP_SUPERSET_820_BAG" ] ), OWN_WINDOW );
	await assert.rejects( rt.restockTrip( "Herbalist", "hp-potion", 20 ), { message: OWN_WINDOW } );
	await assert.rejects( rt.repairErrand( "Blacksmith" ), { message: OWN_WINDOW } );
	assert.deepEqual( commands, [], "nothing was asked of a mall or shop" );
	const alerts = notes.filter( n => n.kind === "alert" );
	assert.equal( alerts.length, 1, "said once" );
	assert.match( alerts[0]!.words, OWN_WINDOW );
	// Signed in to the account beside a control key, the words name the key.
	client.session.keySession = undefined;
	assert.match( cooperatorText( client ), /^A session with this character's control key is playing it/ );
	// Playing alone again, the mall may be asked.
	client.session.mirror.role = "alone";
	assert.equal( rt.mallUsable(), true );
});

test("sro_shop_open, sro_mall, sro_restock and sro_repair answer a co-operator with the cause", async () => {
	const { client, rt, commands } = character( "cooperator" );
	const tools = new Map<string, ( args: unknown ) => Promise<ToolResult>>();
	const server = {
		registerTool: ( name: string, _meta: unknown, run: ( args: unknown ) => Promise<ToolResult> ) =>
			tools.set( name, run )
	};
	const ctx = { server, session: { client, runtime: rt }, nav: null } as unknown as Ctx;
	registerTownTools( ctx );
	registerMallTools( ctx );
	const calls: [string, unknown][] = [
		[ "sro_shop_open", {} ],
		[ "sro_mall", { action: "list", quantity: 1, player_asked_alchemy: false } ],
		[ "sro_restock", { item: "hp-potion", quantity: 20, npc: "Herbalist" } ],
		[ "sro_repair", { npc: "Blacksmith" } ]
	];
	for ( const [name, args] of calls ) {
		const answer = await tools.get( name )!( args );
		assert.equal( answer.isError, true, name );
		assert.match( answer.content[0]!.text, OWN_WINDOW, name );
	}
	assert.equal( rt.task, null, "no errand started" );
	assert.deepEqual( commands, [] );
});

test("No routine mall visit starts in a fight; a lifeline purchase still may", async () => {
	const { rt, gameplay, commands } = character();
	// A monster's cast strikes the character: a fight with no target yet.
	gameplay.casts = [ { caster: 50, target: 1 } ];
	assert.equal( midFight( rt ), true );
	assert.equal(
		await rt.mallSupplies( [ "ITEM_MALL_HP_SUPERSET_820_BAG" ] ),
		"The Item Mall waits until the fight is over."
	);
	assert.equal( commands.length, 0 );
	await rt.ensureStock();
	assert.equal( commands.length, 0, "mall stock waits for the fight to end" );
	assert.equal( rt.stockRetryAt, 0, "and is asked again at the next hunt start" );
	// The periodic potion-bag check is due and would buy, but not now.
	const h = { target: 0, returnTo: null, resting: false, potionsAtStart: 50, plan: { stay: false, targets: [] } };
	assert.ok( rt.potionBagsWanted().length > 0 );
	assert.equal( rt.supplyTick( h as unknown as Parameters<Runtime["supplyTick"]>[0], Date.now() ), false );
	assert.equal( rt.task, null );
	// Out of what the purchase brings (here, no answer comes): it is asked for.
	await rt.mallSupplies( [ "ITEM_MALL_HP_SUPERSET_820_BAG" ], true );
	assert.deepEqual( commands.map( c => c.kind ), [ "mall-open" ] );
});
