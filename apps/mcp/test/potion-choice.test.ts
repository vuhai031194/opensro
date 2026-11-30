/*
===========================================================================

potion-choice.test.ts - the grain or the potion bag, whichever restores
more (actions.ts potionSlot). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { potionSlot } from "../src/actions";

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
