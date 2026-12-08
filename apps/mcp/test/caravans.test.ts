/*
===========================================================================

caravans.test.ts - the trade transports a thief is shown

===========================================================================
*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { caravansText } from "../src/tools-job";

const said = ( r: { content: { text: string; }[]; } ) => r.content.map( c => c.text ).join( "\n" );

test("the caravans are listed nearest first, by alias, stars and place", () => {
	// Region 0x5d87 is sector (135, 93): its origin is map (0, 192).
	const body = {
		caravans: [
			{ alias: "FarOne", stars: 5, regionId: 0x5d87, x: 15000, z: 1000 },
			{ alias: "NearOne", stars: 2, regionId: 0x5d87, x: 1000, z: 1000 },
			{ alias: 7, stars: 1, regionId: 0x5d87, x: 1, z: 1 },
			{ alias: "NoPlace", stars: 1, x: 1, z: 1 }
		]
	};
	const text = said( caravansText( body, undefined, { x: 0, y: 292, dungeon: false } ) as never );
	assert.match( text, /^2 trade transport\(s\) out:/ );
	const near = text.indexOf( "NearOne: 2 star(s) at (100, 292), 100 units off" );
	assert.ok( near > 0 && near < text.indexOf( "FarOne: 5 star(s) at (1500, 292)" ) );
	assert.ok( !text.includes( "7:" ) && !text.includes( "NoPlace" ) );
});

test("a refusal says why, and an empty map says so", () => {
	const refused = caravansText( { ok: true, caravansCode: "NO_SUIT" }, undefined, undefined ) as never as {
		isError?: boolean;
		content: { text: string; }[];
	};
	assert.ok( refused.isError );
	assert.match( said( refused ), /thief suit worn/ );
	assert.match( said( caravansText( undefined, "AI_SHARED_DISABLED", undefined ) as never ), /does not share/ );
	assert.match( said( caravansText( { caravans: [] }, undefined, undefined ) as never ), /No trade transport/ );
});
