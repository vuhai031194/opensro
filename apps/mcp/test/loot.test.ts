/*
===========================================================================

loot.test.ts - which drops are worth a bag slot (loot.ts)

A level-12 Chinese man with a bow, heavy armour and the Pacheon build:
ammunition for another weapon, alchemy materials, and gear for another
race, gender, class, weapon or a lower degree are junk; gold, rare and
quest items, potions, elixirs and his own arrows are not. What is picked
up at all is the owner's list, read from the drop's type word. No game
server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	AMMO_CODENAMES,
	degreeForLevel,
	type LootContext,
	lootJunk,
	storeInWarehouse,
	unusedShieldElixir,
	wornDegrees,
	pickupFilter,
	pickupWanted
} from "../src/loot";

const ARCHER: LootContext = {
	ammo: AMMO_CODENAMES[6],
	race: "CH",
	sex: "M",
	armour: "heavy",
	weapons: [ 6 ],
	shield: false,
	level: 12
};

test("A character's degree is its level band", () => {
	assert.equal( degreeForLevel( 1 ), 1 );
	assert.equal( degreeForLevel( 8 ), 1 );
	assert.equal( degreeForLevel( 9 ), 2 );
	assert.equal( degreeForLevel( 12 ), 2 );
});

test("Kept: gold, own arrows, rare and quest items, elixirs, scrolls, potions and cures", () => {
	for (
		const codename of [
			"ITEM_ETC_GOLD_01",
			"ITEM_ETC_AMMO_ARROW_01",
			"ITEM_MALL_QUIVER",
			"ITEM_CH_SPEAR_02_A_RARE",
			"ITEM_QNO_N_EU_011_01",
			"ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_WEAPON_A_01",
			"ITEM_ETC_ARCHEMY_MAGICSTONE_STR_01",
			"ITEM_ETC_SCROLL_RETURN_01",
			"ITEM_ETC_HP_POTION_01",
			"ITEM_ETC_CURE_ALL_01",
			"ITEM_CH_BOW_02_C_DEF",
			"ITEM_CH_M_HEAVY_02_BA_A_DEF",
			"ITEM_CH_RING_02_A_DEF"
		]
	) {
		assert.equal( lootJunk( codename, ARCHER ), undefined, codename );
	}
});

test("Junk: another weapon's ammunition and gear, materials, another race, gender, class or degree", () => {
	const cases: [string, RegExp][] = [
		[ "ITEM_ETC_AMMO_BOLT_01", /another weapon/ ],
		[ "ITEM_ETC_ARCHEMY_MATERIAL_CH_WATERGHOST2", /alchemy material/ ],
		[ "ITEM_CH_SPEAR_02_C", /weapon the build does not use/ ],
		[ "ITEM_EU_CROSSBOW_02_A_DEF", /other race/ ],
		[ "ITEM_CH_W_HEAVY_02_BA_A_DEF", /other gender/ ],
		[ "ITEM_CH_M_CLOTHES_02_BA_A_DEF", /clothes and armour do not mix/ ],
		[ "ITEM_CH_BOW_01_A_DEF", /below the character's degree/ ],
		[ "ITEM_CH_SHIELD_02_A_DEF", /shield beside a two-handed/ ]
	];
	for ( const [codename, why] of cases ) assert.match( lootJunk( codename, ARCHER ) ?? "", why, codename );
});

test("Herbs and cures are kept whatever the stock; the alchemy goes to storage, materials are sold", () => {
	assert.equal( lootJunk( "ITEM_ETC_HP_POTION_01", ARCHER ), undefined );
	assert.equal( lootJunk( "ITEM_ETC_CURE_ALL_01", ARCHER ), undefined );
	assert.match(
		lootJunk( "ITEM_ETC_AMMO_ARROW_01", { ...ARCHER, ammo: undefined } ) ?? "",
		/another weapon/,
		"no bow worn"
	);
	for (
		const kept of [
			"ITEM_ETC_ARCHEMY_REINFORCE_PROB_UP_A_01",
			"ITEM_ETC_ARCHEMY_MAGICSTONE_STR_01",
			"ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_WEAPON_A_01",
			"ITEM_ETC_ARCHEMY_UPPER_REINFORCE_RECIPE_WE_A_01"
		]
	) {
		assert.equal( storeInWarehouse( kept ), true, kept );
		assert.equal( lootJunk( kept, ARCHER ), undefined, kept );
	}
	assert.equal( storeInWarehouse( "ITEM_ETC_ARCHEMY_MATERIAL_CH_TIGER1" ), false );
	assert.match( lootJunk( "ITEM_ETC_ARCHEMY_MATERIAL_CH_TIGER1", ARCHER ) ?? "", /material/ );
	assert.equal( storeInWarehouse( "ITEM_ETC_HP_POTION_01" ), false );
});

test("Shield elixirs are sold only by a build whose weapons carry no shield", () => {
	const shield = "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_SHIELD_B";
	assert.match( lootJunk( shield, ARCHER ) ?? "", /shield the build does not carry/ );
	assert.equal( unusedShieldElixir( shield, { ...ARCHER, shield: true, weapons: [ 2 ] } ), false, "a sword" );
	assert.equal( unusedShieldElixir( shield, { ...ARCHER, weapons: undefined } ), false, "no weapon known" );
	assert.equal( lootJunk( "ITEM_ETC_ARCHEMY_REINFORCE_RECIPE_WEAPON_B", ARCHER ), undefined );
	assert.equal( lootJunk( "ITEM_EVENT_ARCHEMY_REINFORCE_RECIPE_SHIELD_B", ARCHER ), undefined, "an event one" );
});

test("The pickup list: gold, gear, herbs, elixirs and the worn bow's arrows; nothing else", () => {
	// Type words: TID1 bits 2-4, TID2 5-6, TID3 7-10, TID4 11 up.
	const etc = ( tid3: number, tid4: number ) => (tid4 << 11) | (tid3 << 7) | 0x6c;
	const bow = pickupFilter( 6 ), sword = pickupFilter( 2 ), crossbow = pickupFilter( 12 );
	const wanted: [string, number, boolean][] = [
		[ "gold", 0x2ec, true ],
		[ "a weapon", 0x82c, true ],
		[ "an HP herb", etc( 1, 1 ), true ],
		[ "an MP herb", etc( 1, 2 ), true ],
		[ "an all-round herb", etc( 1, 3 ), true ],
		[ "an elixir", etc( 10, 1 ), true ],
		[ "an advanced elixir", etc( 10, 4 ), true ],
		[ "arrows beside a bow", etc( 4, 1 ), true ],
		[ "bolts beside a bow", etc( 4, 2 ), false ],
		[ "a cure", etc( 2, 1 ), false ],
		[ "lucky powder", etc( 10, 2 ), false ],
		[ "a magic stone", etc( 11, 1 ), false ],
		[ "a return scroll", etc( 3, 1 ), false ],
		[ "a quest's own drop", 0x46c, true ]
	];
	for ( const [what, type, yes] of wanted ) assert.equal( pickupWanted( type, bow ), yes, what );
	// The monsters' scraps, sold in town: for the pet, not worth the character's steps.
	assert.equal( pickupWanted( etc( 11, 4 ), bow ), false, "a scrap by hand" );
	const pet = pickupFilter( 6, true );
	assert.equal( pickupWanted( etc( 11, 4 ), pet ), true, "a scrap for the pet" );
	assert.equal( pickupWanted( etc( 11, 1 ), pet ), false, "a magic stone, the pet's list too" );
	assert.equal( pet.text, "gold, gear, herbs, elixirs, scraps, arrows" );
	assert.equal( pickupWanted( etc( 4, 1 ), sword ), false, "no arrows beside a sword" );
	assert.equal( pickupWanted( etc( 4, 2 ), crossbow ), true, "bolts beside a crossbow" );
	assert.equal( pickupWanted( etc( 1, 1 ) | 1, bow ), true, "the flag bits do not count" );
});

test("A light piece is worth a slot in heavy armour: only clothes and armour refuse to mix", () => {
	assert.equal( lootJunk( "ITEM_CH_M_LIGHT_02_BA_A_DEF", ARCHER ), undefined );
	assert.match( lootJunk( "ITEM_CH_M_HEAVY_02_BA_A_DEF", { ...ARCHER, armour: "clothes" } ) ?? "", /do not mix/ );
});

test("A drop below the character's degree is kept when it is above what its slot wears", () => {
	const worn = wornDegrees( [
		{ codename: "ITEM_CH_M_HEAVY_01_HA_C_RARE" },
		{ codename: "ITEM_CH_M_HEAVY_03_BA_A" },
		{ codename: "ITEM_CH_BOW_03_C_RARE" }
	] );
	const late = { ...ARCHER, level: 20, worn };
	assert.equal( lootJunk( "ITEM_CH_M_HEAVY_02_HA_A", late ), undefined, "above the worn degree 1 hat" );
	assert.match( lootJunk( "ITEM_CH_M_HEAVY_01_HA_A", late ) ?? "", /below/, "no better than worn" );
	assert.match( lootJunk( "ITEM_CH_M_HEAVY_02_BA_A", late ) ?? "", /below/, "the chest already wears 3" );
	assert.match( lootJunk( "ITEM_CH_BOW_02_A", late ) ?? "", /below/ );
	assert.match( lootJunk( "ITEM_CH_M_HEAVY_02_HA_A", { ...ARCHER, level: 20 } ) ?? "", /below/ );
});
