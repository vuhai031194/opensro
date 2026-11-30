/*
===========================================================================

notices-strong.test.ts - which strong monsters and pet buys are worth a word

A giant far under the character, or one just told of, raises no event
(client-events.ts); a pet summon bought under level 5 says so
(tools-mall.ts). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { worthTelling } from "../src/client-events";
import { summonsTooEarly } from "../src/tools-mall";

test("A strong monster is told once, and never when long outgrown", () => {
	const client = {} as Parameters<typeof worthTelling>[0];
	const giant = ( gid: number, level?: number ) => ({ gid, level }) as Parameters<typeof worthTelling>[1];
	assert.equal( worthTelling( client, giant( 7, 1 ), 11, 0 ), false, "ten levels under" );
	assert.equal( worthTelling( client, giant( 8, 9 ), 11, 0 ), true );
	assert.equal( worthTelling( client, giant( 8, 9 ), 11, 60000 ), false, "told a minute ago" );
	assert.equal( worthTelling( client, giant( 9, 9 ), 11, 60000 ), true, "another one" );
	assert.equal( worthTelling( client, giant( 8, 9 ), 11, 6 * 60000 ), true, "five minutes on" );
	assert.equal( worthTelling( client, giant( 10 ), 11, 0 ), true, "level unknown" );
});

test("A pet summon bought under level 5 says when it can be used", () => {
	assert.match( summonsTooEarly( [ "ITEM_COS_P_SQUIRREL_SCROLL" ], 1 ) ?? "", /level 5/ );
	assert.match( summonsTooEarly( [ "ITEM_COS_P_FLUTE_SILK" ], 4 ) ?? "", /level 5/ );
	assert.equal( summonsTooEarly( [ "ITEM_COS_P_SQUIRREL_SCROLL" ], 5 ), undefined );
	assert.equal( summonsTooEarly( [ "ITEM_COS_P_REVIVAL", "ITEM_COS_P_CURE_ALL_01" ], 1 ), undefined );
});
