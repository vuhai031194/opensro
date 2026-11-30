/*
===========================================================================

scrolls.test.ts - the bag's buff scrolls are read while hunting

The runtime runs against a scripted bag. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { potionSlot } from "../src/actions";
import type { HeadlessClient } from "../src/client";
import { ChatGuard } from "../src/policy";
import { Runtime } from "../src/runtime";
import { scrollSurplus } from "../src/runtime-scrolls";

const MINUTE = 60000;

/*
================
fixture
================
*/
function fixture( bag: readonly (readonly [string, number])[] ) {
	const used: string[] = [];
	const gameplay = {
		inventory: bag.map( ( [codename, quantity], i ) => ({ slot: 13 + i, codename, quantity }) ),
		progression: { level: 36 }
	};
	const client = {
		gameplay,
		note: () => 0,
		lastEventSeq: () => 0,
		// The server takes the scroll, unless the test says it drops it.
		dropped: false,
		command( c: { slot: number; } ) {
			const item = gameplay.inventory[c.slot - 13]!;
			used.push( item.codename );
			if ( !client.dropped ) item.quantity--;
			return 1;
		}
	};
	const rt = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: null,
		character: "Tester"
	} );
	return { rt, used, client };
}

test("every effect that can run beside the others is kept on, one read at a time", () => {
	const { rt, used } = fixture( [
		[ "ITEM_ETC_E051123_HIT_SCROLL", 10 ],
		[ "ITEM_ETC_E051123_AGILITY_SCROLL", 10 ],
		[ "ITEM_MALL_DAMAGE_INC_20P_SCROLL", 5 ],
		[ "ITEM_MALL_DAMAGE_ABS_20P_SCROLL", 5 ],
		[ "ITEM_ETC_E051123_HP500_SCROLL", 5 ]
	] );
	assert.equal( rt.scrollTick( 100000 ), true );
	assert.equal( rt.scrollTick( 105000 ), false, "not looked at again at once" );
	for ( let at = 111000; at <= 144000; at += 11000 ) rt.scrollTick( at );
	// The Trigger scroll holds the hit scroll's state.
	assert.deepEqual( used, [
		"ITEM_ETC_E051123_AGILITY_SCROLL",
		"ITEM_MALL_DAMAGE_INC_20P_SCROLL",
		"ITEM_MALL_DAMAGE_ABS_20P_SCROLL",
		"ITEM_ETC_E051123_HP500_SCROLL"
	] );
	// After its hour the aim scroll is read again.
	assert.equal( rt.scrollTick( 100000 + 61 * MINUTE ), true );
});

test("a read the bag does not show is made again, then waits", () => {
	const { rt, used, client } = fixture( [ [ "ITEM_ETC_E051123_AGILITY_SCROLL", 10 ] ] );
	client.dropped = true;
	for ( let at = 100000; at <= 160000; at += 11000 ) rt.scrollTick( at );
	assert.equal( used.length, 3, "three tries, then it waits" );
	client.dropped = false;
	assert.equal( rt.scrollTick( 160000 + 6 * MINUTE ), true );
	assert.equal( rt.scrollTick( 160000 + 7 * MINUTE ), false, "taken: it runs its hour" );
});

test("without a Trigger scroll the hit and evasion scrolls run together", () => {
	const { rt, used } = fixture( [
		[ "ITEM_ETC_E051123_HIT_SCROLL", 2 ],
		[ "ITEM_ETC_E051123_EVATION_SCROLL", 2 ]
	] );
	rt.scrollTick( 100000 );
	rt.scrollTick( 111000 );
	assert.deepEqual( used, [ "ITEM_ETC_E051123_HIT_SCROLL", "ITEM_ETC_E051123_EVATION_SCROLL" ] );
});

test("more than twenty scrolls of a kind are surplus, the later stacks first", () => {
	const bag = [
		[ "ITEM_ETC_E051123_HIT_SCROLL", 15 ],
		[ "ITEM_ETC_E051123_HIT_SCROLL", 15 ],
		[ "ITEM_ETC_E051123_SPEED_UP_SCROLL", 20 ],
		[ "ITEM_MALL_RETURN_SCROLL_HIGH_SPEED", 50 ]
	].map( ( [codename, quantity], i ) => ({ slot: 13 + i, codename, quantity }) as unknown as InventoryItem );
	assert.deepEqual( scrollSurplus( bag ).map( x => [ x.item.slot, x.quantity ] ), [ [ 14, 10 ] ] );
});

test("the last damage scrolls wait for giants", () => {
	const { rt, used } = fixture( [ [ "ITEM_MALL_DAMAGE_INC_20P_SCROLL", 3 ] ] );
	assert.equal( rt.scrollTick( 100000 ), false );
	assert.equal( used.length, 0 );
});

test("recovery grains are drunk before the mall bag", () => {
	const { client } = fixture( [
		[ "ITEM_MALL_HP_SUPERSET_3_BAG", 900 ],
		[ "ITEM_ETC_HP_SPOTION_01", 50 ]
	] );
	assert.equal( potionSlot( client as unknown as HeadlessClient, "hp" ), 14 );
});
