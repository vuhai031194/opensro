/*
===========================================================================

copilot.test.ts - the AI co-pilot's socket and the character's handoff

The socket tests speak raw RFC 6455 bytes over a real loopback TCP
connection, as the browser would. The handoff tests drive the Copilot
with a scripted client and runtime and check what each side was told:
who plays the character, when the AI waits, when it signs back in.
No game server needed.

===========================================================================
*/
import type { WorldEvent } from "@/engine/contracts/world";
import { applyWorldEvent } from "../src/client-events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { connect, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import {
	channelKeys,
	Copilot,
	copilotLine,
	copilotOriginAllowed,
	openSealed,
	pairingProof,
	readSnapshot,
	sealText,
	showPairingCode
} from "../src/copilot";
import { HeadlessClient } from "../src/client";
import type { Ctx } from "../src/context";
import { Store } from "../src/store";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFrame, FrameReader, OPCODE_CLOSE, OPCODE_TEXT, ProtocolClose, websocketAccept } from "../src/websocket";

const GAME = "http://127.0.0.1:5180";
// The character's pairing code, and the window's nonce for a connection.
const CODE = "00112233445566778899aabbccddeeff";
const PAGE_NONCE = "a".repeat( 32 );

// ============================================================================
// helpers

/*
================
maskedFrame

A client frame: masked, as every browser sends.
================
*/
function maskedFrame( opcode: number, text: string, fin = true ): Buffer {
	const payload = Buffer.from( text, "utf8" );
	const mask = Buffer.from( [ 1, 2, 3, 4 ] );
	const length = payload.length;
	const head = length < 126 ? 2 : 4;
	const frame = Buffer.alloc( head + 4 + length );
	frame[0] = (fin ? 0x80 : 0) | opcode;
	if ( length < 126 ) frame[1] = 0x80 | length;
	else {
		frame[1] = 0x80 | 126;
		frame.writeUInt16BE( length, 2 );
	}
	mask.copy( frame, head );
	for ( let i = 0; i < length; i++ ) frame[head + 4 + i] = payload[i]! ^ mask[i & 3]!;
	return frame;
}

/*
================
serverFrames

Reads the server's unmasked frames from raw bytes.
================
*/
function serverFrames( bytes: Buffer ): { opcode: number; text: string; }[] {
	const out: { opcode: number; text: string; }[] = [];
	let at = 0;
	while ( at + 2 <= bytes.length ) {
		let length = bytes[at + 1]! & 0x7f, head = 2;
		if ( length === 126 ) {
			length = bytes.readUInt16BE( at + 2 );
			head = 4;
		} else if ( length === 127 ) {
			length = Number( bytes.readBigUInt64BE( at + 2 ) );
			head = 10;
		}
		if ( at + head + length > bytes.length ) break;
		out.push( {
			opcode: bytes[at]! & 0x0f,
			text: bytes.subarray( at + head, at + head + length ).toString( "utf8" )
		} );
		at += head + length;
	}
	return out;
}

/*
================
RawPeer

One browser-side connection: the upgrade request, then frames.
================
*/
class RawPeer {
	private bytes = Buffer.alloc( 0 );
	private headerEnd = -1;
	closed = false;
	// Set by handshake: the connection's keys and each side's last sequence.
	channel: { page: Buffer; mcp: Buffer; sent: number; } | null = null;
	constructor( readonly socket: Socket ) {
		socket.on( "data", ( chunk: Buffer ) => {
			this.bytes = Buffer.concat( [ this.bytes, chunk ] );
			if ( this.headerEnd < 0 ) this.headerEnd = this.bytes.indexOf( "\r\n\r\n" );
		} );
		socket.on( "close", () => this.closed = true );
	}
	static async open( port: number, headers: Record<string, string> ): Promise<RawPeer> {
		const socket = connect( port, "127.0.0.1" );
		await new Promise( resolve => socket.once( "connect", resolve ) );
		const peer = new RawPeer( socket );
		const lines = [
			"GET /copilot HTTP/1.1",
			`Host: 127.0.0.1:${port}`,
			"Upgrade: websocket",
			"Connection: Upgrade",
			"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
			"Sec-WebSocket-Version: 13",
			...Object.entries( headers ).map( ( [k, v] ) => `${k}: ${v}` )
		];
		socket.write( `${lines.join( "\r\n" )}\r\n\r\n` );
		await until( () => peer.headerEnd >= 0 || peer.closed );
		return peer;
	}
	status(): string {
		return this.bytes.subarray( 0, this.bytes.indexOf( "\r\n" ) ).toString();
	}
	send( message: unknown ) {
		const text = JSON.stringify( message );
		const wire = this.channel ? sealText( this.channel.page, ++this.channel.sent, text ) : text;
		this.socket.write( maskedFrame( OPCODE_TEXT, wire ) );
	}
	sendPlain( message: unknown ) {
		this.socket.write( maskedFrame( OPCODE_TEXT, JSON.stringify( message ) ) );
	}
	messages(): Record<string, unknown>[] {
		if ( this.headerEnd < 0 ) return [];
		let sealed = 0;
		return serverFrames( this.bytes.subarray( this.headerEnd + 4 ) ).filter( f => f.opcode === OPCODE_TEXT ).map(
			f => {
				const outer = JSON.parse( f.text ) as Record<string, unknown>;
				if ( typeof outer.m !== "string" || !this.channel ) return outer;
				// Sealed by the MCP: check the seal as the window does.
				const text = openSealed( this.channel.mcp, ++sealed, outer );
				assert.ok( text !== null, "the MCP's message carries a valid seal" );
				return JSON.parse( text ) as Record<string, unknown>;
			}
		);
	}
	close() {
		this.socket.end( maskedFrame( OPCODE_CLOSE, "" ) );
	}
}

async function until( predicate: () => boolean, timeoutMs = 2000 ) {
	const start = Date.now();
	while ( !predicate() ) {
		if ( Date.now() - start > timeoutMs ) throw new Error( "timed out" );
		await new Promise( resolve => setTimeout( resolve, 5 ) );
	}
}

/*
================
scriptedCharacter

A client and runtime that record what the Copilot asks of them.
================
*/
function scriptedCharacter() {
	const calls: string[] = [];
	const holds = new Set<string>();
	const client = {
		link: "local" as "local" | "window" | "none",
		heldByPlayer: false,
		presence: "",
		session: { phase: "world", revision: 1, character: "AIHunter01" } as Record<string, unknown>,
		notes: [] as string[],
		attachWindow( _send: unknown, snapshot: { entities: unknown[]; session: Record<string, unknown>; } ) {
			calls.push( `attach ${snapshot.entities.length}` );
			this.link = "window";
			this.session = snapshot.session;
		},
		ingestWindow( feed: { session?: Record<string, unknown>; } ) {
			if ( feed.session ) this.session = feed.session;
			calls.push( "ingest" );
		},
		detachWindow( why: string ) {
			calls.push( `detach ${why}` );
			this.link = "none";
		},
		sessionReplaced() {
			return /replaced/.test( String( this.session.disconnectMessage ?? "" ) );
		},
		inWorld() {
			return this.session.phase === "world";
		},
		restartLocal() {
			calls.push( "restart" );
			this.link = "local";
		},
		async signIn() {
			calls.push( "sign-in" );
		},
		async enterWorld( name: string ) {
			calls.push( `enter ${name}` );
		},
		note( kind: string, text: string ) {
			this.notes.push( `${kind}: ${text}` );
		},
		eventsSince() {
			return [ { seq: 1, at: 0, kind: "kill", text: "Mangnyang was killed" } ];
		},
		lastEventSeq() {
			return 0;
		}
	};
	const runtime = {
		character: "AIHunter01",
		hold( reason: string ) {
			holds.add( reason );
			calls.push( `hold ${reason}` );
		},
		release( reason: string ) {
			holds.delete( reason );
			calls.push( `release ${reason}` );
		},
		held() {
			return holds.size > 0;
		},
		huntSummary() {
			return "hunting (1.0 min, 2 kills, fighting Mangnyang)";
		}
	};
	const records = new Map<string, unknown>();
	const store = {
		renewed: false,
		records,
		loadRecord( kind: string, character: string ) {
			return records.get( `${kind}/${character}` );
		},
		saveRecord( kind: string, character: string, value: unknown ) {
			records.set( `${kind}/${character}`, value );
		},
		copilotCode( _character: string, renew = false ) {
			if ( renew ) this.renewed = true;
			return this.renewed ? "f".repeat( 32 ) : CODE;
		}
	};
	const ctx = { session: { client, runtime }, store } as unknown as Ctx;
	return { calls, holds, client, runtime, ctx };
}

/*
================
signedInElsewhere

The window's login replaced the AI's headless session.
================
*/
function signedInElsewhere( client: { session: Record<string, unknown>; } ) {
	client.session = {
		phase: "disconnected",
		revision: 2,
		disconnectMessage: "This session was replaced by another login."
	};
}

/*
================
withCopilot

A Copilot behind a real HTTP server on a free loopback port.
================
*/
async function withCopilot(
	ctx: Ctx,
	returnGraceMs: number,
	body: ( port: number, copilot: Copilot ) => Promise<void>
) {
	const copilot = new Copilot( ctx, { gameOrigin: GAME, extraOrigins: [], returnGraceMs } );
	const server: Server = createServer( ( _req, res ) => res.end() );
	let port = 0;
	server.on( "upgrade", ( req, socket, head ) => copilot.upgrade( req, socket, head, port ) );
	await new Promise<void>( resolve => server.listen( 0, "127.0.0.1", () => resolve() ) );
	port = (server.address() as AddressInfo).port;
	try {
		await body( port, copilot );
	} finally {
		copilot.stop();
		server.closeAllConnections();
		await new Promise( resolve => server.close( resolve ) );
	}
}

/*
================
handshake

The window's side of hello: check the MCP's proof, prove the code back.
Resolves with what the MCP answered ("welcome" or "bye").
================
*/
async function handshake( peer: RawPeer, character = "AIHunter01", code = CODE ): Promise<string> {
	peer.send( { t: "hello", v: 2, character, nonce: PAGE_NONCE } );
	await until( () => peer.messages().some( m => m.t === "welcome" || m.t === "bye" ) );
	const welcome = peer.messages().find( m => m.t === "welcome" );
	if ( !welcome ) return "bye";
	const mcpNonce = String( welcome.nonce );
	assert.equal( welcome.proof, pairingProof( CODE, "mcp", PAGE_NONCE, mcpNonce, character ) );
	peer.send( { t: "auth", proof: pairingProof( code, "page", PAGE_NONCE, mcpNonce, character ) } );
	peer.channel = { ...channelKeys( code, PAGE_NONCE, mcpNonce, character ), sent: 0 };
	return "welcome";
}

function tick( copilot: Copilot ) {
	(copilot as unknown as { tick(): void; }).tick();
}

const SNAPSHOT = {
	t: "snapshot",
	session: { phase: "world", revision: 4, character: "AIHunter01" },
	gameplay: { localGid: 5, revision: 1 },
	entities: [ { gid: 5, kind: "local-player", regionId: 24998, x: 1, y: 0, z: 2 }, { gid: "bad" } ],
	hp: [ [ 5, 100 ], [ "x", 1 ] ],
	dead: [],
	simTimeMs: 1000,
	berserk: 4
};

// ============================================================================
// the socket

test("The handshake answers the RFC's sample key", () => {
	assert.equal( websocketAccept( "dGhlIHNhbXBsZSBub25jZQ==" ), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=" );
});

test("Masked frames are read whole, even split across chunks", () => {
	const reader = new FrameReader();
	const bytes = Buffer.concat( [ maskedFrame( OPCODE_TEXT, "hel", false ), maskedFrame( 0, "lo" ) ] );
	assert.deepEqual( reader.push( bytes.subarray( 0, 5 ) ), [] );
	const frames = reader.push( bytes.subarray( 5 ) );
	assert.deepEqual( frames.map( f => [ f.fin, f.opcode, f.payload.toString() ] ), [
		[ false, OPCODE_TEXT, "hel" ],
		[ true, 0, "lo" ]
	] );
});

test("An unmasked client frame breaks the protocol", () => {
	assert.throws( () => new FrameReader().push( encodeFrame( OPCODE_TEXT, Buffer.from( "x" ) ) ), ProtocolClose );
});

test("Server frames carry 7-, 16- and 64-bit lengths", () => {
	for ( const size of [ 125, 126, 70000 ] ) {
		const frames = serverFrames( encodeFrame( OPCODE_TEXT, Buffer.alloc( size, 97 ) ) );
		assert.equal( frames[0]!.text.length, size );
	}
});

// ============================================================================
// who may connect

test("Only the game's own origin may open the co-pilot socket", () => {
	assert.equal( copilotOriginAllowed( "http://127.0.0.1:5180", GAME ), true );
	assert.equal( copilotOriginAllowed( "http://localhost:5180", GAME ), true );
	assert.equal( copilotOriginAllowed( "http://127.0.0.1:5181", GAME ), false );
	assert.equal( copilotOriginAllowed( "https://evil.example", GAME ), false );
	assert.equal( copilotOriginAllowed( "null", GAME ), false );
	assert.equal( copilotOriginAllowed( undefined, GAME ), false );
	assert.equal( copilotOriginAllowed( "https://192.168.0.2:5181", "https://192.168.0.2:5181" ), true );
	assert.equal( copilotOriginAllowed( "https://lan.test", GAME, [ "https://lan.test" ] ), true );
});

test("A snapshot is taken only for this character, in the world", () => {
	const snapshot = readSnapshot( SNAPSHOT, "aihunter01" );
	assert.equal( snapshot?.entities.length, 1 );
	assert.deepEqual( snapshot?.hp, [ [ 5, 100 ] ] );
	assert.equal( snapshot?.berserk, 4, "the window's Berserk gauge comes along" );
	assert.equal(
		readSnapshot( { ...SNAPSHOT, berserk: 9 }, "aihunter01" )?.berserk,
		0,
		"out of range reads as empty"
	);
	assert.equal( readSnapshot( SNAPSHOT, "AI_Buddy" ), null );
	assert.equal( readSnapshot( { ...SNAPSHOT, session: { phase: "character-select" } }, "AIHunter01" ), null );
});

test("The window's line says what the AI does and the latest news", () => {
	const events = [
		{ seq: 1, at: 0, kind: "kill", text: "Mangnyang was killed" },
		{ seq: 2, at: 0, kind: "player-near", text: "Player X appeared nearby" }
	];
	assert.equal( copilotLine( "hunting (1 min)", events ), "Hunting (1 min) · Mangnyang was killed" );
	assert.equal( copilotLine( "idle", [] ), "Idle" );
	assert.ok( copilotLine( "x".repeat( 400 ), [] ).length <= 200 );
});

test("A page from another origin is refused before the handshake", async () => {
	const { ctx } = scriptedCharacter();
	await withCopilot( ctx, 1000, async port => {
		const peer = await RawPeer.open( port, { Origin: "https://evil.example" } );
		assert.match( peer.status(), /403/ );
	} );
});

// ============================================================================
// the handoff

test("The player's window plays the character, takes the controls and hands them back", async () => {
	const { ctx, calls, client, holds } = scriptedCharacter();
	await withCopilot( ctx, 60000, async ( port, copilot ) => {
		const other = await RawPeer.open( port, { Origin: GAME } );
		assert.match( other.status(), /101/ );
		// While the AI plays the character itself, no window takes it.
		assert.equal( await handshake( other ), "bye" );
		assert.ok( !calls.includes( "attach 1" ) );
		signedInElsewhere( client );
		const third = await RawPeer.open( port, { Origin: GAME } );
		assert.equal( await handshake( third, "AI_Buddy" ), "bye" );

		const peer = await RawPeer.open( port, { Origin: "http://localhost:5180" } );
		assert.equal( await handshake( peer ), "welcome" );
		peer.send( SNAPSHOT );
		peer.send( { t: "control", ai: true } );
		await until( () => calls.includes( "attach 1" ) );
		assert.deepEqual( calls.slice( 0, 3 ), [ "hold away", "attach 1", "release away" ] );
		await until( () => peer.messages().some( m => m.t === "status" ) );
		assert.match( String( peer.messages().find( m => m.t === "status" )!.line ), /^Hunting/ );

		assert.match( String( peer.messages().find( m => m.t === "status" )!.line ), /Mangnyang was killed/ );

		peer.send( { t: "control", ai: false } );
		await until( () => client.heldByPlayer );
		assert.ok( holds.has( "player" ) );
		// Paused, the window hears why, not the hunt's stale news.
		await until( () => !/·/.test( String( peer.messages().filter( m => m.t === "status" ).at( -1 )!.line ) ) );
		peer.send( { t: "control", ai: true } );
		await until( () => !client.heldByPlayer );
		assert.ok( !holds.has( "player" ) );

		tick( copilot );
		assert.match( client.presence, /AI plays while the player watches/ );
	} );
});

test("A new process joins the window it played before, and saves the catalogue it needs", async () => {
	const { ctx, calls, client } = scriptedCharacter();
	const records = (ctx.store as unknown as { records: Map<string, unknown>; }).records;
	await withCopilot( ctx, 60000, async ( port, copilot ) => {
		// Nothing saved yet: a sign-in as before.
		assert.equal( copilot.canJoin( "AIHunter01" ), false );
		(client as unknown as { gameplay: unknown; }).gameplay = { skillCatalog: [ { id: 1 } ] };
		tick( copilot );
		assert.deepEqual( records.get( "catalog/AIHunter01" ), [ { id: 1 } ] );
		// A catalogue alone is not enough: no window was ever joined.
		assert.equal( copilot.canJoin( "AIHunter01" ), false );

		signedInElsewhere( client );
		const peer = await RawPeer.open( port, { Origin: GAME } );
		assert.equal( await handshake( peer ), "welcome" );
		peer.send( SNAPSHOT );
		await until( () => calls.includes( "attach 1" ) );
		assert.equal( copilot.canJoin( "AIHunter01" ), true );
		assert.equal( await copilot.waitForWindow( 500 ), true );
	} );
});

test("Waiting for a window that never comes gives up", async () => {
	const { ctx } = scriptedCharacter();
	await withCopilot( ctx, 60000, async ( _port, copilot ) => {
		assert.equal( await copilot.waitForWindow( 300 ), false );
	} );
});

test("A closed window hands the character back to the AI after the grace", async () => {
	const { ctx, calls, client, holds } = scriptedCharacter();
	signedInElsewhere( client );
	await withCopilot( ctx, 1, async ( port, copilot ) => {
		const peer = await RawPeer.open( port, { Origin: GAME } );
		assert.equal( await handshake( peer ), "welcome" );
		peer.send( SNAPSHOT );
		await until( () => client.link === "window" );
		peer.close();
		await until( () => client.link === "none" );
		assert.ok( holds.has( "away" ) );
		await new Promise( resolve => setTimeout( resolve, 5 ) );
		tick( copilot );
		await until( () => calls.includes( "enter AIHunter01" ) );
		await until( () => !holds.has( "away" ) );
		assert.deepEqual( calls.slice( -4 ), [ "restart", "sign-in", "enter AIHunter01", "release away" ] );
	} );
});

test("A window replaced by a newer login, or turned off, leaves the AI waiting", async () => {
	for ( const ending of [ "replaced", "park" ] ) {
		const { ctx, calls, client, holds } = scriptedCharacter();
		signedInElsewhere( client );
		await withCopilot( ctx, 1, async ( port, copilot ) => {
			const peer = await RawPeer.open( port, { Origin: GAME } );
			assert.equal( await handshake( peer ), "welcome" );
			peer.send( SNAPSHOT );
			await until( () => client.link === "window" );
			if ( ending === "park" ) peer.send( { t: "park" } );
			else {
				peer.send( {
					t: "session",
					state: {
						phase: "disconnected",
						revision: 5,
						disconnectMessage: "This session was replaced by another login."
					}
				} );
			}
			peer.close();
			await until( () => client.link === "none" );
			await new Promise( resolve => setTimeout( resolve, 5 ) );
			tick( copilot );
			assert.ok( holds.has( "away" ), ending );
			assert.ok( !calls.includes( "sign-in" ), ending );
		} );
	}
});

test("Both sides prove the pairing code; the proofs match the window's own (pinned)", () => {
	// The same value the window's SHA-256/HMAC computes (client copilot.test.mjs).
	assert.equal(
		pairingProof( CODE, "mcp", PAGE_NONCE, "b".repeat( 32 ), "AIHunter01" ),
		"cd040af1511a4a61f80e1c0734124be855239451383fbbcbf2862fa8398f1e57"
	);
	assert.equal( showPairingCode( CODE ), "0011-2233-4455-6677-8899-aabb-ccdd-eeff" );
});

test("A character's pairing code survives a restart until it is renewed", () => {
	const dir = mkdtempSync( join( tmpdir(), "sro-mcp-store-" ) );
	try {
		const code = new Store( dir ).copilotCode( "AI_Buddy" );
		assert.match( code, /^[0-9a-f]{32}$/ );
		const restarted = new Store( dir );
		assert.equal( restarted.copilotCode( "ai_buddy" ), code );
		const renewed = restarted.copilotCode( "AI_Buddy", true );
		assert.notEqual( renewed, code );
		assert.equal( new Store( dir ).copilotCode( "AI_Buddy" ), renewed );
	} finally {
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("A window that cannot prove the code is closed before it reaches the character", async () => {
	const { ctx, calls, client } = scriptedCharacter();
	signedInElsewhere( client );
	await withCopilot( ctx, 60000, async port => {
		const impostor = await RawPeer.open( port, { Origin: GAME } );
		assert.equal( await handshake( impostor, "AIHunter01", "f".repeat( 32 ) ), "welcome" );
		impostor.send( SNAPSHOT );
		await until( () => impostor.closed );
		assert.ok( !calls.some( call => call.startsWith( "attach" ) ) );
		// A page from before pairing is told to refresh.
		const old = await RawPeer.open( port, { Origin: GAME } );
		old.send( { t: "hello", v: 1, character: "AIHunter01" } );
		await until( () => old.messages().some( m => m.t === "bye" ) );
		assert.match( String( old.messages().find( m => m.t === "bye" )!.why ), /refresh/ );
		// A hello that never proves anything does not hold the place.
		const idle = await RawPeer.open( port, { Origin: GAME } );
		idle.send( { t: "hello", v: 2, character: "AIHunter01", nonce: PAGE_NONCE } );
		await until( () => idle.messages().some( m => m.t === "welcome" ) );
		const real = await RawPeer.open( port, { Origin: GAME } );
		assert.equal( await handshake( real ), "welcome" );
		real.send( SNAPSHOT );
		await until( () => calls.includes( "attach 1" ) );
	} );
});

test("A new pairing code lets go of the window and refuses the old code", async () => {
	const { ctx, calls, client } = scriptedCharacter();
	signedInElsewhere( client );
	await withCopilot( ctx, 60000, async ( port, copilot ) => {
		const peer = await RawPeer.open( port, { Origin: GAME } );
		assert.equal( await handshake( peer ), "welcome" );
		peer.send( SNAPSHOT );
		await until( () => calls.includes( "attach 1" ) );
		assert.equal( copilot.renewCode( "AIHunter01" ), "f".repeat( 32 ) );
		await until( () => peer.closed );
		assert.ok( peer.messages().some( m => m.t === "bye" ) );
		// The window still holds the old code: the MCP's proof no longer matches it.
		const again = await RawPeer.open( port, { Origin: GAME } );
		again.send( { t: "hello", v: 2, character: "AIHunter01", nonce: PAGE_NONCE } );
		await until( () => again.messages().some( m => m.t === "welcome" ) );
		const welcome = again.messages().find( m => m.t === "welcome" )!;
		assert.notEqual(
			welcome.proof,
			pairingProof( CODE, "mcp", PAGE_NONCE, String( welcome.nonce ), "AIHunter01" )
		);
	} );
});

test("After the proof, a message that is not sealed in sequence ends the link", async () => {
	const { ctx, calls, client } = scriptedCharacter();
	signedInElsewhere( client );
	await withCopilot( ctx, 60000, async port => {
		// A relay that passed the handshake through but then speaks plainly.
		const relayed = await RawPeer.open( port, { Origin: GAME } );
		assert.equal( await handshake( relayed ), "welcome" );
		relayed.sendPlain( SNAPSHOT );
		await until( () => relayed.closed );
		assert.ok( !calls.some( call => call.startsWith( "attach" ) ) );
		// A replayed sealed message (the same sequence twice) is cut off too.
		const replay = await RawPeer.open( port, { Origin: GAME } );
		assert.equal( await handshake( replay ), "welcome" );
		replay.send( SNAPSHOT );
		await until( () => calls.includes( "attach 1" ) );
		replay.channel!.sent--;
		replay.send( { t: "control", ai: false } );
		await until( () => replay.closed );
		assert.ok( !client.heldByPlayer );
	} );
});

test("A new pairing code also ends a handshake begun under the old one", async () => {
	const { ctx, calls, client } = scriptedCharacter();
	signedInElsewhere( client );
	await withCopilot( ctx, 60000, async ( port, copilot ) => {
		// Welcomed under the old code, but not yet proven back.
		const midway = await RawPeer.open( port, { Origin: GAME } );
		midway.send( { t: "hello", v: 2, character: "AIHunter01", nonce: PAGE_NONCE } );
		await until( () => midway.messages().some( m => m.t === "welcome" ) );
		const welcome = midway.messages().find( m => m.t === "welcome" )!;
		copilot.renewCode( "AIHunter01" );
		await until( () => midway.closed );
		// Its old-code proof finishes nothing.
		assert.ok( !calls.some( call => call.startsWith( "attach" ) ) );
		assert.equal( typeof welcome.nonce, "string" );
	} );
});

test("A headless session another login replaced waits instead of signing in again", async () => {
	const { ctx, client, holds, calls } = scriptedCharacter();
	await withCopilot( ctx, 1, async ( _port, copilot ) => {
		tick( copilot );
		client.session = {
			phase: "disconnected",
			revision: 2,
			disconnectMessage: "This session was replaced by another login."
		};
		tick( copilot );
		assert.ok( holds.has( "away" ) );
		assert.match( client.notes.at( -1 ) ?? "", /signed in from another window/ );
		tick( copilot );
		assert.ok( !calls.includes( "sign-in" ) );
	} );
});

test("The Berserk gauge is what orb-gauge says; the HUD's orb-clear after it leaves it", () => {
	// No simulation is started: only the world-event fold is driven.
	const c = Object.create( HeadlessClient.prototype ) as HeadlessClient;
	const apply = ( event: object ) => applyWorldEvent.call( c, event as WorldEvent );
	apply( { kind: "orb-gauge", value: 3 } );
	apply( { kind: "orb-clear" } );
	assert.equal( c.berserkGauge(), 3 );
	apply( { kind: "orb-gauge", value: 9 } );
	assert.equal( c.berserkGauge(), 3, "a value off the HUD's five orbs is ignored" );
	apply( { kind: "orb-gauge", value: 0 } );
	assert.equal( c.berserkGauge(), 0, "fired: empty" );
});
