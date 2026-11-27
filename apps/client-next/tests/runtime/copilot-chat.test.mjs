/*
===========================================================================

copilot-chat.test.mjs - the AI co-pilot's tab in the chat window

Port-only, not native (Experimental "AI co-pilot"). Paired, the chat
offers an AI tab after the others: the AI's action log under a head that
says who has the controls and carries the button that hands them over.
The log lines show on that tab alone, and without the tab every native
tab draws exactly as before. The log keeps one entry per action (a line
that differs only in its running numbers refreshes the last entry) and
at most COPILOT_LOG_MAX entries.

===========================================================================
*/
import "../helpers/native-source-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CLIENT_PUBLIC_ROOT } from "../../../../scripts/lib/generatedRoot.mjs";

const { chatLayout, CHAT_COPILOT_TOGGLE } = await import( "../../src/engine/foundation/ui/chat-layout.ts" );
const { decodeAuthoredLayout } = await import( "../../src/engine/foundation/ui/authored-layout.ts" );
const { createCopilotChatHud, copilotLineKey, COPILOT_LOG_MAX, COPILOT_CHAT_CHANNEL } = await import(
	"../../src/engine/runtime/ui/hud/copilot-chat-hud.ts"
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
const AI_LINES = [
	{ channel: COPILOT_CHAT_CHANNEL, name: "", text: "Walk to the hunting area (3 s)", outgoing: false, sentAt: 1 },
	{ channel: COPILOT_CHAT_CHANNEL, name: "", text: "Hunting (0.1 min, 0 kills)", outgoing: false, sentAt: 2 }
];
const AI_TAB = { lines: AI_LINES, title: "AI is playing", titleColor: 0x6fd391, button: "Take control" };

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
view
================
*/
/**
 * @param {import('../../src/engine/contracts/runtime.ts').CopilotView["mode"]} mode
 * @param {string} line
 * @returns {import('../../src/engine/contracts/runtime.ts').CopilotView}
 */
function view( mode, line = "" ) {
	return { mode, line };
}

test("the AI tab follows the native and Event tabs and is the only place AI lines show", () => {
	for ( const eventTab of [ false, true ] ) {
		const aiTab = eventTab ? 5 : 4;
		const tabs = chatLayout( input( { eventTab, copilot: AI_TAB } ) ).controls
			.filter( c => c.id.startsWith( "chat-tab:" ) );
		assert.deepEqual( tabs.map( c => c.id ).at( -1 ), "chat-tab:" + aiTab );
		assert.equal( tabs.at( -1 )?.label, "AI" );
		if ( eventTab ) assert.equal( tabs[4]?.label, "Event" );
		for ( const tab of [ 0, 1, 2, 3, ...(eventTab ? [ 4 ] : []) ] ) {
			const labels = visibleLabels( chatLayout( input( { eventTab, tab, copilot: AI_TAB, rows: 6 } ) ) );
			assert.ok( !labels.some( label => /Walk to|Hunting/.test( label ) ), `no AI line on tab ${tab}` );
		}
		const ai = visibleLabels( chatLayout( input( { eventTab, tab: aiTab, copilot: AI_TAB, rows: 6 } ) ) );
		assert.deepEqual( ai, AI_LINES.map( line => line.text ) );
	}
});

test("with the co-pilot off every native tab draws exactly as before", () => {
	for ( const eventTab of [ false, true ] ) {
		for ( const tab of [ 0, 1, 2, 3, 4, 5 ] ) {
			const native = chatLayout( input( { eventTab, tab } ) );
			assert.deepEqual( chatLayout( input( { eventTab, tab, copilot: undefined } ) ), native );
			assert.ok( !native.controls.some( c => c.id === CHAT_COPILOT_TOGGLE ) );
		}
		// Paired, a native tab keeps its rows; only the extra tab is new.
		for ( const tab of [ 0, 1, 2, 3 ] ) {
			assert.deepEqual(
				visibleLabels( chatLayout( input( { eventTab, tab, copilot: AI_TAB } ) ) ),
				visibleLabels( chatLayout( input( { eventTab, tab } ) ) )
			);
		}
	}
	// A saved AI selection reads as the last offered tab once unpaired.
	const clamped = chatLayout( input( { tab: 4 } ) );
	assert.equal( clamped.controls.find( c => c.id === "chat-tab:3" )?.selected, true );
});

test("the AI tab's head carries a native-sized button inside the chat frame", () => {
	const result = chatLayout( input( { tab: 4, copilot: AI_TAB } ) );
	const button = result.controls.find( c => c.id === CHAT_COPILOT_TOGGLE );
	assert.equal( button?.kind, "button" );
	assert.equal( button?.label, "Take control" );
	const r = button?.rect ?? [ 0, 0, 0, 0 ];
	assert.ok( r[2] >= 76 && r[3] === 24, JSON.stringify( r ) );
	assert.ok( r[0] >= 18 && r[0] + r[2] <= 399, JSON.stringify( r ) );
	assert.ok( result.paths.includes( "/assets/images/Media_extracted/interface/ifcommon/com_button.png" ) );
	assert.ok( result.blocks.some( b => b.join() === r.join() ), "the button takes the click from the world" );
	// The head takes two of the eight text rows, so a full log starts
	// below the button.
	const long = Array.from( { length: 20 }, ( _, i ) => ({ ...AI_LINES[0], text: "Step " + "x".repeat( i ) }) );
	const full = chatLayout( input( { tab: 4, copilot: { ...AI_TAB, lines: long } } ) );
	const rows = full.controls.filter( c => c.id.startsWith( "chat-line:" ) );
	assert.equal( rows.length, 2 * 4 - 2 );
	for ( const row of rows ) assert.ok( row.rect[1] >= r[1] + r[3], JSON.stringify( row.rect ) );
	// Hidden chat draws neither the log nor the button.
	const hidden = chatLayout( input( { tab: 4, copilot: AI_TAB, hidden: true } ) );
	assert.ok( !hidden.controls.some( c => c.id === CHAT_COPILOT_TOGGLE ) );
});

test("the log keeps one entry per action and refreshes the running numbers in place", () => {
	const hud = createCopilotChatHud();
	assert.equal( hud.observe( view( "ai", "Walk to the hunting area (3 s)" ), 1000 ), true );
	assert.equal( hud.observe( view( "ai", "Walk to the hunting area (3 s)" ), 1100 ), false );
	assert.equal( hud.observe( view( "ai", "Walk to the hunting area (4 s)" ), 2000 ), true );
	assert.deepEqual(
		hud.tab()?.lines,
		[ {
			channel: COPILOT_CHAT_CHANNEL,
			name: "",
			text: "Walk to the hunting area (4 s)",
			outgoing: false,
			sentAt: 1000
		} ]
	);
	hud.observe( view( "ai", "Hunting (0.1 min, 0 kills, fighting Mangnyang)" ), 3000 );
	hud.observe( view( "ai", "Hunting (1.5 min, 12 kills, fighting Mangnyang)" ), 4000 );
	hud.observe( view( "ai", "Hunting (1.6 min, 12 kills, looking for a target)" ), 5000 );
	assert.deepEqual( hud.tab()?.lines.map( line => [ line.text, line.sentAt ] ), [
		[ "Walk to the hunting area (4 s)", 1000 ],
		[ "Hunting (1.5 min, 12 kills, fighting Mangnyang)", 3000 ],
		[ "Hunting (1.6 min, 12 kills, looking for a target)", 5000 ]
	] );
	assert.equal( copilotLineKey( "Hunting (1.5 min, 1,200 gold)" ), "Hunting (# min, # gold)" );
});

test("the log holds at most COPILOT_LOG_MAX entries, the newest kept", () => {
	const hud = createCopilotChatHud();
	for ( let i = 0; i < COPILOT_LOG_MAX + 30; i++ ) {
		// Numbers alone never make a new entry, so each line differs in letters.
		hud.observe( view( "ai", "Step " + "x".repeat( i ) ), i );
	}
	const lines = hud.tab()?.lines ?? [];
	assert.equal( lines.length, COPILOT_LOG_MAX );
	assert.equal( lines.at( -1 )?.sentAt, COPILOT_LOG_MAX + 29 );
	assert.equal( lines[0]?.sentAt, 30 );
});

test("the tab exists only while paired, and its button hands the controls over once", () => {
	const hud = createCopilotChatHud();
	for ( const mode of /** @type {const} */ ([ "off", "unpaired", "searching" ]) ) {
		hud.observe( view( mode, "An AI answered but did not prove this window's pairing code." ), 1 );
		assert.equal( hud.tab(), undefined, mode );
		hud.press();
		assert.equal( hud.takeAction(), null, `no press reaches the co-pilot while ${mode}` );
	}
	hud.observe( view( "ai", "Idle" ), 2 );
	assert.equal( hud.tab()?.button, "Take control" );
	assert.equal( hud.tab()?.title, "AI is playing" );
	hud.press();
	assert.deepEqual( hud.takeAction(), { kind: "toggle" } );
	assert.equal( hud.takeAction(), null );
	assert.equal( hud.observe( view( "player", "Paused: the player has the controls" ), 3 ), true );
	assert.equal( hud.tab()?.button, "Let AI play" );
	assert.deepEqual( hud.tab()?.lines.map( line => line.text ), [ "Idle", "Paused: the player has the controls" ] );
	// The searching line is about the connection, not the AI: never logged.
	hud.observe( view( "searching", "" ), 4 );
	assert.equal( hud.tab(), undefined );
	hud.observe( view( "ai", "Paused: the player has the controls" ), 5 );
	assert.equal( hud.tab()?.lines.length, 2, "the log survives a dropped connection" );
});
