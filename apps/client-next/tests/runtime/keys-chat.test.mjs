/*
===========================================================================

keys-chat.test.mjs - a followed character's tab in the chat window

Port-only, not native (SRO_CHARACTER_KEYS). Watching with a view code, or
helping beside a control key, the chat offers the character's tab where
the AI co-pilot's sits: "Watch" for a viewer with Stop watching, "AI" for a
helper with the button that takes or returns the controls. The tab carries
the playing client's status lines (one entry per action), and the chat
draws it with its own caption. Before following starts the tab is absent.

===========================================================================
*/
import "../helpers/native-source-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CLIENT_PUBLIC_ROOT } from "../../../../scripts/lib/generatedRoot.mjs";

const { createKeysChatHud } = await import( "../../src/engine/runtime/ui/hud/keys-chat-hud.ts" );
const { followingCharacter } = await import( "../../src/engine/foundation/session/character-keys.ts" );
const { chatLayout, CHAT_COPILOT_TOGGLE } = await import( "../../src/engine/foundation/ui/chat-layout.ts" );
const { decodeAuthoredLayout } = await import( "../../src/engine/foundation/ui/authored-layout.ts" );

/*
================
worldView
================
*/
/**
 * @param {Record<string, unknown>} mirror
 * @param {Record<string, unknown>} [extra]
 * @returns {any}
 */
function worldView( mirror, extra = {} ) {
	return { screen: "world", servers: [], characters: [], error: "", watching: false, mirror, ...extra };
}

test("A viewer gets a Watch tab with the status lines and Stop watching", () => {
	const hud = createKeysChatHud();
	const viewing = ( /** @type {string} */ status ) =>
		worldView( { role: "viewer", paused: false, status }, { watching: true } );
	assert.equal( hud.observe( viewing( "Hunting (1.0 min, 2 kills)" ), 10 ), true );
	const tab = hud.tab();
	assert.equal( tab?.caption, "Watch" );
	assert.equal( tab?.title, "Watching" );
	assert.equal( tab?.button, "Stop watching" );
	assert.deepEqual( tab?.lines.map( line => line.text ), [ "Hunting (1.0 min, 2 kills)" ] );
	// The same action with new numbers refreshes the entry; a new action adds one.
	assert.equal( hud.observe( viewing( "Hunting (1.5 min, 4 kills)" ), 20 ), true );
	assert.equal( hud.observe( viewing( "Hunting (1.5 min, 4 kills)" ), 30 ), false );
	assert.equal( hud.observe( viewing( "Town trip: buying potions" ), 40 ), true );
	assert.deepEqual( hud.tab()?.lines.map( line => line.text ), [
		"Hunting (1.5 min, 4 kills)",
		"Town trip: buying potions"
	] );
	hud.press();
	assert.deepEqual( hud.takeAction(), { kind: "stop" } );
	assert.equal( hud.takeAction(), null );
});

test("A helper's tab hands the controls over and back", () => {
	const hud = createKeysChatHud();
	hud.observe( worldView( { role: "cooperator", paused: false, status: "Hunting" } ), 1 );
	assert.equal( hud.tab()?.caption, "AI" );
	assert.equal( hud.tab()?.button, "Take the controls" );
	hud.press();
	assert.deepEqual( hud.takeAction(), { kind: "pause", paused: true } );
	assert.equal( hud.observe( worldView( { role: "cooperator", paused: true, status: "Hunting" } ), 2 ), true );
	assert.equal( hud.tab()?.title, "You have the controls" );
	hud.press();
	assert.deepEqual( hud.takeAction(), { kind: "pause", paused: false } );
});

test("No tab before following starts, nor for a session playing alone", () => {
	const hud = createKeysChatHud();
	const cases = [
		worldView( { role: "viewer", paused: false, status: "", waiting: "nobody-playing" }, { watching: true } ),
		worldView( { role: "viewer", paused: false, status: "" }, { watching: true, connecting: true } ),
		worldView( { role: "alone", paused: false, status: "Hunting" } ),
		{ screen: "characters", servers: [], characters: [ "Zin" ], error: "", watching: false }
	];
	for ( const view of cases ) {
		hud.observe( view, 1 );
		assert.equal( hud.tab(), undefined, JSON.stringify( view ) );
		assert.equal( followingCharacter( view ), false );
		hud.press();
		assert.equal( hud.takeAction(), null );
	}
});

test("The chat draws the tab with its own caption after Event", () => {
	const layout = decodeAuthoredLayout(
		JSON.parse( readFileSync( CLIENT_PUBLIC_ROOT + "/assets/cif/layouts/ifchatviewer.json", "utf8" ) )
	);
	const hud = createKeysChatHud();
	hud.observe( worldView( { role: "viewer", paused: false, status: "Hunting" }, { watching: true } ), 1 );
	const output = chatLayout( {
		layout,
		width: 1024,
		height: 768,
		rows: 3,
		tab: 5,
		input: "",
		lines: [],
		welcome: "",
		copy: ( /** @type {string} */ key ) => key,
		size: () => [ 16, 16 ],
		text: () => [],
		hover: null,
		pressed: null,
		measure: ( /** @type {string} */ value ) => value.length * 7,
		eventTab: true,
		copilot: hud.tab()
	} );
	const labels = output.controls.filter( control => control.id.startsWith( "chat-tab:" ) ).map( control =>
		control.label
	);
	assert.deepEqual( labels.slice( 4 ), [ "Event", "Watch" ] );
	assert.ok(
		output.controls.some( control => control.id === CHAT_COPILOT_TOGGLE && control.label === "Stop watching" )
	);
});
