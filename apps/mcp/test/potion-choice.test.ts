/*
===========================================================================

potion-choice.test.ts - the grain or the potion bag, whichever restores
more (actions.ts potionSlot). No game server needed.

===========================================================================
*/
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { noteDrink, potionSlot, runningPotion } from "../src/actions";
import { potionGrowth } from "../src/surplus";
import { hpLine } from "../src/runtime-shared";

test("A grain goes first until the held bag restores more of the pool than it", () => {
	const at = ( maxHp: number ) =>
		({
			gameplay: {
				inventory: [
					{ slot: 13, codename: "ITEM_MALL_HP_SUPERSET_5_BAG", quantity: 900 },
					{ slot: 14, codename: "ITEM_ETC_HP_SPOTION_01", quantity: 16 }
				]
			},
			localVitals: () => ({ maxHp, maxMp: 100 })
		}) as unknown as Parameters<typeof potionSlot>[0];
	assert.equal( potionSlot( at( 4000 ), "hp" ), 14, "a quarter of 4000 beats 820" );
	assert.equal( potionSlot( at( 2383 ), "hp" ), 13, "820 beats a quarter of 2383" );
	// The grain on its cooldown: the bag is drunk meanwhile (playtest, 2026-11-30: MP sat at 0 for
	// 45 s of a giant fight behind a grain's cooldown).
	assert.equal( potionSlot( at( 4000 ), "hp", false, slot => slot === 14 ), 13 );
});

test("Without a mall bag the potion that restores most goes first, not the first in the bag", () => {
	// Playtest, 2026-11-30: a level-54 hybrid drank 220-HP potions 12-19 times against giants at 3,600 HP.
	const bag = ( maxHp: number, ...codenames: string[] ) =>
		({
			gameplay: { inventory: codenames.map( ( codename, i ) => ({ slot: 13 + i, codename, quantity: 50 }) ) },
			localVitals: () => ({ maxHp, maxMp: 100 })
		}) as unknown as Parameters<typeof potionSlot>[0];
	assert.equal( potionSlot( bag( 3600, "ITEM_ETC_HP_POTION_02", "ITEM_ETC_HP_POTION_05" ), "hp" ), 14 );
	assert.equal(
		potionSlot( bag( 3600, "ITEM_ETC_HP_POTION_05", "ITEM_ETC_HP_SPOTION_01" ), "hp" ),
		14,
		"900 beats 820"
	);
	assert.equal(
		potionSlot( bag( 1200, "ITEM_ETC_HP_SPOTION_01", "ITEM_ETC_HP_POTION_04" ), "hp" ),
		14,
		"570 beats 300"
	);
	assert.equal( potionSlot( bag( 3600, "ITEM_ETC_ALL_HERB_01", "ITEM_ETC_ALL_POTION_03" ), "mp" ), 14 );
});

test("A potion grows with the drinker's STR and level, as the server counts it; a grain does not", () => {
	// internal/game/action/potionamount.go: (stat/416 + 1) * 1.02^(level-1) * base.
	assert.equal( potionGrowth( 1, 0 ), 1 );
	assert.ok( Math.abs( potionGrowth( 54, 208 ) - 1.5 * 1.02 ** 53 ) < 1e-9 );
	// Playtest, 2026-11-30: at level 54, 3,600 HP, grains of ~900 were drunk beside X-large potions of ~3,400.
	const keeper = {
		gameplay: {
			progression: { level: 54, stats: { strength: 208, intellect: 40 } },
			inventory: [
				{ slot: 13, codename: "ITEM_ETC_HP_SPOTION_01", quantity: 50 },
				{ slot: 14, codename: "ITEM_ETC_HP_POTION_05", quantity: 50 }
			]
		},
		localVitals: () => ({ maxHp: 3600, maxMp: 1000 })
	} as unknown as Parameters<typeof potionSlot>[0];
	assert.equal( potionSlot( keeper, "hp" ), 14 );
	assert.equal( potionSlot( keeper, "hp", false, slot => slot === 14 ), 13, "the grain while the potion cools" );
});

test("The default HP line rises to 65% from level 45; a line the player set stays", () => {
	// Playtest, 2026-11-30: a level-50 hybrid in light armour fell to 13% between two drinks.
	assert.equal( hpLine( 50, 44 ), 50 );
	assert.equal( hpLine( 50, 45 ), 65 );
	assert.equal( hpLine( 40, 60 ), 40 );
	assert.equal( hpLine( 70, 60 ), 70 );
});

test("A potion of a fixed amount runs four seconds, a grain at once: meanwhile only the grain is worth drinking", () => {
	// Server item/recovery/queue.go: five one-second steps, one potion at a time a gauge; a grain all at once.
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const c = {} as Parameters<typeof noteDrink>[0];
		noteDrink( c, "ITEM_ETC_HP_POTION_05" );
		assert.equal( runningPotion( c, "ITEM_ETC_HP_POTION_05" ), true );
		assert.equal( runningPotion( c, "ITEM_MALL_HP_SUPERSET_5_BAG" ), true, "every HP potion waits its turn" );
		assert.equal( runningPotion( c, "ITEM_ETC_HP_SPOTION_01" ), false, "a grain heals at once" );
		assert.equal( runningPotion( c, "ITEM_ETC_MP_POTION_05" ), false, "the MP gauge is its own" );
		noteDrink( c, "ITEM_ETC_HP_SPOTION_01" );
		mock.timers.tick( 4000 );
		assert.equal( runningPotion( c, "ITEM_ETC_HP_POTION_05" ), false, "its run is over" );
	} finally {
		mock.timers.reset();
	}
});

test("A vigor potion drunk for HP holds no MP potion back", () => {
	// sro-62, 2026-12-01: vigor drunk at the 65% HP line kept MP at 13 of 1,820, 722 X-large MP potions unused.
	const forHp = {} as Parameters<typeof noteDrink>[0];
	noteDrink( forHp, "ITEM_ETC_ALL_POTION_02", "hp" );
	assert.equal( runningPotion( forHp, "ITEM_ETC_HP_POTION_05" ), true );
	assert.equal( runningPotion( forHp, "ITEM_ETC_MP_POTION_05" ), false );
	// Drunk by hand or by a rule, for no gauge in particular: both wait.
	const byHand = {} as Parameters<typeof noteDrink>[0];
	noteDrink( byHand, "ITEM_ETC_ALL_POTION_02" );
	assert.equal( runningPotion( byHand, "ITEM_ETC_MP_POTION_05" ), true );
});
