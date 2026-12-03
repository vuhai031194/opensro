/*
===========================================================================

mirror.test.mjs - a world session's part in a shared character

Port-only, not native (SRO_CHARACTER_KEYS): the mirror's control frames,
the skip-and-ask rule for answers this client cannot apply, the "Watch with
a code" form's refusals, and the key sign-in's answers.

===========================================================================
*/
import "../helpers/native-source-loader.mjs";
import assert from "node:assert/strict";
import test from "node:test";

const { createMirror } = await import( "../../src/engine/runtime/simulation/worker/session/world/mirror.ts" );
const keys = await import( "../../src/engine/foundation/session/character-keys.ts" );

const ROLE = 0x20, SYNC = 0x21, PAUSE = 0x22, STATUS = 0x23, END = 0x24, REFRESH = 0x25;

/*
================
harness
================
*/
function harness() {
	const sent = [];
	return { sent, mirror: createMirror( frame => sent.push( [ frame.opcode, ...frame.payload ] ) ) };
}

test("a client alone passes every other frame through and publishes nothing", () => {
	const { mirror, sent } = harness();
	assert.equal( mirror.receive( { opcode: 0x3667, payload: new Uint8Array() } ), null );
	assert.equal( mirror.state(), undefined );
	assert.equal( mirror.tolerant(), false );
	mirror.command( { kind: "mirror-pause", paused: true } );
	assert.deepEqual( sent, [] );
});

test("a co-operator takes the controls and a viewer cannot", () => {
	const { mirror, sent } = harness();
	assert.equal( mirror.receive( { opcode: ROLE, payload: Uint8Array.of( 2 ) } ), "changed" );
	assert.ok( mirror.following() && mirror.tolerant() );
	mirror.command( { kind: "mirror-pause", paused: true } );
	assert.deepEqual( sent, [ [ PAUSE, 1 ] ] );
	mirror.receive( { opcode: PAUSE, payload: Uint8Array.of( 1 ) } );
	mirror.receive( { opcode: STATUS, payload: new TextEncoder().encode( "hunting" ) } );
	assert.deepEqual( mirror.state(), { role: "cooperator", paused: true, status: "hunting" } );
	assert.equal( mirror.watching(), false );
	mirror.receive( { opcode: ROLE, payload: Uint8Array.of( 3 ) } );
	assert.equal( mirror.watching(), true );
	mirror.command( { kind: "mirror-pause", paused: false } );
	mirror.command( { kind: "mirror-status", text: "a viewer says nothing" } );
	assert.equal( sent.length, 1 );
});

test("a viewer looks at either pet and acts on neither", () => {
	// Owner, 2026-12-03: a click on the pick-up pet kept showing the attack pet.
	const { mirror } = harness();
	assert.ok( mirror.admits( "cos-behavior" ) );
	mirror.receive( { opcode: ROLE, payload: Uint8Array.of( 3 ) } );
	for ( const kind of [ "cos-select", "minimap-floors", "local-notice", "navigation" ] ) {
		assert.equal( mirror.admits( kind ), true, kind );
	}
	const acts = [
		"move",
		"ground-move",
		"attack",
		"skill",
		"select",
		"cos-behavior",
		"cos-pet-attack",
		"cos-cancel",
		"item-use"
	];
	for ( const kind of acts ) assert.equal( mirror.admits( kind ), false, kind );
	mirror.receive( { opcode: ROLE, payload: Uint8Array.of( 2 ) } );
	assert.ok( mirror.admits( "attack" ), "a co-operator plays" );
});

test("the playing client sends its status line and is asked to enter again", () => {
	const { mirror, sent } = harness();
	mirror.receive( { opcode: ROLE, payload: Uint8Array.of( 1 ) } );
	assert.ok( mirror.tolerant() && !mirror.following() );
	mirror.command( { kind: "mirror-status", text: "ok" } );
	assert.deepEqual( sent, [ [ STATUS, 111, 107 ] ] );
	assert.equal( mirror.receive( { opcode: SYNC, payload: new Uint8Array() } ), "sync" );
	assert.equal( mirror.receive( { opcode: END, payload: new Uint8Array() } ), "end" );
});

test("a missed answer asks for the state again, not for every one", () => {
	const { mirror, sent } = harness();
	mirror.missed( 1000 );
	mirror.missed( 3000 );
	mirror.missed( 6000 );
	assert.deepEqual( sent, [ [ REFRESH ], [ REFRESH ] ] );
});

test("a viewer asks far less often: each answer makes the player enter again", () => {
	const { mirror, sent } = harness();
	mirror.receive( { opcode: ROLE, payload: Uint8Array.of( 3 ) } );
	mirror.missed( 1000 );
	mirror.missed( 60000 );
	mirror.missed( 121000 );
	assert.deepEqual( sent, [ [ REFRESH ], [ REFRESH ] ] );
});

test("the playing session's newest move id is passed on", () => {
	const { mirror } = harness();
	assert.deepEqual( mirror.receive( { opcode: 0x26, payload: Uint8Array.of( 0x10, 0x27, 0, 0 ) } ), {
		moveMark: 10000
	} );
});

test("only the following refusals mean not yet", () => {
	const { mirror } = harness();
	assert.equal( mirror.refused( 0x11 ), false );
	assert.equal( mirror.refused( 0x5301 ), true );
	assert.equal( mirror.state()?.waiting, "nobody-playing" );
	assert.equal( mirror.refused( 0x5302 ), true );
	assert.equal( mirror.state()?.waiting, "viewers-full" );
	mirror.reset();
	assert.equal( mirror.state(), undefined );
});

test("the keys panel follows the session: sign-in, keys, sharing", () => {
	// Only the fields the panel reads: the rest of a row is not its concern.
	const row = ( /** @type {any} */ value ) => value;
	const server = row( { id: "a", name: "A", characterKeys: true } );
	const shards = keys.keyServers( [], [ server, row( { id: "b", name: "B" } ) ] );
	assert.deepEqual( shards, [ server ] );
	assert.equal( keys.keyServers( shards, undefined ), shards );
	const view = ( /** @type {any} */ state ) => keys.characterKeysView( state, shards );
	assert.equal( view( { phase: "signed-out", keyError: "gone" } ).error, "gone" );
	assert.equal( keys.characterKeysView( row( { phase: "signed-out" } ), [] ).screen, "hidden" );
	assert.equal( view( { phase: "character-select", characters: [ { name: "Hero" } ] } ).screen, "hidden" );
	const listed = view( {
		phase: "character-select",
		keysOffered: true,
		characters: [ { name: "Hero", deletePending: false }, { name: "Gone", deletePending: true } ]
	} );
	assert.deepEqual( [ listed.screen, listed.characters ], [ "characters", [ "Hero" ] ] );
	assert.equal( view( { phase: "world" } ).screen, "hidden" );
	const waiting = view( { phase: "reconnecting", keySession: "view" } );
	assert.deepEqual( [ waiting.screen, waiting.watching, waiting.connecting ], [ "world", true, true ] );
	assert.deepEqual( keys.keysCommand( { kind: "stop" }, "http://x" ), { kind: "logout" } );
	assert.deepEqual( keys.keysCommand( { kind: "pause", paused: true }, "http://x" ), {
		kind: "mirror-pause",
		paused: true
	} );
});

test("a key sign-in answer is read strictly and a refusal keeps its code", () => {
	const body = {
		ok: true,
		characterName: "Hero",
		role: "view",
		divisionId: "global-official",
		transportUrl: "/shards/global-official",
		transportRoute: true,
		token: "ticket"
	};
	const admission = keys.readKeyAdmission( true, body );
	assert.equal( admission.characterName, "Hero" );
	assert.equal( admission.edgeRoute, true );
	assert.equal( admission.token, "ticket" );
	for ( const bad of [ { ...body, role: "admin" }, { ...body, characterName: "" }, null ] ) {
		assert.throws( () => keys.readKeyAdmission( true, bad ), /Admission rejected/ );
	}
	assert.throws( () => keys.readKeyAdmission( true, { ok: false, code: "UNKNOWN_KEY" } ), /^Error: UNKNOWN_KEY$/ );
	assert.match( keys.keyRefusalMessage( "UNKNOWN_KEY" ), /not valid/ );
	assert.match( keys.keyRefusalMessage( "toString" ), /refused/ );
	assert.throws( () => keys.keyInput( "   " ) );
	assert.deepEqual( keys.readCharacterKeys( 7, true, { ok: false, code: "DISABLED" } ), {
		operationId: 7,
		ok: false,
		code: "DISABLED"
	} );
});

test("the keys answer carries the viewer count and a shown code, and nothing malformed", () => {
	const answer = keys.readCharacterKeys( 4, true, {
		ok: true,
		characterName: "Zin",
		viewKey: true,
		viewers: 2,
		key: "SROV-AB"
	} );
	assert.equal( answer.viewers, 2 );
	assert.equal( answer.key, "SROV-AB" );
	for ( const viewers of [ -1, 1.5, "2", 1e9, null ] ) {
		assert.equal( keys.readCharacterKeys( 5, true, { ok: true, viewers } ).viewers, undefined, String( viewers ) );
	}
	assert.equal( keys.readCharacterKeys( 6, true, { ok: false, code: "NOT_STORED" } ).code, "NOT_STORED" );
});

test("the Watch with a code form never sends an old AI pairing code, and says what a view code is", () => {
	const pairing = [
		"14a1-9273-8ec3-194c-95ea-4f6b-6726-8d8f",
		"  14A1-9273-8EC3-194C-95EA-4F6B-6726-8D8F  ",
		"14a192738ec3194c95ea4f6b67268d8f",
		"14a1 9273 8ec3 194c 95ea 4f6b 6726 8d8f"
	];
	for ( const typed of pairing ) {
		const entry = keys.viewCodeEntry( typed, "a" );
		assert.equal( entry.action, null, typed );
		assert.equal(
			entry.note,
			"That is an old AI pairing code, not a view code. A view code starts with SROV-. " +
				"The character's owner creates one under Character keys on the character screen."
		);
	}
	// A control key is refused as before; an empty form sends nothing and
	// leaves the note alone.
	assert.deepEqual( keys.viewCodeEntry( " SROC-AAAAA-BBBBB", "a" ), {
		action: null,
		note: "That is a control key. It is for the AI; ask for a view code."
	} );
	assert.deepEqual( keys.viewCodeEntry( "   ", "a" ), { action: null, note: "" } );
	// A view code, and hex that is not a whole pairing code, go to the server.
	for (
		const typed of [
			"SROV-ABCDE-12345-FGHIJ-67890-KLMNO-P",
			"14a1-9273-8ec3-194c",
			"14a1-9273-8ec3-194c-95ea-4f6b-6726-8d8g"
		]
	) {
		assert.deepEqual( keys.viewCodeEntry( typed, "b" ), {
			action: { kind: "key-login", key: typed, serverId: "b" },
			note: ""
		} );
	}
});
