/*
===========================================================================

pet-pickup.test.ts - the pet's item list reaches the simulation or the window

Headless, the client hands the pet filter to its own simulation; in the
player's window it sends the list as type pairs, once per window and per
change, with one note. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { HeadlessClient, type WindowSnapshot } from "../src/client";
import { pickupFilter } from "../src/loot";

test("In the player's window the pet list goes as type pairs, once per window and per change, with a note", () => {
	const c = new HeadlessClient( { origin: "http://127.0.0.1:5180", account: "a", password: "p" } );
	try {
		const sent: Record<string, unknown>[] = [];
		const snapshot = {
			session: null,
			gameplay: null,
			entities: [],
			hp: [],
			dead: [],
			simTimeMs: 0,
			berserk: 0
		} as unknown as WindowSnapshot;
		c.attachWindow( message => sent.push( message ), snapshot );
		const bow = pickupFilter( 6 );
		c.petPickupFilter( bow );
		c.petPickupFilter( bow );
		assert.deepEqual( [ ...sent ], [ {
			t: "pet-pickup",
			types: [ [ 1, 1 ], [ 1, 2 ], [ 1, 3 ], [ 10, 1 ], [ 10, 4 ], [ 4, 1 ] ]
		} ] );
		assert.deepEqual(
			c.eventsSince( 0 ).filter( e => e.kind === "hunt" ).map( e => e.text ),
			[ "AI pet pickup: gold, gear, herbs, elixirs, arrows" ]
		);
		// Another weapon: the list changes, so it goes again.
		c.petPickupFilter( pickupFilter( 2 ) );
		assert.equal( sent.length, 2 );
		assert.equal( (sent[1].types as unknown[]).length, 5 );
		// A new window gets it again.
		c.attachWindow( message => sent.push( message ), snapshot );
		c.petPickupFilter( pickupFilter( 2 ) );
		assert.equal( sent.length, 3 );
	} finally {
		c.dispose();
	}
});
