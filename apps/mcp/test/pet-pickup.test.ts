/*
===========================================================================

pet-pickup.test.ts - the pet's item list reaches the simulation

The client hands the pet filter to its own simulation through the
Experimental gameplay slice, once per simulation, entry and change. No
game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SessionCommand } from "@/engine/contracts/session";
import { HeadlessClient } from "../src/client";
import { pickupFilter } from "../src/loot";

test("The pet list goes to the simulation once per change", () => {
	const c = new HeadlessClient( { origin: "http://127.0.0.1:5180", account: "a", password: "p" } );
	try {
		const sent: SessionCommand[] = [];
		c.sessionCommand = command => {
			sent.push( command );
		};
		const bow = pickupFilter( 6 );
		c.petPickupFilter( bow );
		c.petPickupFilter( bow );
		assert.equal( sent.length, 1 );
		const first = sent[0];
		assert.equal( first.kind, "experimental-gameplay" );
		assert.equal( first.kind === "experimental-gameplay" && first.value.petPickupKinds, bow.kinds );
		// Another weapon: the list changes, so it goes again.
		c.petPickupFilter( pickupFilter( 2 ) );
		assert.equal( sent.length, 2 );
	} finally {
		c.dispose();
	}
});
