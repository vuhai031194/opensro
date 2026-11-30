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

const { copilotPetPickup } = await import( sourceFileUrl( "src/engine/runtime/copilot/copilot-commands.ts" ).href );
const { createCopilot, copilotJson, COPILOT_FIRST_PORT, COPILOT_PAIRING_KEY } = await import(
	sourceFileUrl( "src/engine/runtime/copilot/copilot.ts" ).href
);
const { sha256, hmacSha256, toHex, pairingProof, pairingCode, channelKeys, sealText } = await import(
	sourceFileUrl( "src/engine/runtime/copilot/copilot-pairing.ts" ).href
);

const IN_WORLD = { phase: "world", revision: 1, character: "AIHunter01" };
// The pairing code both sides hold, and the nonces of one connection.
const CODE = "00112233445566778899aabbccddeeff";
const PAGE_NONCE = "a".repeat( 32 ), MCP_NONCE = "b".repeat( 32 );
// What Node's crypto (the MCP's side) makes of that connection.
const MCP_PROOF = "cd040af1511a4a61f80e1c0734124be855239451383fbbcbf2862fa8398f1e57";
const PAGE_PROOF = "5b428be781741ab5fcf74861699978176a022821c78e47527ee7d0dff14b8025";
// The connection's keys, and what Node makes of the MCP's first sealed status.
const KEYS = channelKeys( CODE, PAGE_NONCE, MCP_NONCE, "AIHunter01" );
const MCP_KEY = "24e074cfc789096b590dd7cc523ca22bf96727416a019b860de6b41ccde51a05";
const SEALED_STATUS_HMAC = "332003789f45ea40713355f04600091a8e05815334c0f22746c685a5a15d53b2";

/*
================
memoryStorage

The browser's storage, in memory; paired holds the code for AIHunter01.
================
*/
function memoryStorage( paired = true ) {
	const items = new Map( paired ? [ [ COPILOT_PAIRING_KEY, JSON.stringify( { aihunter01: CODE } ) ] ] : [] );
	return {
		items,
		getItem: key => items.get( key ) ?? null,
		setItem: ( key, value ) => items.set( key, value )
	};
}

function pairedCopilot( sockets, storage = memoryStorage() ) {
	return createCopilot( sockets.open, storage, () => PAGE_NONCE );
}

function welcomeMessage( proof = MCP_PROOF ) {
	return { data: JSON.stringify( { t: "welcome", v: 2, nonce: MCP_NONCE, proof } ) };
}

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
		/** @type {any[]} */
		const envelopes = [];
		// What the MCP side sends after welcome, sealed in order.
		let mcpSeq = 0;
		const socket = {
			url,
			sent,
			envelopes,
			mcpSays( message ) {
				this.onmessage( { data: sealText( KEYS.mcp, ++mcpSeq, JSON.stringify( message ) ) } );
			},
			closed: false,
			/** @type {any} */
			onopen: null,
			/** @type {any} */
			onmessage: null,
			/** @type {any} */
			onclose: null,
			/** @type {any} */
			onerror: null,
			send( data ) {
				const outer = JSON.parse( data );
				envelopes.push( outer );
				this.sent.push( typeof outer.m === "string" ? JSON.parse( outer.m ) : outer );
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
	const copilot = pairedCopilot( sockets );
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
	socket.onmessage( welcomeMessage() );
	copilot.frame( 2 );
	return { copilot, socket };
}

test("off, or out of the world, the co-pilot opens nothing and shows nothing", () => {
	const sockets = scriptedSockets();
	const copilot = pairedCopilot( sockets );
	copilot.observeSession( IN_WORLD );
	assert.deepEqual( copilot.frame( 0 ), [] );
	assert.equal( copilot.view().mode, "off" );
	copilot.setEnabled( true );
	copilot.observeSession( { phase: "character-select", revision: 2 } );
	copilot.frame( 10 );
	assert.equal( sockets.opened.length, 0 );
	assert.equal( copilot.view().mode, "off" );
});

test("a window watching with a view code shows no co-pilot and looks for no AI", () => {
	const sockets = scriptedSockets();
	const copilot = pairedCopilot( sockets );
	copilot.setEnabled( true );
	copilot.observeSession( { ...IN_WORLD, keySession: "view" } );
	assert.deepEqual( copilot.frame( 0 ), [] );
	assert.equal( sockets.opened.length, 0 );
	assert.equal( copilot.view().mode, "off" );
});

test("in the world it looks for the MCP on loopback and says which character it plays", () => {
	const sockets = scriptedSockets();
	const copilot = pairedCopilot( sockets );
	copilot.setEnabled( true );
	copilot.observeSession( IN_WORLD );
	copilot.frame( 0 );
	assert.equal( sockets.opened[0].url, `ws://127.0.0.1:${COPILOT_FIRST_PORT}/copilot` );
	assert.equal( copilot.view().mode, "searching" );
	sockets.opened[0].onopen();
	copilot.frame( 1 );
	assert.deepEqual( sockets.opened[0].sent[0], { t: "hello", v: 2, character: "AIHunter01", nonce: PAGE_NONCE } );
});

test("a port that refuses the character moves the search to the next port", () => {
	const sockets = scriptedSockets();
	const copilot = pairedCopilot( sockets );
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
	// It proves the code back before the snapshot.
	assert.deepEqual( socket.sent.slice( 1, 3 ).map( m => m.t ), [ "auth", "snapshot" ] );
	assert.equal( socket.sent[1].proof, PAGE_PROOF );
	const snapshot = socket.sent.find( m => m.t === "snapshot" );
	assert.equal( snapshot.entities.length, 1 );
	assert.equal( snapshot.gameplay.localGid, 5 );
	assert.equal( copilot.view().mode, "ai" );
	copilot.observeWorld( {
		sequence: 2,
		events: [
			{ kind: "despawn", gid: 7 },
			{ kind: "native", opcode: 0x3017, payload: new Uint8Array( 8 ) },
			{ kind: "orb-gauge", value: 3 },
			{ kind: "orb-clear" }
		]
	} );
	copilot.frame( 500 );
	const world = socket.sent.filter( m => m.t === "world" ).at( -1 );
	// The Berserk gauge goes too (the AI fires it when full); the HUD's
	// fill animation does not.
	assert.deepEqual( world.events.map( e => e.kind ), [ "despawn", "orb-gauge" ] );
});

test("the AI's commands pass only from the allowlist, and never while the player plays", () => {
	const sockets = scriptedSockets();
	const { copilot, socket } = welcomed( sockets );
	socket.mcpSays( { t: "command", command: { kind: "attack", gid: 7 } } );
	socket.mcpSays( { t: "command", command: { kind: "gold-drop", amount: 5 } } );
	assert.deepEqual( copilot.frame( 600 ), [ { kind: "attack", gid: 7 } ] );
	copilot.toggleControl();
	assert.equal( copilot.view().mode, "player" );
	assert.deepEqual( socket.sent.at( -1 ), { t: "control", ai: false } );
	socket.mcpSays( { t: "command", command: { kind: "attack", gid: 7 } } );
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
	// Berserk passes bare: nothing it carries rides along.
	assert.deepEqual( copilotCommand( { kind: "berserk", target: 7 }, null ), { kind: "berserk" } );
	// The mall: its catalogue may load; a purchase passes for any offer
	// this window's catalogue lists at that exact place, with silk.
	assert.deepEqual( copilotCommand( { kind: "mall-open" }, null ), { kind: "mall-open" } );
	const offer = ( packageId, name, icon ) => ({
		packageId,
		group: 1,
		shop: 2,
		tab: 3,
		slot: packageId % 10,
		name,
		icon
	});
	const mallState = {
		itemMall: {
			offers: [
				offer( 11, "SN_PACKAGE_ITEM_MALL_HP_SUPERSET_5_BAG", "item\\etc\\mall_hp_superset_5_bag.ddj" ),
				offer( 12, "SN_PACKAGE_ITEM_MALL_QUIVER", "item\\etc\\mall_quiver.ddj" ),
				offer( 13, "SN_PACKAGE_ITEM_COS_P_RABBIT_SCROLL", "item\\cos\\rabbit.ddj" )
			]
		}
	};
	const buy = ( packageId, extra = {} ) => ({
		kind: "mall-buy",
		request: { group: 1, shop: 2, tab: 3, slot: packageId % 10, quantity: 1, points: 0, packageId, ...extra }
	});
	assert.deepEqual( copilotCommand( buy( 11 ), mallState ), buy( 11 ) );
	assert.deepEqual( copilotCommand( buy( 12 ), mallState ), buy( 12 ) );
	assert.deepEqual( copilotCommand( buy( 13 ), mallState ), buy( 13 ), "a pet, as headless" );
	assert.equal( copilotCommand( buy( 14 ), mallState ), null, "not in the catalogue" );
	assert.equal( copilotCommand( buy( 11, { slot: 9 } ), mallState ), null, "not where the catalogue lists it" );
	assert.equal( copilotCommand( buy( 11, { points: 5 } ), mallState ), null );
	assert.equal( copilotCommand( buy( 11 ), null ), null, "no catalogue loaded" );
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
	// Wearing: the double-click's whole-item move (quantity 0) only with its activation flag.
	assert.deepEqual(
		copilotCommand( { kind: "inventory-move", source: 20, destination: 6, quantity: 0, activation: true }, null ),
		{ kind: "inventory-move", source: 20, destination: 6, quantity: 0, activation: true }
	);
	assert.equal( copilotCommand( { kind: "inventory-move", source: 20, destination: 6, quantity: 0 }, null ), null );
	// The pick-up pet's bag: out of it and sold from it; nothing into it, no other companion.
	const pets = { cosRecords: [ { gid: 40, band: 4 }, { gid: 41, band: 3 } ] };
	assert.deepEqual( copilotCommand( { kind: "cos-transfer", gid: 40, toCos: false, source: 2, extra: 1 }, pets ), {
		kind: "cos-transfer",
		gid: 40,
		toCos: false,
		source: 2
	} );
	assert.equal( copilotCommand( { kind: "cos-transfer", gid: 40, toCos: true, source: 20 }, pets ), null );
	assert.equal( copilotCommand( { kind: "cos-transfer", gid: 41, toCos: false, source: 2 }, pets ), null );
	assert.equal( copilotCommand( { kind: "cos-transfer", gid: 40, toCos: false, source: 2 }, null ), null );
	assert.deepEqual( copilotCommand( { kind: "cos-shop-sell", gid: 40, slot: 3, quantity: 1 }, pets ), {
		kind: "cos-shop-sell",
		gid: 40,
		slot: 3,
		quantity: 1
	} );
	assert.equal( copilotCommand( { kind: "cos-shop-sell", gid: 41, slot: 3, quantity: 1 }, pets ), null );
});

test("a watched AI sends everything it sends headless, each field checked", async () => {
	const { copilotCommand } = await import( sourceFileUrl( "src/engine/runtime/copilot/copilot-commands.ts" ).href );
	const same = command => assert.deepEqual( copilotCommand( command, cart ), command, command.kind );
	const refused = ( command, why ) => assert.equal( copilotCommand( command, cart ), null, why );
	const room = { npc: 9, phase: "open", capacity: 150, gold: "0", items: [] };
	const cart = { cosRecords: [ { gid: 50, band: 2 } ], storage: room };
	// The premium package's daily resurrection and returns.
	same( { kind: "premium-command", command: "resurrection" } );
	same( { kind: "premium-command", command: "reverse-return", choice: 2 } );
	refused( { kind: "premium-command", command: "gm" }, "not a premium command" );
	// The account storage, items and gold.
	same( { kind: "storage-open", gid: 9 } );
	same( { kind: "storage-move", move: { type: 2, source: 13, destination: 0, quantity: 5, gold: 0 } } );
	same( { kind: "storage-move", move: { type: 12, source: 0, destination: 0, quantity: 0, gold: 250000 } } );
	refused( { kind: "storage-move", move: { type: 2, source: 13, destination: 0, quantity: 5, gold: -1 } } );
	refused( { kind: "storage-move", move: { type: 0x1f, source: 0, destination: 13, quantity: 5, gold: 0 } } );
	refused( { kind: "storage-open-guild", gid: 9 }, "guild storage never" );
	// The guild warehouse the player opened in their window stays theirs:
	// a move or a sort would land in the open room.
	const guildRoom = { ...cart, storage: { ...room, guild: true } };
	const move = { kind: "storage-move", move: { type: 3, source: 0, destination: 13, quantity: 5, gold: 0 } };
	assert.equal( copilotCommand( move, guildRoom ), null, "guild warehouse open" );
	assert.equal( copilotCommand( { kind: "inventory-sort", container: "storage" }, guildRoom ), null );
	assert.equal( copilotCommand( move, { ...cart, storage: null } ), null, "no warehouse open" );
	same( { kind: "inventory-sort", container: "storage" } );
	// Alchemy, on the player's request.
	same( { kind: "alchemy-open" } );
	same( { kind: "alchemy-start", mode: "reinforce", slots: [ 13, 14, 15 ] } );
	same( { kind: "alchemy-close" } );
	refused( { kind: "alchemy-start", mode: "reinforce", slots: [ 13, 14, 15, 16, 17, 18 ] } );
	refused( { kind: "alchemy-start", mode: "smash", slots: [ 13 ] } );
	// Teleports, quests, jobs, the flag war, leaving a guild.
	same( { kind: "travel-gate", gid: 9, type: 2, target: 3, minLevel: 20 } );
	refused( { kind: "travel-gate", gid: 9, type: 7, target: 3 } );
	same( { kind: "quest-abandon", refId: 12 } );
	same( { kind: "job-join", gid: 9, job: 1 } );
	same( { kind: "job-alias", gid: 9, mode: 1, alias: "Arrow14" } );
	refused( { kind: "job-alias", gid: 9, mode: 1, alias: "ThisAliasIsTooLong" } );
	same( { kind: "job-withdraw", gid: 9 } );
	same( { kind: "flagwar-register" } );
	same( { kind: "guild-leave", gid: 0 } );
	// The character's own transport only.
	same( { kind: "cos-shop-buy", gid: 50, tab: 0, slot: 2, quantity: 5 } );
	same( { kind: "cos-clean", gid: 50 } );
	refused( { kind: "cos-clean", gid: 51 }, "not this character's transport" );
	// What the AI never sends stays out.
	refused( { kind: "exchange-request", gid: 7 } );
	refused( { kind: "item-drop", slot: 13 } );
	refused( { kind: "guild-dissolve", gid: 9 } );
});

test("SHA-256 and HMAC match the published vectors", () => {
	assert.equal(
		toHex( sha256( new TextEncoder().encode( "abc" ) ) ),
		"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
	);
	assert.equal(
		toHex( sha256( new TextEncoder().encode( "a".repeat( 1000 ) ) ) ),
		"41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3"
	);
	// RFC 4231 test case 2.
	assert.equal(
		toHex(
			hmacSha256( new TextEncoder().encode( "Jefe" ), new TextEncoder().encode( "what do ya want for nothing?" ) )
		),
		"5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
	);
	assert.equal( pairingProof( CODE, "mcp", PAGE_NONCE, MCP_NONCE, "AIHunter01" ), MCP_PROOF );
	assert.equal( toHex( KEYS.mcp ), MCP_KEY );
	assert.equal(
		JSON.parse( sealText( KEYS.mcp, 1, JSON.stringify( { t: "status", line: "x" } ) ) ).h,
		SEALED_STATUS_HMAC
	);
	assert.equal( pairingCode( "0011-2233-4455-6677-8899-AABB-CCDD-EEFF" ), CODE );
	assert.equal( pairingCode( "not a code" ), null );
});

test("unpaired, it asks for the code and opens no socket; a pasted code starts the search", () => {
	const sockets = scriptedSockets();
	const storage = memoryStorage( false );
	const copilot = pairedCopilot( sockets, storage );
	copilot.setEnabled( true );
	copilot.observeSession( IN_WORLD );
	copilot.frame( 0 );
	assert.equal( copilot.view().mode, "unpaired" );
	assert.equal( sockets.opened.length, 0 );
	copilot.pair( "hello" );
	assert.match( copilot.view().line, /not a pairing code/ );
	copilot.pair( "0011 2233 4455 6677 8899 aabb ccdd eeff" );
	assert.deepEqual( JSON.parse( storage.items.get( COPILOT_PAIRING_KEY ) ?? "{}" ), { aihunter01: CODE } );
	copilot.frame( 10 );
	assert.equal( copilot.view().mode, "searching" );
	assert.equal( sockets.opened.length, 1 );
});

test("an MCP that cannot prove the code gets nothing: no snapshot, no commands", () => {
	const sockets = scriptedSockets();
	const copilot = pairedCopilot( sockets );
	copilot.setEnabled( true );
	copilot.observeSession( IN_WORLD );
	copilot.frame( 0 );
	const squatter = sockets.opened[0];
	squatter.onopen();
	copilot.frame( 1 );
	squatter.onmessage( welcomeMessage( "0".repeat( 64 ) ) );
	squatter.onmessage( { data: JSON.stringify( { t: "command", command: { kind: "attack", gid: 7 } } ) } );
	assert.deepEqual( copilot.frame( 2 ), [] );
	assert.equal( squatter.closed, true );
	assert.deepEqual( squatter.sent.map( m => m.t ), [ "hello" ] );
	assert.equal( copilot.view().mode, "searching" );
	assert.match( copilot.view().line, /did not prove/ );
	// New code forgets the stored one and asks again.
	copilot.unpair();
	assert.equal( copilot.view().mode, "unpaired" );
});

test("after the proof every message is sealed; one that fails its seal ends the link", () => {
	const sockets = scriptedSockets();
	const { copilot, socket } = welcomed( sockets );
	// What this window sends after auth is sealed under its own key, in sequence.
	const sealed = socket.envelopes.slice( 2 );
	assert.deepEqual( sealed.map( e => e.s ), sealed.map( ( _e, i ) => i + 1 ) );
	assert.ok( sealed.every( e => typeof e.h === "string" && e.h.length === 64 ) );
	socket.mcpSays( { t: "status", line: "Hunting" } );
	copilot.frame( 3 );
	assert.equal( copilot.view().line, "Hunting" );
	// A relay that inserts a plain command, or replays a sealed one, is cut off.
	socket.onmessage( { data: JSON.stringify( { t: "command", command: { kind: "attack", gid: 7 } } ) } );
	assert.deepEqual( copilot.frame( 4 ), [] );
	assert.equal( socket.closed, true );
	assert.equal( copilot.view().mode, "searching" );
});

test("what is sent carries no byte arrays and neither the GM nor the skill catalogue", () => {
	const text = copilotJson( { a: new Uint8Array( 4 ), gmCatalog: [ 1, 2 ], skillCatalog: [ { id: 1 } ], b: 1 } );
	assert.deepEqual( JSON.parse( text ), { b: 1 } );
});

/*
================
the AI's pet pickup list

Owner, 2026-11-27: in the watched window too the pet takes the AI's list
only. The list is bounded type pairs, rebuilt as type keys; it narrows
the pet filter of the slice handed to the simulation while the AI plays,
and the player's own slice comes back when they take the controls or the
AI leaves. The player's slice object is never changed.
================
*/
test("the AI's pet pickup list is bounded type pairs, nothing else", () => {
	assert.deepEqual( copilotPetPickup( [ [ 1, 1 ], [ 10, 4 ], [ 4, 1 ] ] ), [ 0x08ec, 0x256c, 0x0a6c ] );
	for (
		const bad of [
			[],
			"1,1",
			[ [ 1 ] ],
			[ [ 1, 1, 1 ] ],
			[ [ 0, 1 ] ],
			[ [ 16, 1 ] ],
			[ [ 1, 32 ] ],
			[ [ 1.5, 1 ] ],
			[ [ "1", 1 ] ],
			Array.from( { length: 9 }, () => [ 1, 1 ] )
		]
	) {
		assert.equal( copilotPetPickup( bad ), null, JSON.stringify( bad ) );
	}
});

test("the AI's pickup list narrows the window's pet filter while it plays, and only then", () => {
	const sockets = scriptedSockets();
	const { copilot, socket } = welcomed( sockets );
	const player = Object.freeze( {
		predictedRunUp: false,
		webTransport: true,
		jobKillNotices: true,
		dropPlusNotices: true,
		breakNotices: true,
		petPickupKinds: 31
	} );
	assert.equal( copilot.experimental( player ), player, "no list yet: the player's own slice" );
	assert.equal( copilot.experimentalChange(), null );
	socket.mcpSays( { t: "pet-pickup", types: [ [ 1, 1 ], [ 10, 1 ] ] } );
	copilot.frame( 600 );
	assert.deepEqual( copilot.experimentalChange(), {
		...player,
		petPickupKinds: 3,
		petPickupTypes: [ 0x08ec, 0x0d6c ]
	} );
	assert.equal( copilot.experimentalChange(), null, "said once" );
	// The same list again changes nothing; a bad one is dropped.
	socket.mcpSays( { t: "pet-pickup", types: [ [ 1, 1 ], [ 10, 1 ] ] } );
	socket.mcpSays( { t: "pet-pickup", types: [ [ 99, 1 ] ] } );
	copilot.frame( 700 );
	assert.equal( copilot.experimentalChange(), null );
	// The player takes the controls: their own slice, untouched.
	copilot.toggleControl();
	assert.equal( copilot.experimentalChange(), player );
	assert.deepEqual( player, { ...player, petPickupKinds: 31 } );
	copilot.toggleControl();
	assert.equal( copilot.experimentalChange()?.petPickupKinds, 3 );
	// The AI leaves (the row off): the player's slice again.
	copilot.setEnabled( false );
	assert.equal( copilot.experimentalChange(), player );
});

test("A watched AI may read a reverse return scroll to its last recall or death point only", async () => {
	const { copilotCommand } = await import( sourceFileUrl( "src/engine/runtime/copilot/copilot-commands.ts" ).href );
	assert.deepEqual( copilotCommand( { kind: "item-use", slot: 20, reverseChoice: 2 }, null ), {
		kind: "item-use",
		slot: 20,
		reverseChoice: 2
	} );
	assert.equal( copilotCommand( { kind: "item-use", slot: 20, reverseChoice: 4 }, null ), null );
});
