/*
===========================================================================

stay.test.ts - a hunt told to stay on monsters long outgrown, and a quest
whose NPC is not reached (runtime-field.ts, quest-duty.ts). No game server
needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { stillPays } from "../src/outgrown";
import { stayOutgrown } from "../src/runtime-stay";
import { unreachedWait } from "../src/quest-duty";

test("A stay hunt is spoken of only when its monsters are far under the character", () => {
	assert.equal( stayOutgrown( 14, 10 ), undefined );
	assert.match( stayOutgrown( 14, 2.1 ) ?? "", /average level 2 and you are level 14.*without stay/ );
	// Told a level ahead: at 90 the field of level 83 fell from 8.3 million a minute to 1.5.
	assert.match( stayOutgrown( 89, 83 ) ?? "", /from level 90 a kill here pays 0\.4/ );
	assert.match( stayOutgrown( 90, 83 ) ?? "", /a kill here pays 0\.4 of its EXP or less\. Start/ );
});

test("A quest NPC not reached twice waits hours, not minutes", () => {
	assert.equal( unreachedWait( 1 ), 5 * 60000 );
	assert.equal( unreachedWait( 2 ), 2 * 60 * 60000 );
});

test("An outgrown field is kept while it still pays the best known and is not far behind", () => {
	assert.equal( stillPays( 3.2, 1_600_000, 1_600_000 ), true );
	assert.equal( stillPays( 3.2, 1_000_000, 1_600_000 ), false, "it pays less now" );
	assert.equal( stillPays( 6, 1_600_000, 1_600_000 ), false, "too far behind" );
	assert.equal( stillPays( 3, undefined, 1_600_000 ), false, "not measured" );
});
