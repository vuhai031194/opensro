/*
===========================================================================

copilot.test.mjs - tests for the AI co-pilot (runtime/copilot/copilot.ts)

The co-pilot talks to a scripted socket that records what it sends and
lets the test play the MCP's part, so the tests pin the conversation (who
says what, when commands pass) and not how the owner is written.

===========================================================================
*/
import "../helpers/native-source-loader.mjs";
import { pathToFileURL as sourceFileUrl } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

const { createCopilot, copilotJson, COPILOT_FIRST_PORT } = await import(
	sourceFileUrl( "src/engine/runtime/copilot/copilot.ts" ).href
);

const IN_WORLD = { phase: "world", revision: 1, character: "AIHunter01" };

/*
================
scriptedSockets

Sockets the co-pilot opens; each records its URL and the JSON it sent.
================
*/
function scriptedSockets() {
	const opened = [];
	const open = url => {
		/** @type {any[]} */
		const sent = [];
		const socket = {
			url,
			sent,
			closed: false,
			onopen: null,
			onmessage: null,
			onclose: null,
			onerror: null,
			send( data ) {
				this.sent.push( JSON.parse( data ) );
			},
			close() {
				this.closed = true;
			}
		};
		opened.push( socket );
		return socket;
	};
	return { opened, open };
}

/*
================
welcomed

A co-pilot already in the world and welcomed by the MCP on the first port.
================
*/
function welcomed( sockets ) {
	const copilot = createCopilot( sockets.open );
	copilot.setEnabled( true );
	copilot.observeSession( IN_WORLD );
	copilot.observeWorld( {
		sequence: 1,
		events: [
			{
				kind: "spawn",
				entity: {
					gid: 7,
					kind: "monster",
					name: "",
					refObjId: 1933,
					regionId: 24998,
					x: 1,
					y: 0,
					z: 2,
					heading: 0
				}
			},
			{ kind: "gameplay", state: { localGid: 5, revision: 1 } }
		]
	} );
	copilot.frame( 0 );
	const socket = sockets.opened[0];
	socket.onopen();
	copilot.frame( 1 );
	socket.onmessage( { data: JSON.stringify( { t: "welcome" } ) } );
	copilot.frame( 2 );
	return { copilot, socket };
}

test("off, or out of the world, the co-pilot opens nothing and shows nothing", () => {
	const sockets = scriptedSockets();
	const copilot = createCopilot( sockets.open );
	copilot.observeSession( IN_WORLD );
	assert.deepEqual( copilot.frame( 0 ), [] );
	assert.equal( copilot.view().mode, "off" );
	copilot.setEnabled( true );
	copilot.observeSession( { phase: "character-select", revision: 2 } );
	copilot.frame( 10 );
	assert.equal( sockets.opened.length, 0 );
	assert.equal( copilot.view().mode, "off" );
});

test("in the world it looks for the MCP on loopback and says which character it plays", () => {
	const sockets = scriptedSockets();
	const copilot = createCopilot( sockets.open );
	copilot.setEnabled( true );
	copilot.observeSession( IN_WORLD );
	copilot.frame( 0 );
	assert.equal( sockets.opened[0].url, `ws://127.0.0.1:${COPILOT_FIRST_PORT}/copilot` );
	assert.equal( copilot.view().mode, "searching" );
	sockets.opened[0].onopen();
	copilot.frame( 1 );
	assert.deepEqual( sockets.opened[0].sent[0], { t: "hello", v: 1, character: "AIHunter01" } );
});

test("a port that refuses the character moves the search to the next port", () => {
	const sockets = scriptedSockets();
	const copilot = createCopilot( sockets.open );
	copilot.setEnabled( true );
	copilot.observeSession( IN_WORLD );
	copilot.frame( 0 );
	sockets.opened[0].onopen();
	sockets.opened[0].onmessage( { data: JSON.stringify( { t: "bye" } ) } );
	copilot.frame( 1 );
	assert.equal( sockets.opened[0].closed, true );
	copilot.frame( 1000 );
	assert.equal( sockets.opened[1].url, `ws://127.0.0.1:${COPILOT_FIRST_PORT + 1}/copilot` );
});

test("once welcomed it sends a whole snapshot, then the world as it changes", () => {
	const sockets = scriptedSockets();
	const { copilot, socket } = welcomed( sockets );
	const snapshot = socket.sent.find( m => m.t === "snapshot" );
	assert.equal( snapshot.entities.length, 1 );
	assert.equal( snapshot.gameplay.localGid, 5 );
	assert.equal( copilot.view().mode, "ai" );
	copilot.observeWorld( {
		sequence: 2,
		events: [
			{ kind: "despawn", gid: 7 },
			{ kind: "native", opcode: 0x3017, payload: new Uint8Array( 8 ) }
		]
	} );
	copilot.frame( 500 );
	const world = socket.sent.filter( m => m.t === "world" ).at( -1 );
	assert.deepEqual( world.events.map( e => e.kind ), [ "despawn" ] );
});

test("the AI's commands pass only from the allowlist, and never while the player plays", () => {
	const sockets = scriptedSockets();
	const { copilot, socket } = welcomed( sockets );
	socket.onmessage( { data: JSON.stringify( { t: "command", command: { kind: "attack", gid: 7 } } ) } );
	socket.onmessage( { data: JSON.stringify( { t: "command", command: { kind: "gold-drop", amount: 5 } } ) } );
	assert.deepEqual( copilot.frame( 600 ), [ { kind: "attack", gid: 7 } ] );
	copilot.toggleControl();
	assert.equal( copilot.view().mode, "player" );
	assert.deepEqual( socket.sent.at( -1 ), { t: "control", ai: false } );
	socket.onmessage( { data: JSON.stringify( { t: "command", command: { kind: "attack", gid: 7 } } ) } );
	assert.deepEqual( copilot.frame( 700 ), [] );
	copilot.toggleControl();
	assert.equal( copilot.view().mode, "ai" );
});

test("turning the row off while connected parks the AI before the socket closes", () => {
	const sockets = scriptedSockets();
	const { copilot, socket } = welcomed( sockets );
	copilot.setEnabled( false );
	assert.deepEqual( socket.sent.at( -1 ), { t: "park" } );
	assert.equal( socket.closed, true );
	assert.equal( copilot.view().mode, "off" );
});

test("leaving the world tells the MCP why before the socket closes", () => {
	const sockets = scriptedSockets();
	const { copilot, socket } = welcomed( sockets );
	const replaced = {
		phase: "disconnected",
		revision: 9,
		character: "AIHunter01",
		disconnectMessage: "This session was replaced by another login."
	};
	copilot.observeSession( replaced );
	copilot.frame( 3000 );
	assert.deepEqual( socket.sent.at( -1 ), { t: "session", state: replaced } );
	assert.equal( socket.closed, true );
});

test("each command is rebuilt from what its kind allows; the rest never reaches the game", async () => {
	const { copilotCommand } = await import( sourceFileUrl( "src/engine/runtime/copilot/copilot-commands.ts" ).href );
	// Extra fields are dropped: no Alt-attack on a player, no global line on an item use.
	assert.deepEqual( copilotCommand( { kind: "skill", skillId: 30, gid: 7, alt: true }, null ), {
		kind: "skill",
		skillId: 30,
		gid: 7
	} );
	assert.deepEqual( copilotCommand( { kind: "item-use", slot: 13, message: "buy gold", skin: {} }, null ), {
		kind: "item-use",
		slot: 13
	} );
	// Out of range, wrong type or not the AI's kind: refused.
	assert.equal( copilotCommand( { kind: "inventory-move", source: 13, destination: 999, quantity: 1 }, null ), null );
	assert.equal( copilotCommand( { kind: "chat", channel: 3, text: "hi" }, null ), null );
	assert.equal( copilotCommand( { kind: "chat", channel: 2, text: "hi" }, null ), null );
	assert.equal( copilotCommand( { kind: "attack", gid: "7" }, null ), null );
	assert.equal( copilotCommand( { kind: "exchange-request", gid: 7 }, null ), null );
	assert.equal( copilotCommand( { kind: "gm-command", line: "/item" }, null ), null );
	// Only a party's invitation may be accepted; any may be declined.
	const invited = type => ({ social: { invitation: { type, gid: 9 } } });
	assert.deepEqual( copilotCommand( { kind: "social-consent", accept: true }, invited( 2 ) ), {
		kind: "social-consent",
		accept: true
	} );
	assert.equal( copilotCommand( { kind: "social-consent", accept: true }, invited( 1 ) ), null );
	assert.deepEqual( copilotCommand( { kind: "social-consent", accept: false, automatic: true }, invited( 1 ) ), {
		kind: "social-consent",
		accept: false
	} );
});

test("what is sent carries no byte arrays and no GM catalogue", () => {
	const text = copilotJson( { a: new Uint8Array( 4 ), gmCatalog: [ 1, 2 ], b: 1 } );
	assert.deepEqual( JSON.parse( text ), { b: 1 } );
});
