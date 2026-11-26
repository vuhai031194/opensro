/*
===========================================================================

copilot-pairing.ts - the AI co-pilot's pairing proof: HMAC-SHA-256

Port-only, not native (the AI co-pilot, copilot.ts). The window and the
local Silkroad MCP share a pairing code (a 128-bit key the MCP made and
the player pasted here once). Before any game state leaves this window,
each side proves it holds the code with an HMAC over both sides' fresh
nonces; the code itself never crosses the socket, so a process that only
squats the port learns nothing it can replay. Every later message, both
ways, is sealed: a sequence number and an HMAC under a key of its
direction derived from the code and both nonces, so a process relaying
a real handshake cannot change, insert, replay or reorder a message (it
can still read the stream; there is no encryption).

SHA-256 is written out here because Web Crypto only answers through a
promise, and the co-pilot runs inside the frame without async work. The
messages are a few dozen bytes, a handful of times per connection.

===========================================================================
*/

// FIPS 180-4 round constants.
const K = new Uint32Array( [
	0x428a2f98,
	0x71374491,
	0xb5c0fbcf,
	0xe9b5dba5,
	0x3956c25b,
	0x59f111f1,
	0x923f82a4,
	0xab1c5ed5,
	0xd807aa98,
	0x12835b01,
	0x243185be,
	0x550c7dc3,
	0x72be5d74,
	0x80deb1fe,
	0x9bdc06a7,
	0xc19bf174,
	0xe49b69c1,
	0xefbe4786,
	0x0fc19dc6,
	0x240ca1cc,
	0x2de92c6f,
	0x4a7484aa,
	0x5cb0a9dc,
	0x76f988da,
	0x983e5152,
	0xa831c66d,
	0xb00327c8,
	0xbf597fc7,
	0xc6e00bf3,
	0xd5a79147,
	0x06ca6351,
	0x14292967,
	0x27b70a85,
	0x2e1b2138,
	0x4d2c6dfc,
	0x53380d13,
	0x650a7354,
	0x766a0abb,
	0x81c2c92e,
	0x92722c85,
	0xa2bfe8a1,
	0xa81a664b,
	0xc24b8b70,
	0xc76c51a3,
	0xd192e819,
	0xd6990624,
	0xf40e3585,
	0x106aa070,
	0x19a4c116,
	0x1e376c08,
	0x2748774c,
	0x34b0bcb5,
	0x391c0cb3,
	0x4ed8aa4a,
	0x5b9cca4f,
	0x682e6ff3,
	0x748f82ee,
	0x78a5636f,
	0x84c87814,
	0x8cc70208,
	0x90befffa,
	0xa4506ceb,
	0xbef9a3f7,
	0xc67178f2
] );
const BLOCK_BYTES = 64;
const DIGEST_BYTES = 32;
// The pairing code: 16 random bytes, written as 32 hex digits.
export const PAIRING_CODE_HEX = 32;
const encoder = new TextEncoder();

function rotr( x: number, n: number ): number {
	return (x >>> n) | (x << (32 - n));
}

/*
================
sha256

The digest of bytes (FIPS 180-4).
================
*/
export function sha256( bytes: Uint8Array ): Uint8Array {
	const bitLength = bytes.length * 8;
	const padded = new Uint8Array( Math.ceil( (bytes.length + 9) / BLOCK_BYTES ) * BLOCK_BYTES );
	padded.set( bytes );
	padded[bytes.length] = 0x80;
	const view = new DataView( padded.buffer );
	view.setUint32( padded.length - 8, Math.floor( bitLength / 0x100000000 ) );
	view.setUint32( padded.length - 4, bitLength >>> 0 );
	const h = new Uint32Array( [
		0x6a09e667,
		0xbb67ae85,
		0x3c6ef372,
		0xa54ff53a,
		0x510e527f,
		0x9b05688c,
		0x1f83d9ab,
		0x5be0cd19
	] );
	const w = new Uint32Array( 64 );
	for ( let block = 0; block < padded.length; block += BLOCK_BYTES ) {
		for ( let i = 0; i < 16; i++ ) w[i] = view.getUint32( block + i * 4 );
		for ( let i = 16; i < 64; i++ ) {
			const a = w[i - 15]!, b = w[i - 2]!;
			const s0 = rotr( a, 7 ) ^ rotr( a, 18 ) ^ (a >>> 3);
			const s1 = rotr( b, 17 ) ^ rotr( b, 19 ) ^ (b >>> 10);
			w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
		}
		let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, k = h[7]!;
		for ( let i = 0; i < 64; i++ ) {
			const s1 = rotr( e, 6 ) ^ rotr( e, 11 ) ^ rotr( e, 25 );
			const t1 = (k + s1 + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) >>> 0;
			const s0 = rotr( a, 2 ) ^ rotr( a, 13 ) ^ rotr( a, 22 );
			const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
			k = g;
			g = f;
			f = e;
			e = (d + t1) >>> 0;
			d = c;
			c = b;
			b = a;
			a = (t1 + t2) >>> 0;
		}
		h[0] = (h[0]! + a) >>> 0;
		h[1] = (h[1]! + b) >>> 0;
		h[2] = (h[2]! + c) >>> 0;
		h[3] = (h[3]! + d) >>> 0;
		h[4] = (h[4]! + e) >>> 0;
		h[5] = (h[5]! + f) >>> 0;
		h[6] = (h[6]! + g) >>> 0;
		h[7] = (h[7]! + k) >>> 0;
	}
	const out = new Uint8Array( DIGEST_BYTES );
	const outView = new DataView( out.buffer );
	for ( let i = 0; i < 8; i++ ) outView.setUint32( i * 4, h[i]! );
	return out;
}

/*
================
hmacSha256

RFC 2104 with SHA-256.
================
*/
export function hmacSha256( key: Uint8Array, message: Uint8Array ): Uint8Array {
	const block = new Uint8Array( BLOCK_BYTES );
	block.set( key.length > BLOCK_BYTES ? sha256( key ) : key );
	const inner = new Uint8Array( BLOCK_BYTES + message.length );
	const outer = new Uint8Array( BLOCK_BYTES + DIGEST_BYTES );
	for ( let i = 0; i < BLOCK_BYTES; i++ ) {
		inner[i] = block[i]! ^ 0x36;
		outer[i] = block[i]! ^ 0x5c;
	}
	inner.set( message, BLOCK_BYTES );
	outer.set( sha256( inner ), BLOCK_BYTES );
	return sha256( outer );
}

export function toHex( bytes: Uint8Array ): string {
	let out = "";
	for ( const byte of bytes ) out += byte.toString( 16 ).padStart( 2, "0" );
	return out;
}

function fromHex( hex: string ): Uint8Array {
	const out = new Uint8Array( hex.length / 2 );
	for ( let i = 0; i < out.length; i++ ) out[i] = parseInt( hex.slice( i * 2, i * 2 + 2 ), 16 );
	return out;
}

/*
================
pairingCode

The code the player pasted, without the dashes and spaces it is shown
with; null when it is not 32 hex digits.
================
*/
export function pairingCode( text: string ): string | null {
	const hex = text.replace( /[\s-]/g, "" ).toLowerCase();
	return hex.length === PAIRING_CODE_HEX && /^[0-9a-f]+$/.test( hex ) ? hex : null;
}

/*
================
pairingProof

What a side ("mcp" or "page") sends to prove it holds the code: the
HMAC over the role, both nonces and the character, in lower case. The
MCP computes the same string (apps/mcp copilot.ts).
================
*/
export function pairingProof(
	code: string,
	role: "mcp" | "page",
	pageNonce: string,
	mcpNonce: string,
	character: string
): string {
	const message = encoder.encode( `${role}|${pageNonce}|${mcpNonce}|${character.toLowerCase()}` );
	return toHex( hmacSha256( fromHex( code ), message ) );
}

export interface ChannelKeys {
	readonly page: Uint8Array;
	readonly mcp: Uint8Array;
}

/*
================
channelKeys

The two keys of one connection's sealed messages, one per direction
(the MCP derives the same, apps/mcp copilot.ts).
================
*/
export function channelKeys( code: string, pageNonce: string, mcpNonce: string, character: string ): ChannelKeys {
	const key = ( side: string ) =>
		hmacSha256(
			fromHex( code ),
			encoder.encode( `key|${side}|${pageNonce}|${mcpNonce}|${character.toLowerCase()}` )
		);
	return { page: key( "page" ), mcp: key( "mcp" ) };
}

/*
================
sealText / openSealed

A sealed message: { s: sequence, m: the message's JSON text, h: HMAC of
"s|m" }. openSealed returns the text only for the expected sequence and
a matching HMAC.
================
*/
export function sealText( key: Uint8Array, seq: number, text: string ): string {
	return JSON.stringify( { s: seq, m: text, h: toHex( hmacSha256( key, encoder.encode( `${seq}|${text}` ) ) ) } );
}

export function openSealed( key: Uint8Array, expectedSeq: number, outer: Record<string, unknown> ): string | null {
	const { s, m, h } = outer;
	if ( s !== expectedSeq || typeof m !== "string" ) return null;
	return sameProof( h, toHex( hmacSha256( key, encoder.encode( `${s}|${m}` ) ) ) ) ? m : null;
}

/*
================
sameProof

Compares two proofs in time that does not depend on where they differ.
================
*/
export function sameProof( a: unknown, b: string ): boolean {
	if ( typeof a !== "string" || a.length !== b.length ) return false;
	let diff = 0;
	for ( let i = 0; i < b.length; i++ ) diff |= a.charCodeAt( i ) ^ b.charCodeAt( i );
	return diff === 0;
}
