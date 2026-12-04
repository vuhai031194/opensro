/*
===========================================================================

attack-pet.test.ts - the pet that fights beside the character

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { potionCount, potionSlot } from "../src/actions";
import {
	careForAttackPet,
	holdForPet,
	kindsFor,
	orderAttackPet,
	petFights,
	readyAttackPet,
	stableNeeds
} from "../src/attack-pet";
import type { Runtime } from "../src/runtime";
import { scriptedCharacter } from "./reflex-fixture";

const FLUTE = 0xcc | (1 << 11);
const PET = { gid: 50, refObjId: 1, band: 3, hp: 900, mp: 0, status: 0, dead: false, level: 20, satiety: 10000 };
const bag = ( slot: number, codename: string, quantity = 1, extra: object = {} ) => ({
	slot,
	codename,
	refObjId: 2000 + slot,
	typeFlags: 0,
	quantity,
	...extra
});
const flute = ( state: number ) => bag( 60, "ITEM_COS_P_FLUTE_SILK", 1, { typeFlags: FLUTE, summon: { state } } );

function withPet( pet: object | null, inventory: object[], foes: object[] = [] ) {
	const scripted = scriptedCharacter(), g = scripted.client.gameplay as unknown as Record<string, unknown>;
	Object.assign( g, { cosRecords: pet ? [ pet ] : [], inventory, progression: { level: 25, gold: 100000 } } );
	(scripted.client as unknown as Record<string, unknown>).tracked = () => foes;
	return { ...scripted, g };
}

test("The pet is sent at each new target near its level, at most three times, and not at one far over it", () => {
	const foe = ( gid: number, level: number ) => ({ gid, kind: "monster", level, hp: 10, pos: { x: 0, y: 0 } });
	const { runtime, commands } = withPet( PET, [], [ foe( 7, 22 ), foe( 8, 40 ) ] );
	const h = { target: 7 } as never;
	orderAttackPet( runtime, h, 1000 );
	assert.deepEqual( commands, [ { kind: "cos-pet-attack", gid: 7, pet: 50 } ] );
	orderAttackPet( runtime, h, 1200 );
	assert.equal( commands.length, 1, "given a moment to answer" );
	for ( const now of [ 3000, 5000, 7000, 9000 ] ) orderAttackPet( runtime, h, now );
	assert.equal( commands.length, 3 );
	// Live, 2026-12-03: a level 1 fox sent at level 20 died on the spot; it grows on its owner's kills.
	orderAttackPet( runtime, { target: 8 } as never, 20000 );
	assert.equal( commands.length, 3 );
});

test("It is fed under 40% and only then, from the bag", () => {
	const food = bag( 30, "ITEM_COS_P_HGP_POTION_01", 3 );
	const full = withPet( PET, [ food ] );
	careForAttackPet( full.runtime, 10000 );
	assert.deepEqual( full.commands, [] );
	const hungry = withPet( { ...PET, satiety: 3900 }, [ food ] );
	careForAttackPet( hungry.runtime, 10000 );
	careForAttackPet( hungry.runtime, 11000 );
	assert.deepEqual( hungry.commands, [ { kind: "item-use", slot: 30, companionGid: 50 } ] );
});

test("A poisoned pet gets its own pill, the stronger, and not one with every bite", () => {
	// Play, 2026-12-04: 264 HP every two seconds on a ride of 1,100 units, 13,208 HP down to 1.
	const { runtime, commands, notes, g } = withPet( PET, [
		bag( 30, "ITEM_COS_P_CURE_ALL_01", 5 ),
		bag( 31, "ITEM_COS_P_CURE_ALL_02", 5 ),
		bag( 32, "ITEM_ETC_CURE_ALL_03", 5 )
	] );
	careForAttackPet( runtime, 10000 );
	assert.deepEqual( commands, [], "nothing on it" );
	g.vitals = [ { gid: 50, abnormal: 1 << 4 } ];
	careForAttackPet( runtime, 13000 );
	careForAttackPet( runtime, 16000 );
	assert.deepEqual( commands, [ { kind: "item-use", slot: 31, companionGid: 50 } ] );
	assert.ok( notes.some( n => /giving it a pill/.test( n.words ) ) );
	careForAttackPet( runtime, 19000 );
	assert.equal( commands.length, 2, "still poisoned" );
	g.vitals = [ { gid: 50, abnormal: 1 << 14 } ];
	careForAttackPet( runtime, 30000 );
	assert.equal( commands.length, 2, "an effect its pills do not end" );
});

test("The pet's recovery kits are no potions of the character", () => {
	const { client } = withPet( PET, [ bag( 30, "ITEM_ETC_COS_HP_POTION_02", 20 ) ] );
	assert.equal( potionCount( client as never, "hp" ), 0 );
	assert.equal( potionSlot( client as never, "hp" ), undefined );
	client.gameplay.inventory = [ bag( 31, "ITEM_ETC_HP_POTION_02", 5 ) ];
	assert.equal( potionCount( client as never, "hp" ), 5 );
});

test("Its death is told once, with what brings it back", () => {
	const { runtime, notes, g } = withPet( PET, [ flute( 2 ) ] );
	careForAttackPet( runtime, 10000 );
	assert.equal( notes.length, 0 );
	Object.assign( g, { cosRecords: [], inventory: [ flute( 4 ) ] } );
	careForAttackPet( runtime, 11000 );
	careForAttackPet( runtime, 12000 );
	assert.deepEqual( notes.map( n => n.words ), [
		"The attack pet died: the next town errand buys a Grass of Life at the Stable-Keeper"
	] );
});

test("Put away beside a dead one, it is not told dead", () => {
	const dead = { ...flute( 4 ), slot: 61 };
	const { runtime, notes, g } = withPet( PET, [ flute( 2 ), dead ] );
	careForAttackPet( runtime, 10000 );
	Object.assign( g, { cosRecords: [], inventory: [ flute( 3 ), dead ] } );
	careForAttackPet( runtime, 11000 );
	assert.deepEqual( notes, [] );
});

test("What it fights or is struck by is its own fight, not the character's attacker", () => {
	const { client, runtime, g } = withPet( { ...PET, assistTarget: 7 }, [] );
	g.casts = [ { caster: 9, target: 50, results: [] }, { caster: 11, target: 1, results: [] } ];
	assert.deepEqual( [ ...petFights( client as never ) ].sort(), [ 7, 9 ] );
	const attackers = (runtime as unknown as { attackers(): Set<number>; }).attackers();
	assert.deepEqual( [ ...attackers ], [ 11 ], "no walk stops for what strikes the pet" );
});

test("The stable is visited for a Grass of Life and for food, as far as a third of the gold goes", () => {
	assert.deepEqual( stableNeeds( withPet( PET, [] ).client as never ), [], "no summon item, no pet" );
	const dead = withPet( null, [ flute( 4 ) ] );
	assert.deepEqual( stableNeeds( dead.client as never ), [
		{ name: "item_cos_p_revival", quantity: 1 },
		{ name: "item_cos_p_hgp_potion_01", quantity: 4 },
		{ name: "item_cos_p_cure_all_02", quantity: 12 }
	] );
	const cures = bag( 34, "ITEM_COS_P_CURE_ALL_02", 50 );
	const stocked = withPet( PET, [ flute( 2 ), bag( 31, "ITEM_COS_P_REVIVAL" ), cures ] );
	assert.deepEqual( stableNeeds( stocked.client as never ), [] );
	// No pill against poison left: for those too.
	const bare = withPet( PET, [ flute( 2 ), bag( 31, "ITEM_COS_P_REVIVAL" ) ] );
	assert.ok( stableNeeds( bare.client as never ).some( n => n.name === "item_cos_p_cure_all_02" ) );
	// Dying often, with the gold for it: up to ten, from half of that down.
	const grass = { ...bag( 31, "ITEM_COS_P_REVIVAL" ), quantity: 4 };
	const kits = bag( 33, "ITEM_ETC_COS_HP_POTION_03", 160 );
	const often = withPet( PET, [ flute( 2 ), grass, bag( 32, "ITEM_COS_P_HGP_POTION_01", 4 ), cures, kits ] );
	Object.assign( often.g, { progression: { level: 68, gold: 4000000n } } );
	assert.deepEqual( stableNeeds( often.client as never, 2 ), [] );
	assert.deepEqual( stableNeeds( often.client as never, 3 )[0], { name: "item_cos_p_revival", quantity: 6 } );
	grass.quantity = 5;
	assert.deepEqual( stableNeeds( often.client as never, 3 ), [] );
	// Play, 2026-12-04: Grass of Life and pills in the bag, so no kit was bought, and 20 lasted 13 minutes.
	kits.quantity = 120;
	assert.deepEqual( stableNeeds( often.client as never ), [ { name: "item_etc_cos_hp_potion_03", quantity: 80 } ] );
	// Burnt all the way, 50 pills were gone in half an hour: as many as the last hunt took and half more.
	const pill = ( pills: number ) =>
		stableNeeds( often.client as never, 0, pills ).find( n => n.name === "item_cos_p_cure_all_02" )?.quantity;
	kits.quantity = 200;
	cures.quantity = 45;
	assert.equal( pill( 5 ), undefined, "few taken, plenty left" );
	assert.equal( pill( 60 ), 55 );
	assert.equal( pill( 300 ), 155, "never over 200" );
	cures.quantity = 0;
	assert.equal( pill( 50 ), 200, "it ran out" );
	assert.equal( pill( 0 ), 100, "the field is not known yet" );
});

test("The switch is used once, in a quiet moment, and never when the player put the pet away", async () => {
	const quiet = ( store: object | null, hitAt: number ) => {
		const scripted = withPet( null, [ flute( 3 ) ] );
		const runtime = scripted.runtime as unknown as Runtime & { hitAt: number; };
		runtime.hitAt = hitAt;
		if ( store ) Object.assign( runtime.deps, { store } );
		return { ...scripted, runtime };
	};
	const now = Date.now(),
		used = ( c: { commands: { kind: string; }[]; } ) => c.commands.filter( x => x.kind === "item-use" ).length;
	const fighting = quiet( null, now - 5000 );
	await readyAttackPet( fighting.runtime, true, now );
	assert.equal( used( fighting ), 0, "refused for 20 s after a hit" );
	const away = quiet( { loadRecord: ( kind: string ) => kind === "pet" ? { attack: false } : undefined }, 0 );
	await readyAttackPet( away.runtime, true, now );
	assert.equal( used( away ), 0 );
	const called = quiet( null, 0 );
	called.client.sleepUntil = async () => {
		called.g.cosRecords = [ PET ];
		return true;
	};
	// Level 1 under a level 25 owner: not in town, the walk would kill it.
	await readyAttackPet( called.runtime, false, now );
	assert.equal( used( called ), 0 );
	await readyAttackPet( called.runtime, true, now );
	await readyAttackPet( called.runtime, true, now + 60000 );
	assert.equal( used( called ), 1 );
	assert.ok( called.notes.some( n => /^Attack pet: /.test( n.words ) ) );
});

const fieldPet = ( hitAgo: number ) => {
	const scripted = withPet( null, [ flute( 3 ) ] ), now = Date.now();
	const rt = scripted.runtime as unknown as Runtime & { hitAt: number; };
	rt.hitAt = now - hitAgo;
	return { ...scripted, rt, now };
};
const settled = () => new Promise( resolve => setImmediate( resolve ) );

test("At the field the hunt holds its next target for the pet, and not for long", async () => {
	const { rt, client, g, notes, now } = fieldPet( 5000 );
	assert.equal( holdForPet( rt, now ), true, "just fought: it waits" );
	assert.equal( holdForPet( rt, now + 10000 ), true );
	assert.equal( notes.filter( n => /to call the attack pet/.test( n.words ) ).length, 1 );
	rt.hitAt = now + 11000;
	assert.equal( holdForPet( rt, now + 12000 ), false, "struck: the hunt goes on" );
	assert.ok( notes.some( n => /could not be called \(struck after 12 s\): tried again in 96 s/.test( n.words ) ) );
	assert.equal( holdForPet( rt, now + 13000 ), false, "and does not wait again at once" );
	client.sleepUntil = async () => {
		g.cosRecords = [ PET ];
		return true;
	};
	assert.equal( holdForPet( rt, now + 40000 ), true, "quiet: called" );
	await settled();
	assert.equal( holdForPet( rt, now + 41000 ), false, "out: the hunt goes on" );
});

test("A pause struck in its first second is tried again within half a minute", () => {
	// Play, 2026-12-04: 10:27:56 paused, 10:27:57 struck, and the next pause at 10:31:58.
	const { rt, now } = fieldPet( 5000 );
	assert.equal( holdForPet( rt, now ), true );
	rt.hitAt = now + 1000;
	assert.equal( holdForPet( rt, now + 1100 ), false );
	rt.hitAt = now + 18000;
	assert.equal( holdForPet( rt, now + 19000 ), false );
	assert.equal( holdForPet( rt, now + 22000 ), true );
});

test("A summon the game refuses is asked again while the hunt still holds, and given up in the end", async () => {
	// Play, 2026-12-04: refused 20 s into the pause, by a second or two, and never asked again in it.
	const { rt, client, commands, now } = fieldPet( 5000 );
	const asked = () => commands.filter( x => x.kind === "item-use" ).length;
	client.sleepUntil = async () => false;
	for ( let at = 0; at <= 16000; at += 1000 ) assert.equal( holdForPet( rt, now + at ), true );
	assert.equal( asked(), 1 );
	for ( let at = 17000; at < 35000; at += 1000 ) {
		await settled();
		assert.equal( holdForPet( rt, now + at ), true );
	}
	assert.ok( asked() >= 4 && asked() <= 8, `${asked()}` );
	await settled();
	assert.equal( holdForPet( rt, now + 35000 ), false, "for another reason: the hunt goes on" );
	assert.equal( holdForPet( rt, now + 60000 ), false, "quiet or not" );
});

test("Each character asks for a kind of its own first", () => {
	assert.equal( new Set( kindsFor( "AI_Cung12" ) ).size, 7 );
	assert.ok( new Set( [ "AI_A", "AI_B", "AI_C", "AI_D" ].map( name => kindsFor( name )[0] ) ).size > 2 );
});
