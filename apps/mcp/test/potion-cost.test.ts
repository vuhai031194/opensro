/*
===========================================================================

potion-cost.test.ts - when an area dear in potions is left

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { noteDrink } from "../src/runtime-supplies";
import { PLAN, scriptedCharacter } from "./reflex-fixture";

test("An area dear in potions is left when they run short or HP fell deep, not with hours of them held", () => {
	// Play, 2026-12-03: 9 a minute with 4,679 held, and the field that paid best was left.
	const leaves = ( held: number, drunkAt: number ) => {
		const { client, runtime } = scriptedCharacter();
		(client as unknown as Record<string, unknown>).localVitals = () => ({ hp: 400, maxHp: 500 });
		const gameplay = client.gameplay as Record<string, unknown>;
		gameplay.progression = { gold: 5000, level: 47 };
		gameplay.inventory = [ { slot: 13, codename: "ITEM_ETC_HP_POTION_01", quantity: held } ];
		const whys: string[] = [];
		(runtime as unknown as Record<string, unknown>).leaveStuckArea = async ( _h: unknown, why: string ) =>
			void whys.push( why );
		const now = Date.now();
		for ( let i = 18; i > 0; i-- ) noteDrink( runtime, drunkAt, now - i * 6000 );
		const h = { plan: PLAN, target: 0, startedAt: now - 600000, potionsAtStart: held, resting: false, restHp: 0 };
		(runtime as unknown as { supplyTick( h: object, now: number ): boolean; }).supplyTick( h, now );
		return whys.length > 0;
	};
	assert.equal( leaves( 4679, 60 ), false );
	assert.equal( leaves( 200, 60 ), true, "22 minutes of them" );
	assert.equal( leaves( 4679, 30 ), true, "HP fell deep" );
});
