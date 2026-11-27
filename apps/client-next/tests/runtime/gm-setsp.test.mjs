/*
===========================================================================

gm-setsp.test.mjs - the port's /SETSP console command (GM test cheat)

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import "../helpers/native-source-loader.mjs";

const { gmRequest, gmReply } = await import( "../../src/engine/foundation/gameplay/gm-command.ts" );

/*
================
request
================
*/
test("/SETSP name points sends subcommand 0xFC, the name and the u32 points", () => {
	const frame = gmRequest( "/setsp Tester 10000" );
	assert.equal( frame?.opcode, 0x75b6 );
	const p = frame?.payload ?? new Uint8Array( 0 ), v = new DataView( p.buffer, p.byteOffset, p.byteLength );
	assert.equal( p[0], 0xfc );
	assert.equal( v.getUint16( 1, true ), 6 );
	assert.equal( new TextDecoder().decode( p.subarray( 3, 9 ) ), "Tester" );
	assert.equal( v.getUint32( 9, true ), 10000 );
	assert.equal( p.length, 13 );
});

/*
================
bounds
================
*/
test("/SETSP takes 0 to 10,000,000 and nothing else", () => {
	for ( const line of [ "/SETSP Tester", "/SETSP Tester -1", "/SETSP Tester 1.5", "/SETSP Tester 10000001" ] ) {
		assert.equal( gmRequest( line ), null, line );
	}
	assert.equal( gmRequest( "/SETSP Tester 0" )?.payload.length, 13 );
	assert.equal( gmRequest( "/SETSP Tester 10000000" )?.payload.length, 13 );
});

/*
================
reply
================
*/
test("the /SETSP reply prints the new total or the refusal", () => {
	assert.deepEqual( gmReply( Uint8Array.of( 1, 0xfc, 0x10, 0x27, 0, 0 ) ), {
		console: true,
		text: "-> skill points set to 10000"
	} );
	assert.deepEqual( gmReply( Uint8Array.of( 2, 0xfc ) ), { console: true, text: "Failed. -> SP change refused" } );
});
