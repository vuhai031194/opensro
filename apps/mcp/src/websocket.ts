/*
===========================================================================

websocket.ts - the server side of a WebSocket, just enough for the co-pilot

The player's game window talks to this process over one loopback
WebSocket (copilot.ts). Node serves HTTP but has no WebSocket server,
and the co-pilot needs only a small part of RFC 6455: the upgrade
handshake, masked text frames from the page (fragmented or not), ping,
close, and unmasked text frames back. Binary frames and extensions are
refused. A message past MAX_MESSAGE_BYTES closes the socket: the page
is trusted to be the game, not to be small.

===========================================================================
*/
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const HANDSHAKE_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const MAX_CONTROL_PAYLOAD = 125;

export const OPCODE_CONTINUATION = 0x0;
export const OPCODE_TEXT = 0x1;
export const OPCODE_BINARY = 0x2;
export const OPCODE_CLOSE = 0x8;
export const OPCODE_PING = 0x9;
export const OPCODE_PONG = 0xa;

export const CLOSE_NORMAL = 1000;
export const CLOSE_PROTOCOL = 1002;
export const CLOSE_UNSUPPORTED = 1003;
export const CLOSE_TOO_BIG = 1009;

export interface Frame {
	readonly fin: boolean;
	readonly opcode: number;
	readonly payload: Buffer;
}

export interface WebSocketPeer {
	send( text: string ): void;
	close( code?: number ): void;
	isOpen(): boolean;
}

export interface WebSocketHandlers {
	message( text: string ): void;
	closed(): void;
}

/*
================
websocketAccept

The Sec-WebSocket-Accept answer to a client's key (RFC 6455 4.2.2).
================
*/
export function websocketAccept( key: string ): string {
	return createHash( "sha1" ).update( key + HANDSHAKE_GUID ).digest( "base64" );
}

/*
================
encodeFrame

One unmasked, final frame from the server.
================
*/
export function encodeFrame( opcode: number, payload: Buffer ): Buffer {
	const length = payload.length;
	const head = length < 126 ? 2 : length < 0x10000 ? 4 : 10;
	const frame = Buffer.allocUnsafe( head + length );
	frame[0] = 0x80 | opcode;
	if ( length < 126 ) {
		frame[1] = length;
	} else if ( length < 0x10000 ) {
		frame[1] = 126;
		frame.writeUInt16BE( length, 2 );
	} else {
		frame[1] = 127;
		frame.writeBigUInt64BE( BigInt( length ), 2 );
	}
	payload.copy( frame, head );
	return frame;
}

/*
================
FrameReader

Cuts the byte stream into frames. A client frame must be masked and
carry no reserved bits; read() throws a close code when it breaks the
protocol or grows past the message limit.
================
*/
export class FrameReader {
	private buffered: Buffer = Buffer.alloc( 0 );

	push( chunk: Buffer ): Frame[] {
		this.buffered = this.buffered.length ? Buffer.concat( [ this.buffered, chunk ] ) : chunk;
		const frames: Frame[] = [];
		for ( ;; ) {
			const frame = this.next();
			if ( !frame ) return frames;
			frames.push( frame );
		}
	}

	private next(): Frame | null {
		const b = this.buffered;
		if ( b.length < 2 ) return null;
		const fin = (b[0]! & 0x80) !== 0, opcode = b[0]! & 0x0f;
		if ( b[0]! & 0x70 ) throw new ProtocolClose( CLOSE_PROTOCOL );
		if ( !(b[1]! & 0x80) ) throw new ProtocolClose( CLOSE_PROTOCOL );
		let length = b[1]! & 0x7f, offset = 2;
		if ( length === 126 ) {
			if ( b.length < 4 ) return null;
			length = b.readUInt16BE( 2 );
			offset = 4;
		} else if ( length === 127 ) {
			if ( b.length < 10 ) return null;
			const wide = b.readBigUInt64BE( 2 );
			if ( wide > BigInt( MAX_MESSAGE_BYTES ) ) throw new ProtocolClose( CLOSE_TOO_BIG );
			length = Number( wide );
			offset = 10;
		}
		if ( length > MAX_MESSAGE_BYTES ) throw new ProtocolClose( CLOSE_TOO_BIG );
		if ( opcode >= OPCODE_CLOSE && (!fin || length > MAX_CONTROL_PAYLOAD) ) {
			throw new ProtocolClose( CLOSE_PROTOCOL );
		}
		if ( b.length < offset + 4 + length ) return null;
		const mask = b.subarray( offset, offset + 4 );
		const payload = Buffer.from( b.subarray( offset + 4, offset + 4 + length ) );
		for ( let i = 0; i < payload.length; i++ ) payload[i]! ^= mask[i & 3]!;
		this.buffered = b.subarray( offset + 4 + length );
		return { fin, opcode, payload };
	}
}

/*
================
ProtocolClose

Thrown by the reader: the close code the socket ends with.
================
*/
export class ProtocolClose extends Error {
	constructor( readonly code: number ) {
		super( `websocket closed with ${code}` );
	}
}

/*
================
refuseUpgrade

An HTTP answer on the raw socket, then the socket is closed.
================
*/
export function refuseUpgrade( socket: Duplex, status: number, reason: string ) {
	socket.end( `HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n` );
}

/*
================
acceptWebSocket

Answers the upgrade and runs the socket: text messages go to the
handlers whole, pings are answered, a close is echoed. Returns null
(after refusing) when the request is not a version 13 upgrade.
================
*/
export function acceptWebSocket(
	req: IncomingMessage,
	socket: Duplex,
	head: Buffer,
	handlers: ( peer: WebSocketPeer ) => WebSocketHandlers
): WebSocketPeer | null {
	const key = req.headers["sec-websocket-key"];
	if (
		req.method !== "GET" || String( req.headers.upgrade ).toLowerCase() !== "websocket" ||
		req.headers["sec-websocket-version"] !== "13" || typeof key !== "string" || !key
	) {
		refuseUpgrade( socket, 400, "Bad Request" );
		return null;
	}
	socket.write(
		"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
			`Sec-WebSocket-Accept: ${websocketAccept( key )}\r\n\r\n`
	);
	const reader = new FrameReader();
	let open = true, partial: Buffer[] = [], partialBytes = 0, partialText = false;
	const peer: WebSocketPeer = {
		send( text ) {
			if ( open ) socket.write( encodeFrame( OPCODE_TEXT, Buffer.from( text, "utf8" ) ) );
		},
		close( code = CLOSE_NORMAL ) {
			if ( !open ) return;
			const body = Buffer.alloc( 2 );
			body.writeUInt16BE( code );
			socket.end( encodeFrame( OPCODE_CLOSE, body ) );
			finish();
		},
		isOpen() {
			return open;
		}
	};
	const on = handlers( peer );
	function finish() {
		if ( !open ) return;
		open = false;
		partial = [];
		on.closed();
	}
	function frame( f: Frame ) {
		switch ( f.opcode ) {
			case OPCODE_PING:
				socket.write( encodeFrame( OPCODE_PONG, f.payload ) );
				return;
			case OPCODE_PONG:
				return;
			case OPCODE_CLOSE:
				peer.close();
				return;
			case OPCODE_BINARY:
				throw new ProtocolClose( CLOSE_UNSUPPORTED );
			case OPCODE_TEXT:
				if ( partialText ) throw new ProtocolClose( CLOSE_PROTOCOL );
				partialText = true;
				break;
			case OPCODE_CONTINUATION:
				if ( !partialText ) throw new ProtocolClose( CLOSE_PROTOCOL );
				break;
			default:
				throw new ProtocolClose( CLOSE_PROTOCOL );
		}
		partialBytes += f.payload.length;
		if ( partialBytes > MAX_MESSAGE_BYTES ) throw new ProtocolClose( CLOSE_TOO_BIG );
		partial.push( f.payload );
		if ( !f.fin ) return;
		const text = Buffer.concat( partial ).toString( "utf8" );
		partial = [];
		partialBytes = 0;
		partialText = false;
		on.message( text );
	}
	function data( chunk: Buffer ) {
		if ( !open ) return;
		try {
			for ( const f of reader.push( chunk ) ) {
				frame( f );
				if ( !open ) return;
			}
		} catch ( error ) {
			// A broken frame is the peer's; anything else is a bug in the
			// handler, which must not vanish with the socket.
			if ( !(error instanceof ProtocolClose) ) {
				console.error( `[sro-mcp] websocket handler failed: ${error instanceof Error ? error.stack : error}` );
			} else if ( error.code === CLOSE_TOO_BIG ) {
				console.error( `[sro-mcp] websocket: a message over ${MAX_MESSAGE_BYTES} bytes; closing` );
			}
			peer.close( error instanceof ProtocolClose ? error.code : CLOSE_PROTOCOL );
		}
	}
	socket.on( "data", data );
	socket.on( "close", finish );
	socket.on( "error", () => {
		socket.destroy();
		finish();
	} );
	if ( head.length ) data( head );
	return peer;
}
