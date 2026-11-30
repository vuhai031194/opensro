/*
===========================================================================

gear.test.ts - which socket takes what (gear.ts)

A shield goes only beside a one-handed weapon: a bow, a spear or any
other two-handed weapon keeps the shield socket for its ammunition or
leaves it empty. A skill that needs a shield is neither cast nor learned
without one. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { BUILD_WEAPONS, needsShield, shieldFits, skillGearFits } from "../src/gear";
import { buildRowFilter, type SkillRowView } from "../src/guide";

// weaponKind values (gear.ts WEAPON_KINDS).
const SWORD = 2,
	SPEAR = 4,
	BOW = 6,
	ONE_HANDED_SWORD = 7,
	DARK_STAFF = 10,
	CROSSBOW = 12,
	DAGGER = 13,
	ONE_HANDED_STAFF = 15;

test("a shield goes beside a one-handed weapon only", () => {
	assert.equal( shieldFits( BOW, BUILD_WEAPONS.pacheon ), false, "a bow keeps its arrows" );
	assert.equal( shieldFits( SPEAR, BUILD_WEAPONS.heuksal ), false );
	assert.equal( shieldFits( CROSSBOW, undefined ), false );
	// itemdata twoHanded: the dagger takes both hands, the dark staff one.
	assert.equal( shieldFits( DAGGER, undefined ), false );
	assert.equal( shieldFits( DARK_STAFF, undefined ), true );
	assert.equal( shieldFits( SWORD, BUILD_WEAPONS.bicheon ), true );
	assert.equal( shieldFits( ONE_HANDED_SWORD, BUILD_WEAPONS.warrior ), true );
	assert.equal( shieldFits( ONE_HANDED_STAFF, BUILD_WEAPONS.cleric ), true );
	// Nothing worn: the build decides; a build with a one-handed kind may.
	assert.equal( shieldFits( undefined, BUILD_WEAPONS.pacheon ), false );
	assert.equal( shieldFits( undefined, BUILD_WEAPONS.warrior ), true );
	assert.equal( shieldFits( undefined, undefined ), true );
});

// Worn rows: typeFlags as the client's item-activation table reads them.
const EQUIPMENT = 0x2c;
const AMMO = 0x0c | 0x60;
const worn = ( slot: number, typeFlags: number ) => ({
	slot,
	typeFlags,
	durability: 50,
	quantity: 1,
	refObjId: slot,
	plus: 0,
	variance: "0",
	magic: []
});
const BOW_ROW = worn( 6, EQUIPMENT | (6 << 7) | (BOW << 11) );
const SHIELD_ROW = worn( 7, EQUIPMENT | (4 << 7) | (1 << 11) );
const ARROWS_ROW = worn( 7, AMMO | (4 << 7) | (1 << 11) );
// A Fire Shield row: any weapon, but a Chinese shield (reqi kind 4, TID4 1).
const FIRE_SHIELD = {
	admit: {
		weaponKinds: [ 0xff, 0xff ] as [number, number],
		reqi: { all: false, pairs: [ [ 4, 1 ] as [number, number] ] }
	}
};
const ARROW_SKILL = { admit: { weaponKinds: [ BOW, BOW ] as [number, number] } };

test("a skill that needs a shield is cast only with one worn", () => {
	assert.equal( needsShield( FIRE_SHIELD ), true );
	assert.equal( needsShield( ARROW_SKILL ), false );
	assert.equal( skillGearFits( FIRE_SHIELD, [ BOW_ROW, ARROWS_ROW ] as never ), false, "arrows are no shield" );
	assert.equal(
		skillGearFits( FIRE_SHIELD, [ worn( 6, EQUIPMENT | (6 << 7) | (SWORD << 11) ), SHIELD_ROW ] as never ),
		true
	);
	assert.equal( skillGearFits( ARROW_SKILL, [ BOW_ROW, ARROWS_ROW ] as never ), true );
	assert.equal( skillGearFits( undefined, [] ), true, "no admission inputs: not judged" );
});

test("the planner learns no shield row for a build that cannot hold a shield", () => {
	const row = ( id: number, admit?: object ): SkillRowView => ({
		id,
		name: `SKILL_CH_FIRE_ROW_${id}`,
		level: 1,
		spCost: 10,
		trainable: true,
		targetRequired: false,
		masteries: [ { ID: 275, Level: 1 } ],
		...(admit ? { admit: admit as SkillRowView["admit"] } : {})
	});
	const shieldRow = row( 1, FIRE_SHIELD.admit ), plainRow = row( 2 );
	const levels = new Map( [ [ 275, 10 ] ] );
	const bow = buildRowFilter( { key: "pacheon", masteries: [ 258, 275 ] } as never, [ shieldRow, plainRow ], levels );
	assert.equal( bow( shieldRow ), false );
	assert.equal( bow( plainRow ), true );
	const sword = buildRowFilter(
		{ key: "bicheon", masteries: [ 257, 275 ] } as never,
		[ shieldRow, plainRow ],
		levels
	);
	assert.equal( sword( shieldRow ), true );
});

test("a custom build led by a bow mastery learns no shield row either", () => {
	// Play, 2026-11-28: the custom full-INT bow build learned Fire Shield - Phoenix, which a bow never casts.
	const shieldRow: SkillRowView = {
		id: 1,
		name: "SKILL_CH_FIRE_ROW_1",
		level: 1,
		spCost: 10,
		trainable: true,
		targetRequired: false,
		masteries: [ { ID: 275, Level: 1 } ],
		admit: FIRE_SHIELD.admit as SkillRowView["admit"]
	};
	const custom = buildRowFilter(
		{ key: "custom", masteries: [ 259, 275, 273 ] } as never,
		[ shieldRow ],
		new Map( [ [ 275, 10 ] ] )
	);
	assert.equal( custom( shieldRow ), false );
});
