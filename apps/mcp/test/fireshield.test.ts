/*
===========================================================================

fireshield.test.ts - the Fire Shield is raised with a borrowed shield

The runtime runs against a scripted bag that moves items as the server
does (action/equipment_pair.go): a shield put on sends a two-handed
weapon to the bag, and the weapon worn again brings the arrows back.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { HeadlessClient } from "../src/client";
import { junkNow } from "../src/outfit";
import { ChatGuard } from "../src/policy";
import { Runtime } from "../src/runtime";
import type { HuntState } from "../src/runtime-shared";

const FIRE_SHIELD = 127;
const BOW = 100, ARROWS = 200, SHIELD = 300;
// typeFlags: a Chinese bow (weapon kind 6), arrows and a shield (socket 7).
const flags = ( band: number, group: number, sub: number ) => 0x0c | band | group << 7 | sub << 11;
const BOW_FLAGS = flags( 0x20, 6, 6 ), ARROW_FLAGS = flags( 0x60, 4, 1 ), SHIELD_FLAGS = flags( 0x20, 4, 1 );

interface Row {
	slot: number;
	refObjId: number;
	codename: string;
	quantity: number;
	typeFlags: number;
}

/*
================
fixture

A bow user with arrows on, a shield in the bag and the Fire Shield learned.
refuseWeapon makes the server refuse the weapon that many times.
================
*/
function fixture( refuseWeapon = 0, statusLine = false, loseShield = 0 ) {
	const row = ( slot: number, refObjId: number, codename: string, typeFlags: number ): Row => ({
		slot,
		refObjId,
		codename,
		quantity: 1,
		typeFlags
	});
	const inventory: Row[] = [
		row( 6, BOW, "ITEM_CH_BOW_01_A", BOW_FLAGS ),
		row( 7, ARROWS, "ITEM_ETC_AMMO_ARROW_01", ARROW_FLAGS ),
		row( 14, SHIELD, "ITEM_CH_SHIELD_01_A", SHIELD_FLAGS )
	];
	const gameplay = {
		inventory,
		inventorySlotCount: 45,
		inventoryPending: false,
		skills: [ FIRE_SHIELD ],
		skillCatalog: [ {
			id: FIRE_SHIELD,
			group: 1,
			level: 1,
			name: "SKILL_CH_FIRE_SHIELD_A_01",
			trainable: true,
			targetRequired: false
		} ],
		skillCooldowns: [],
		buffSlots: [] as { state: string; effect: { skill: number; }; }[],
		notices: [] as { key: string; nativeType: number; sequence: number; }[],
		casts: [],
		progression: { level: 30, masteries: [], stats: { strength: 100, intellect: 100 } }
	};
	const at = ( slot: number ) => inventory.find( i => i.slot === slot );
	const free = () => {
		let slot = 13;
		while ( at( slot ) ) slot++;
		return slot;
	};
	const moves: [number, number][] = [], casts: number[] = [];
	let refusals = refuseWeapon;
	let lost = loseShield;
	const command = ( c: { kind: string; source?: number; destination?: number; skillId?: number; } ) => {
		if ( c.kind === "skill" ) {
			assert.equal( at( 7 )?.refObjId, SHIELD, "cast with the shield on" );
			casts.push( c.skillId! );
			gameplay.buffSlots = [ { state: "active", effect: { skill: c.skillId! } } ];
			return 1;
		}
		if ( c.kind !== "inventory-move" ) return 1;
		const from = c.source!, to = c.destination!;
		if ( to === 7 && lost > 0 ) {
			lost--;
			return 1;
		}
		// A state line arrives while the move is still on its way.
		if ( statusLine ) {
			gameplay.notices.push( {
				key: "UIIT_MSG_STATE_SKILL_CURSING_RELEASE_PS",
				nativeType: 3,
				sequence: gameplay.notices.length + 1
			} );
		}
		if ( to === 6 && refusals > 0 ) {
			refusals--;
			return 1;
		}
		moves.push( [ from, to ] );
		const moved = at( from )!, there = at( to );
		moved.slot = to;
		if ( there ) there.slot = from;
		const weapon = at( 6 ), off = at( 7 );
		if ( to === 7 && weapon?.refObjId === BOW && off?.refObjId === SHIELD ) weapon.slot = free();
		if ( to === 6 && at( 7 )?.refObjId === SHIELD ) {
			const arrows = inventory.find( i => i.refObjId === ARROWS )!, shield = at( 7 )!;
			const spare = arrows.slot;
			arrows.slot = 7;
			shield.slot = spare;
		}
		return 1;
	};
	const client = {
		gameplay,
		simTimeMs: 0,
		lastEventSeq: () => 0,
		note: () => 0,
		localVitals: () => ({ mp: 100 }),
		localGid: () => 1,
		localPosition: () => undefined,
		tracked: () => [],
		command,
		sleepUntil: async ( done: () => boolean ) => done()
	};
	const rt = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: null,
		character: "Tester"
	} );
	return { rt, client, gameplay, at, moves, casts };
}

test("a state line that arrives during a move is no refusal", async () => {
	const { rt, at } = fixture( 0, true );
	const said = await rt.raiseFireShield( 14, FIRE_SHIELD );
	assert.match( said, /Raised the Fire Shield/ );
	assert.equal( at( 6 )?.refObjId, BOW );
});

test("the shield goes on, the skill is cast, the bow and arrows come back", async () => {
	const { rt, at, casts } = fixture();
	const said = await rt.raiseFireShield( 14, FIRE_SHIELD );
	assert.deepEqual( casts, [ FIRE_SHIELD ] );
	assert.equal( at( 6 )?.refObjId, BOW );
	assert.equal( at( 7 )?.refObjId, ARROWS );
	assert.equal( rt.shieldSwap, null );
	assert.match( said, /Raised the Fire Shield/ );
});

test("a weapon the server refuses at first is asked for again", async () => {
	const { rt, at } = fixture( 2 );
	await rt.raiseFireShield( 14, FIRE_SHIELD );
	assert.equal( at( 6 )?.refObjId, BOW );
	assert.equal( rt.shieldSwap, null );
});

test("a swap left open is remembered and finished later", async () => {
	const { rt, at } = fixture( 5 );
	await rt.raiseFireShield( 14, FIRE_SHIELD );
	assert.notEqual( rt.shieldSwap, null );
	await rt.takeWeaponBack();
	assert.equal( at( 6 )?.refObjId, BOW );
	assert.equal( rt.shieldSwap, null );
});

test("only a wanted Fire Shield behind a two-handed weapon is borrowed for", () => {
	const { rt, gameplay, at } = fixture();
	assert.equal( rt.borrowedFireShield( [ FIRE_SHIELD ] ), FIRE_SHIELD );
	assert.equal( rt.borrowedFireShield( [] ), undefined );
	// A sword (kind 2) takes a shield beside it: cast as any buff.
	at( 6 )!.typeFlags = flags( 0x20, 6, 2 );
	assert.equal( rt.borrowedFireShield( [ FIRE_SHIELD ] ), undefined );
	// With the buff up there is nothing to raise.
	at( 6 )!.typeFlags = BOW_FLAGS;
	gameplay.buffSlots = [ { state: "active", effect: { skill: FIRE_SHIELD } } ];
	const hunt = { plan: { buffs: [], skills: [] } } as unknown as HuntState;
	assert.equal( rt.fireShieldTick( hunt, 10 ** 12 ), false );
});

test("the borrowed shield is not sold as junk", () => {
	const { client } = fixture();
	const junk = junkNow( client as unknown as HeadlessClient, undefined, false );
	assert.equal( junk.some( j => j.item.refObjId === SHIELD ), false );
});

test("a shield move that goes nowhere is asked for again", async () => {
	const { rt, at } = fixture( 0, false, 2 );
	const said = await rt.raiseFireShield( 14, FIRE_SHIELD );
	assert.match( said, /Raised the Fire Shield/ );
	assert.equal( at( 6 )?.refObjId, BOW );
});

test("The swap waits until the character is whole, calm and clear of giants", () => {
	const { rt, client } = fixture();
	let vitals = { mp: 100, hp: 100, maxHp: 100 };
	const near: unknown[] = [];
	Object.assign( client, {
		localVitals: () => vitals,
		localPosition: () => ({ point: { x: 0, y: 0, dungeon: false } }),
		tracked: () => near
	} );
	const spy = rt as unknown as Record<string, unknown>;
	const started: string[] = [];
	spy.runTask = ( name: string ) => (started.push( name ), true);
	spy.nearestAttacker = () => undefined;
	spy.autoBuffs = () => [ FIRE_SHIELD ];
	const h = { plan: { buffs: [] } } as unknown as HuntState;
	const tick = ( now: number ) => {
		rt.shieldTriedAt = 0;
		return rt.fireShieldTick( h, now );
	};
	vitals = { mp: 100, hp: 38, maxHp: 100 };
	assert.equal( tick( 100000 ), false, "hurt" );
	vitals = { mp: 100, hp: 95, maxHp: 100 };
	h.kitedAt = 99000;
	assert.equal( tick( 100000 ), false, "just out of a kite" );
	near.push( { hp: 1, rank: "giant", pos: { x: 22, y: 0, dungeon: false } } );
	assert.equal( tick( 130000 ), false, "a giant near" );
	near.length = 0;
	assert.equal( tick( 130000 ), true );
	assert.deepEqual( started, [ "raise the Fire Shield" ] );
});
