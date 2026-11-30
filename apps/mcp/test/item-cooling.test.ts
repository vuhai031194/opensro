/*
===========================================================================

item-cooling.test.ts - an item still cooling down is never benched

A use sent before the cooldown ended is only early: it must not take a
healing item away for ten minutes (runtime-combat.ts itemRefused). No game
server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { itemRefused } from "../src/runtime-combat";

test("Refusals of a cooling item never count toward the bench; others do", () => {
	const benched: string[] = [];
	let counted = 0;
	const runtime = {
		ledger: { count: () => ++counted },
		genericBench: ( key: string ) => void benched.push( key ),
		benchAction: () => {}
	} as unknown as ThisParameterType<typeof itemRefused>;
	for ( let i = 0; i < 5; i++ ) {
		itemRefused.call( runtime, "ITEM_ETC_HP_SPOTION_01", { family: "inventory", code: 0x5b }, i );
	}
	assert.equal( counted, 0 );
	assert.deepEqual( benched, [] );
	for ( let i = 0; i < 3; i++ ) {
		itemRefused.call( runtime, "ITEM_ETC_HP_SPOTION_01", { family: "inventory", code: 0x02 }, i );
	}
	assert.deepEqual( benched, [ "item:ITEM_ETC_HP_SPOTION_01" ] );
});
