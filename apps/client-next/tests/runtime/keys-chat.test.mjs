/*
===========================================================================

keys-chat.test.mjs - a followed character's tab in the chat window

Port-only, not native (SRO_CHARACTER_KEYS). Watching with a view code, or
helping beside a control key, the chat offers the character's tab after
the others: "Watch" for a viewer with Stop watching, "AI" for a helper with
the button that takes or returns the controls. The tab carries the playing
client's status lines (one entry per action, at most ACTION_LOG_MAX), and
the chat draws it with its own caption; without it every native tab draws
exactly as before. Before following starts the tab is absent.

===========================================================================
*/
import "../helpers/native-source-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CLIENT_PUBLIC_ROOT } from "../../../../scripts/lib/generatedRoot.mjs";

const { createKeysChatHud } = await import( "../../src/engine/runtime/ui/hud/keys-chat-hud.ts" );
const { followingCharacter } = await import( "../../src/engine/foundation/session/character-keys.ts" );
const { chatLayout, CHAT_CHARACTER_TOGGLE } = await import( "../../src/engine/foundation/ui/chat-layout.ts" );
const { decodeAuthoredLayout } = await import( "../../src/engine/foundation/ui/authored-layout.ts" );
const { actionLineKey, ACTION_LOG_MAX, ACTION_LOG_CHANNEL } = await import(
	"../../src/engine/foundation/ui/action-log.ts"
);
const layout = decodeAuthoredLayout(
	JSON.parse( readFileSync( CLIENT_PUBLIC_ROOT + "/assets/cif/layouts/ifchatviewer.json", "utf8" ) )
);

const CHAT_LINES = [
	{ channel: 1, name: "Peer", text: "hello everyone", outgoing: false },
	{ channel: 2, name: "Pal", text: "psst, still there?", outgoing: false },
	{ channel: 4, name: "Peer", text: "hello party", outgoing: false },
	{
		channel: 7,
		name: "",
		text: "Looter has dropped D6 Star Blade (Seal Of Star) from Tiger Girl",
		outgoing: false,
		event: true
	}
];
const STATUS_LINES = [
	{ channel: ACTION_LOG_CHANNEL, name: "", text: "Walk to the hunting area (3 s)", outgoing: false, sentAt: 1 },
	{ channel: ACTION_LOG_CHANNEL, name: "", text: "Hunting (0.1 min, 0 kills)", outgoing: false, sentAt: 2 }
];
const WATCH_TAB = {
	lines: STATUS_LINES,
	caption: "Watch",
	title: "Watching",
	titleColor: 0x6fd391,
	button: "Stop watching"
};

/*
================
input
================
*/
/**
 * @param {Partial<import('../../src/engine/foundation/ui/chat-layout.ts').ChatLayoutInput>} overrides
 * @returns {import('../../src/engine/foundation/ui/chat-layout.ts').ChatLayoutInput}
 */
function input( overrides = {} ) {
	return {
		layout,
		width: 1024,
		height: 768,
		rows: 2,
		tab: 0,
		input: "",
		lines: CHAT_LINES,
		welcome: "",
		copy: key => key,
		size: () => [ 16, 16 ],
		text: () => [],
		hover: null,
		pressed: null,
		measure: value => value.length * 7,
		...overrides
	};
}

/*
================
visibleLabels
================
*/
/** @param {ReturnType<typeof chatLayout>} result */
function visibleLabels( result ) {
	return result.controls.filter( c => c.id.startsWith( "chat-line:" ) ).map( c => c.label );
}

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

/*
================
viewing
================
*/
/** @param {string} status */
function viewing( status ) {
	return worldView( { role: "viewer", paused: false, status }, { watching: true } );
}

test("A viewer gets a Watch tab with the status lines and Stop watching", () => {
	const hud = createKeysChatHud();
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

test("A refreshed entry keeps its first time and its own channel; numbers alone never make an entry", () => {
	const hud = createKeysChatHud();
	hud.observe( viewing( "Walk to the hunting area (3 s)" ), 1000 );
	hud.observe( viewing( "Walk to the hunting area (4 s)" ), 2000 );
	assert.deepEqual( hud.tab()?.lines, [ {
		channel: ACTION_LOG_CHANNEL,
		name: "",
		text: "Walk to the hunting area (4 s)",
		outgoing: false,
		sentAt: 1000
	} ] );
	hud.observe( viewing( "Hunting (0.1 min, 0 kills, fighting Mangnyang)" ), 3000 );
	hud.observe( viewing( "Hunting (1.5 min, 12 kills, fighting Mangnyang)" ), 4000 );
	hud.observe( viewing( "Hunting (1.6 min, 12 kills, looking for a target)" ), 5000 );
	assert.deepEqual( hud.tab()?.lines.map( line => [ line.text, line.sentAt ] ), [
		[ "Walk to the hunting area (4 s)", 1000 ],
		[ "Hunting (1.5 min, 12 kills, fighting Mangnyang)", 3000 ],
		[ "Hunting (1.6 min, 12 kills, looking for a target)", 5000 ]
	] );
	assert.equal( actionLineKey( "Hunting (1.5 min, 1,200 gold)" ), "Hunting (# min, # gold)" );
});

test("The log holds at most ACTION_LOG_MAX entries, the newest kept", () => {
	const hud = createKeysChatHud();
	for ( let i = 0; i < ACTION_LOG_MAX + 30; i++ ) {
		// Numbers alone never make a new entry, so each line differs in letters.
		hud.observe( viewing( "Step " + "x".repeat( i ) ), i );
	}
	const lines = hud.tab()?.lines ?? [];
	assert.equal( lines.length, ACTION_LOG_MAX );
	assert.equal( lines.at( -1 )?.sentAt, ACTION_LOG_MAX + 29 );
	assert.equal( lines[0]?.sentAt, 30 );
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
	const hud = createKeysChatHud();
	hud.observe( viewing( "Hunting" ), 1 );
	const output = chatLayout( input( { rows: 3, tab: 5, lines: [], eventTab: true, characterTab: hud.tab() } ) );
	const labels = output.controls.filter( control => control.id.startsWith( "chat-tab:" ) ).map( control =>
		control.label
	);
	assert.deepEqual( labels.slice( 4 ), [ "Event", "Watch" ] );
	assert.ok(
		output.controls.some( control => control.id === CHAT_CHARACTER_TOGGLE && control.label === "Stop watching" )
	);
});

test("The character tab is the only place its status lines show", () => {
	for ( const eventTab of [ false, true ] ) {
		const watchTab = eventTab ? 5 : 4;
		const tabs = chatLayout( input( { eventTab, characterTab: WATCH_TAB } ) ).controls
			.filter( c => c.id.startsWith( "chat-tab:" ) );
		assert.deepEqual( tabs.map( c => c.id ).at( -1 ), "chat-tab:" + watchTab );
		assert.equal( tabs.at( -1 )?.label, "Watch" );
		for ( const tab of [ 0, 1, 2, 3, ...(eventTab ? [ 4 ] : []) ] ) {
			const labels = visibleLabels( chatLayout( input( { eventTab, tab, characterTab: WATCH_TAB, rows: 6 } ) ) );
			assert.ok( !labels.some( label => /Walk to|Hunting/.test( label ) ), `no status line on tab ${tab}` );
		}
		const watched = visibleLabels(
			chatLayout( input( { eventTab, tab: watchTab, characterTab: WATCH_TAB, rows: 6 } ) )
		);
		assert.deepEqual( watched, STATUS_LINES.map( line => line.text ) );
	}
});

test("Without the character tab every native tab draws exactly as before", () => {
	for ( const eventTab of [ false, true ] ) {
		for ( const tab of [ 0, 1, 2, 3, 4, 5 ] ) {
			const native = chatLayout( input( { eventTab, tab } ) );
			assert.deepEqual( chatLayout( input( { eventTab, tab, characterTab: undefined } ) ), native );
			assert.ok( !native.controls.some( c => c.id === CHAT_CHARACTER_TOGGLE ) );
		}
		// Following, a native tab keeps its rows; only the extra tab is new.
		for ( const tab of [ 0, 1, 2, 3 ] ) {
			assert.deepEqual(
				visibleLabels( chatLayout( input( { eventTab, tab, characterTab: WATCH_TAB } ) ) ),
				visibleLabels( chatLayout( input( { eventTab, tab } ) ) )
			);
		}
	}
	// A saved selection of the character tab reads as the last offered tab
	// once the window stops following.
	const clamped = chatLayout( input( { tab: 4 } ) );
	assert.equal( clamped.controls.find( c => c.id === "chat-tab:3" )?.selected, true );
});

test("The tab's head carries a native-sized button inside the chat frame", () => {
	const result = chatLayout( input( { tab: 4, characterTab: WATCH_TAB } ) );
	const button = result.controls.find( c => c.id === CHAT_CHARACTER_TOGGLE );
	assert.equal( button?.kind, "button" );
	assert.equal( button?.label, "Stop watching" );
	const r = button?.rect ?? [ 0, 0, 0, 0 ];
	assert.ok( r[2] >= 76 && r[3] === 24, JSON.stringify( r ) );
	assert.ok( r[0] >= 18 && r[0] + r[2] <= 399, JSON.stringify( r ) );
	assert.ok( result.paths.includes( "/assets/images/Media_extracted/interface/ifcommon/com_button.png" ) );
	assert.ok( result.blocks.some( b => b.join() === r.join() ), "the button takes the click from the world" );
	// The head takes two of the eight text rows, so a full log starts
	// below the button.
	const long = Array.from( { length: 20 }, ( _, i ) => ({ ...STATUS_LINES[0], text: "Step " + "x".repeat( i ) }) );
	const full = chatLayout( input( { tab: 4, characterTab: { ...WATCH_TAB, lines: long } } ) );
	const rows = full.controls.filter( c => c.id.startsWith( "chat-line:" ) );
	assert.equal( rows.length, 2 * 4 - 2 );
	for ( const row of rows ) assert.ok( row.rect[1] >= r[1] + r[3], JSON.stringify( row.rect ) );
	// Hidden chat draws neither the log nor the button.
	const hidden = chatLayout( input( { tab: 4, characterTab: WATCH_TAB, hidden: true } ) );
	assert.ok( !hidden.controls.some( c => c.id === CHAT_CHARACTER_TOGGLE ) );
});
