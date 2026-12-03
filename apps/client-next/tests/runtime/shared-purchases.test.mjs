/*
===========================================================================

shared-purchases.test.mjs - a purchase another client of the character made

Port-only, not native (SRO_CHARACTER_KEYS). A viewer sees the receipts of
purchases it never asked for. Refused, each one made it ask for the whole
state again and the playing client enter again: watching an AI that shops,
the page loaded every 40 seconds (owner, 2026-12-03). While the character is
shared, the goods are taken as they are delivered and the receipt passes;
alone, both stay the errors they were.

===========================================================================
*/
import test from "node:test";
import assert from "node:assert/strict";
import "../helpers/native-source-loader.mjs";
const { createInventory } = await import(
	"../../src/engine/runtime/simulation/worker/session/world/gameplay/inventory/inventory.ts"
);

const ITEM_MOVE_RESPONSE = 0xb06d, SHOP_INVENTORY = 12, MALL = 15;
const POTIONS = { slot: 13, refObjId: 3630, typeFlags: 0x8ec, name: "Potion", body: [ 46, 14, 0, 0, 20, 0 ] };
const MALL_RECEIPT = Uint8Array.of( 1, 24, 84, 3, 2, 3, 4, 1, 13, 2, 0 );
const SHOP_RECEIPT = Uint8Array.of( 1, 8, 1, 8, 1, 13, 20, 0 );

/*
================
json
================
*/
function json( value ) {
	return new TextEncoder().encode( JSON.stringify( value ) );
}

/*
================
bag
================
*/
function bag( sharing ) {
	const owner = createInventory( () => {} );
	owner.bootstrap( { inventorySlotCount: 109, equipmentSlotCount: 13 } );
	owner.sharing( sharing );
	return owner;
}

const shopDelivery = () => json( { version: 1, npc: 0, tab: 0, slot: 0, quantity: 0, items: [ POTIONS ] } );

test("a follower takes the goods the server shows it, and lets the receipts pass", () => {
	for ( const receipt of [ SHOP_RECEIPT, MALL_RECEIPT ] ) {
		const owner = bag( true );
		owner.receive( SHOP_INVENTORY, shopDelivery() );
		assert.equal( owner.state().inventory[0].quantity, 20 );
		owner.receive( ITEM_MOVE_RESPONSE, receipt );
		assert.equal( owner.state().inventory[0].quantity, 20 );
	}
});

test("a receipt whose goods were never shown changes nothing and ends nothing", () => {
	const owner = bag( true );
	owner.receive( ITEM_MOVE_RESPONSE, SHOP_RECEIPT );
	owner.receive( ITEM_MOVE_RESPONSE, MALL_RECEIPT );
	assert.equal( owner.state().inventory.length, 0 );
});

test("the playing client takes the goods of a purchase its co-operator made in the mall", () => {
	const owner = bag( true );
	owner.receive(
		MALL,
		json( { version: 1, silk: 45, giftSilk: 0, points: 0, tabs: [], offers: [], items: [ POTIONS ] } )
	);
	assert.equal( owner.state().inventory[0].quantity, 20 );
	owner.receive( ITEM_MOVE_RESPONSE, MALL_RECEIPT );
});

test("alone, an answer to no request is still refused", () => {
	assert.throws( () => bag( false ).receive( SHOP_INVENTORY, shopDelivery() ), /Unexpected shop inventory/ );
	assert.throws( () => bag( false ).receive( ITEM_MOVE_RESPONSE, SHOP_RECEIPT ), /matching inventory snapshot/ );
	assert.throws( () => bag( false ).receive( ITEM_MOVE_RESPONSE, MALL_RECEIPT ), /lacks delivery/ );
});
