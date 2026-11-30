/*
===========================================================================

recall.test.ts - which town the return point belongs in

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { townServes } from "../src/recall";

const at = ( x: number, y = 0 ) => ({ x, y, dungeon: false });

test("a town near the farm takes the return point; passing another does not", () => {
	const farm = at( 3000 );
	assert.equal( townServes( farm, at( 3600 ), undefined ), true );
	assert.equal( townServes( farm, at( 9000 ), undefined ), false, "too far to serve it" );
	// Registered at the old town 3400 away: the new one 600 away takes it.
	assert.equal( townServes( farm, at( 3600 ), at( 6400 ) ), true );
	// Passing the old town on the way does not take it back.
	assert.equal( townServes( farm, at( 6400 ), at( 3600 ) ), false );
	assert.equal( townServes( farm, at( 3500 ), at( 3600 ) ), false, "no real gain" );
});
