/*
===========================================================================

mall-purchase-box.test.mjs - the Item Mall's quantity box in the live UI

===========================================================================
*/
import "../helpers/native-source-loader.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { uiFixture } from "../helpers/ui-fixture.mjs";

/*
================
mallState

One badged offer, so the renewal front page lists it.
================
*/
function mallState() {
	const offer = {
		group: 852,
		shop: 2,
		tab: 0,
		slot: 0,
		packageId: 20000,
		name: "Package",
		description: "Description",
		icon: "item/example.ddj",
		silk: 10,
		giftSilk: 0,
		currencyMask: 22,
		allowsPoints: true,
		purchaseLimit: 5,
		itemIds: [ 100 ],
		badge: "new"
	};
	return {
		tabs: [ { shop: 2, tab: 0, category: "MALL_CONSUME", label: "Consumables" } ],
		offers: [ offer ],
		silk: 100,
		earnedSilk: 0,
		earnedTradable: false,
		giftSilk: 0,
		points: 0,
		pending: false,
		revision: 1
	};
}

test("buying selects the quantity, which can be stepped, emptied and retyped", () => {
	const f = uiFixture();
	try {
		let now = 1000;
		const settle = () => {
			for ( let i = 0; i < 20; i++ ) f.ui.step( f.state, now += 50 );
		};
		settle();
		f.state.gameplay = /** @type {any} */ ({ ...f.state.gameplay, itemMall: mallState() });
		f.ui.event( { kind: "key", code: "F10" } );
		settle();
		f.ui.event( { kind: "activate", id: "item-mall-buy:0" } );
		settle();
		const control = id => {
			const found = f.presented()?.controls.find( row => row.id === id );
			assert.ok( found, id );
			return found;
		};
		// What the platform editor sends after a keystroke.
		const type = value =>
			f.ui.event( {
				kind: "edit",
				id: "item-mall-quantity",
				value,
				start: value.length,
				end: value.length,
				composing: false
			} );
		const request = f.presented()?.focusRequest;
		assert.deepEqual( [ request?.id, request?.anchor, request?.caret ], [ "item-mall-quantity", 0, 1 ] );
		assert.equal( control( "item-mall-quantity-up" ).disabled, false );
		f.ui.event( { kind: "activate", id: "item-mall-quantity-up" } );
		settle();
		assert.equal( control( "item-mall-quantity" ).value, "2" );
		type( "" );
		settle();
		assert.equal( control( "item-mall-quantity" ).value, "" );
		assert.equal( control( "item-mall-purchase" ).disabled, true );
		type( "4" );
		settle();
		assert.equal( control( "item-mall-quantity" ).value, "4" );
		assert.equal( control( "item-mall-purchase" ).disabled, false );
		// Enter in the box must not run the search behind it.
		f.ui.event( { kind: "key", code: "Enter" } );
		settle();
		assert.equal( control( "item-mall-quantity" ).value, "4" );
	} finally {
		f.dispose();
	}
});
