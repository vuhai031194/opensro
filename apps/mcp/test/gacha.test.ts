/*
===========================================================================

gacha.test.ts - which pieces a Magic POP order asks for

===========================================================================
*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { cardsToBuy, missingPieces, wantedPieces, stepClock, goldNote, drawsFemale } from "../src/gacha";

const BOW = { key: "custom", masteries: [ 259, 275, 273 ], stats: "int" as const };

test("a set is the build's weapon and the six armour pieces of the character's line", () => {
	const wanted = wantedPieces( { degree: 7, pieces: "set" }, BOW, [], true );
	assert.equal( wanted.length, 7 );
	assert.ok( wanted[0]!.codename.test( "ITEM_CH_BOW_07_C_RARE" ) );
	assert.equal( wanted[0]!.group, 1 );
	assert.ok( wanted.slice( 1 ).every( w => w.group === 4 ) );
	assert.ok( wanted.some( w => w.codename.test( "ITEM_CH_W_CLOTHES_07_BA_C_RARE" ) ) );
	const man = wantedPieces( { degree: 2, pieces: "set" }, BOW, [ "ITEM_CH_M_HEAVY_01_HA_A" ], false );
	assert.ok( man.some( w => w.codename.test( "ITEM_CH_M_HEAVY_02_HA_C_RARE" ) && w.group === 3 ) );
});

test("the weapon mastery anywhere in the build, the worn kind, and a shield beside a one-handed weapon", () => {
	// Playtest batch B, 2026-11-30: Force and Lightning builds drew nothing, a blade user a sword.
	const force = { key: "custom", masteries: [ 276, 273, 257 ], stats: "int" as const };
	const sword = wantedPieces( { degree: 1, pieces: "set" }, force, [ "ITEM_CH_SWORD_01_A" ], false );
	assert.ok( sword[0]!.codename.test( "ITEM_CH_SWORD_01_C_RARE" ) );
	assert.ok( sword[1]!.codename.test( "ITEM_CH_SHIELD_01_C_RARE" ) && sword[1]!.group === 1 );
	assert.equal( sword.length, 8 );
	const blade = wantedPieces( { degree: 1, pieces: "set" }, force, [ "ITEM_CH_BLADE_01_A" ], false );
	assert.ok( blade[0]!.codename.test( "ITEM_CH_BLADE_01_C_RARE" ) );
	// Later degrees: the weapon, and the shield held beside it (owner, 2026-12-01).
	const later = wantedPieces( { degree: 4, pieces: "weapon" }, force, [ "ITEM_CH_BLADE_01_A" ], false );
	assert.deepEqual( later.map( w => w.name ), [ "D4 blade", "D4 shield" ] );
	assert.ok( later[1]!.codename.test( "ITEM_CH_SHIELD_04_C_RARE" ) );
	assert.equal( wantedPieces( { degree: 4, pieces: "weapon" }, BOW, [], true ).length, 1 );
	// A glaive is held in both hands: no shield; nothing worn draws the mastery's first weapon.
	const heuksal = { key: "heuksal", masteries: [ 258, 273 ], stats: "str" as const };
	const glaive = wantedPieces( { degree: 1, pieces: "set" }, heuksal, [ "ITEM_CH_TBLADE_01_A" ], false );
	assert.ok( glaive[0]!.codename.test( "ITEM_CH_TBLADE_01_C_RARE" ) && glaive.length === 7 );
	assert.ok(
		wantedPieces( { degree: 1, pieces: "weapon" }, heuksal, [], false )[0]!.codename.test(
			"ITEM_CH_SPEAR_01_C_RARE"
		)
	);
});

test("a European build draws European gear from the European groups", () => {
	// Owner, 2026-12-08: European characters drew nothing.
	const warrior = { key: "warrior", masteries: [ 513, 518 ], stats: "str" as const };
	const set = wantedPieces( { degree: 3, pieces: "set" }, warrior, [], false );
	assert.ok( set[0]!.codename.test( "ITEM_EU_SWORD_03_C_RARE" ) && set[0]!.group === 5 );
	assert.ok( set[1]!.codename.test( "ITEM_EU_SHIELD_03_C_RARE" ) && set[1]!.group === 5 );
	assert.ok( set.slice( 2 ).every( w => w.group === 7 ) && set.length === 8 );
	assert.ok( set.some( w => w.codename.test( "ITEM_EU_M_HEAVY_03_BA_C_RARE" ) ) );
	assert.ok( !set.some( w => w.codename.test( "ITEM_CH_SWORD_03_C_RARE" ) ) );
	// The worn weapon of either mastery; a two-handed one takes no shield.
	const axe = wantedPieces( { degree: 5, pieces: "weapon" }, warrior, [ "ITEM_EU_AXE_04_A" ], false );
	assert.deepEqual( axe.map( w => w.name ), [ "D5 axe" ] );
	const support = { key: "custom", masteries: [ 518, 517 ], stats: "int" as const };
	const harp = wantedPieces( { degree: 2, pieces: "set" }, support, [ "ITEM_EU_HARP_01_A" ], true );
	assert.ok( harp[0]!.codename.test( "ITEM_EU_HARP_02_C_RARE" ) && harp.length === 7 );
	assert.ok( harp.slice( 1 ).every( w => w.group === 8 ) );
	assert.ok( harp.some( w => w.codename.test( "ITEM_EU_W_CLOTHES_02_HA_C_RARE" ) ) );
	// Nothing worn: the first mastery's weapon, a cleric's staff with its shield.
	assert.deepEqual(
		wantedPieces( { degree: 2, pieces: "weapon" }, support, [], true ).map( w => w.name ),
		[ "D2 staff", "D2 shield" ]
	);
	assert.ok( drawsFemale( undefined, "", [ "ITEM_EU_W_LIGHT_01_BA_A" ] ) );
});

test("pieces already held are not drawn again, other seals do not count", () => {
	const wanted = wantedPieces( { degree: 6, pieces: "weapon" }, BOW, [], true );
	assert.equal( missingPieces( wanted, [ "ITEM_CH_BOW_06_B_RARE", "ITEM_CH_BOW_06_C" ] ).length, 1 );
	assert.equal( missingPieces( wanted, [ "ITEM_CH_BOW_06_C_RARE" ] ).length, 0 );
	assert.throws( () => wantedPieces( { degree: 6, pieces: "set" }, undefined, [], true ) );
});

test("the gacha report names where the errand's time went", async () => {
	let at = 0;
	const clock = stepClock( () => at );
	await clock.time( "buying cards", async () => void (at += 2000) );
	await clock.time( "rolling", async () => void (at += 9000) );
	await clock.time( "buying cards", async () => void (at += 1000) );
	await assert.rejects( clock.time( "at the guide", async () => {
		at += 4000;
		throw new Error( "no guide" );
	} ) );
	assert.equal( clock.report(), "took 16 s (rolling 9 s, at the guide 4 s, buying cards 3 s)" );
});

test("the gacha report says what the errand did to the gold", () => {
	assert.equal( goldNote( 100, 100 ), "" );
	assert.match( goldNote( 100000, 34399 ), /gold -65601, now 34399.*keeping fee/ );
	assert.match( goldNote( 100000, 357816 ), /gold \+257816/ );
});

test("the character's own body decides which armour is drawn, never a drop", () => {
	assert.equal( drawsFemale( "M", "CHAR_CH_WOMAN_ADVENTURER", [ "ITEM_CH_W_CLOTHES_01_HA_C" ] ), false );
	assert.equal( drawsFemale( "W", "CHAR_CH_MAN_ADVENTURER", [] ), true );
	assert.equal( drawsFemale( undefined, "CHAR_CH_MAN_ADVENTURER", [ "ITEM_CH_M_CLOTHES_01_HA_C" ] ), false );
	assert.equal( drawsFemale( undefined, "", [ "ITEM_CH_W_CLOTHES_01_HA_C" ] ), true );
});

test("more cards are bought at once the longer a draw goes on, within the bag and the budget", () => {
	assert.equal( cardsToBuy( 0, 30, 400 ), 5, "a lucky first draw leaves at most four over" );
	assert.equal( cardsToBuy( 30, 30, 400 ), 10 );
	assert.equal( cardsToBuy( 300, 30, 400 ), 15 );
	assert.equal( cardsToBuy( 300, 7, 400 ), 7 );
	assert.equal( cardsToBuy( 300, 30, 3 ), 3 );
});
