/*
===========================================================================

title-register.test.mjs - the title Register button and popup

Port-only, not native (server SRO_ACCOUNT_REGISTRATION). The owner
(runtime/ui/title/register.ts) offers nothing until the Agent says
registration is on, checks the popup's own rules before posting, hands
a created account back once, and drops an answer that lands after the
popup closed. The title draws the native Connect/Exit row without it,
and Connect / Register / Exit on one row with it. The Agent side (both
switch settings, refusals, pacing) is pinned Go-side in
agent/server's register_test.go.

===========================================================================
*/
import "../helpers/native-source-loader.mjs";
import { CLIENT_PUBLIC_ROOT } from "../../../../scripts/lib/generatedRoot.mjs";
import { readFileSync } from "node:fs";
import { pathToFileURL as sourceFileUrl } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

async function load( path ) {
	return import( sourceFileUrl( "src/engine/" + path ).href );
}
const { createTitleRegister } = await load( "runtime/ui/title/register.ts" );
const {
	REGISTER_CANCEL,
	REGISTER_CONFIRM,
	REGISTER_ID,
	REGISTER_OPEN,
	REGISTER_PASSWORD,
	REGISTER_SUBMIT,
	registerRefusalText
} = await load( "foundation/ui/title-register.ts" );
const { createTitleUi } = await load( "runtime/ui/title/title.ts" );

const API = "https://agent.invalid";

/*
================
settle

Let every resolved transport promise run its handlers.
================
*/
function settle() {
	return new Promise( resolve => setImmediate( resolve ) );
}

/*
================
fakeTransport

A transport answering the probe with enabled and each post from answers
in order; it records what was posted.
================
*/
function fakeTransport( enabled, answers = [] ) {
	const posted = [], probes = [];
	return {
		posted,
		probes,
		probe( apiBase ) {
			probes.push( apiBase );
			return Promise.resolve( { enabled } );
		},
		post( apiBase, body ) {
			posted.push( { apiBase, body } );
			const next = answers.shift();
			return next instanceof Error ? Promise.reject( next ) : Promise.resolve( next );
		}
	};
}

/*
================
openOwner

An owner whose probe said on, with the popup open on the login screen.
================
*/
async function openOwner( answers ) {
	const transport = fakeTransport( true, answers );
	const owner = createTitleRegister( transport );
	owner.frame( API, 0, "login" );
	await settle();
	owner.frame( API, 16, "login" );
	assert.equal( owner.activate( REGISTER_OPEN, API ), true, "Register opens the popup" );
	return { owner, transport };
}

test("an Agent without registration offers nothing", async () => {
	const transport = fakeTransport( false );
	const owner = createTitleRegister( transport );
	owner.frame( API, 0, "title" );
	await settle();
	owner.frame( API, 16, "login" );
	assert.equal( owner.view(), undefined, "no view: the title stays native" );
	assert.equal( owner.activate( REGISTER_OPEN, API ), false );
	assert.equal( owner.isOpen(), false );
	assert.deepEqual( transport.probes, [ API ], "asked once, not every frame" );
});

test("away from the title the owner never asks", async () => {
	const transport = fakeTransport( true );
	const owner = createTitleRegister( transport );
	owner.frame( API, 0, "away" );
	await settle();
	assert.deepEqual( transport.probes, [] );
	assert.equal( owner.view(), undefined );
});

test("the popup checks its own fields before posting", async () => {
	const { owner, transport } = await openOwner();
	owner.activate( REGISTER_SUBMIT, API );
	assert.equal( owner.view().message, "Enter an ID." );
	assert.equal( owner.view().error, true );
	owner.type( REGISTER_ID, "Newbie" );
	assert.equal( owner.view().message, "", "typing clears the refusal" );
	owner.activate( REGISTER_SUBMIT, API );
	assert.equal( owner.view().message, "Enter a password." );
	owner.type( REGISTER_PASSWORD, "password1" );
	owner.type( REGISTER_CONFIRM, "password2" );
	owner.activate( REGISTER_SUBMIT, API );
	assert.equal( owner.view().message, "The passwords do not match." );
	assert.deepEqual( transport.posted, [], "nothing reaches the Agent" );
});

test("a created account closes the popup and fills the login once", async () => {
	const { owner, transport } = await openOwner( [ { status: 200, body: { ok: true, id: "Newbie" } } ] );
	owner.type( REGISTER_ID, "newbie" );
	owner.type( REGISTER_PASSWORD, "password1" );
	owner.type( REGISTER_CONFIRM, "password1" );
	owner.activate( REGISTER_SUBMIT, API );
	assert.equal( owner.view().pending, true );
	assert.deepEqual( transport.posted, [ { apiBase: API, body: { id: "newbie", password: "password1" } } ] );
	await settle();
	assert.equal( owner.isOpen(), false );
	assert.deepEqual( owner.takeCreated(), { id: "Newbie", password: "password1" }, "the stored id wins" );
	assert.equal( owner.takeCreated(), null, "handed back once" );
	assert.match( owner.view().notice, /Newbie created/ );
	owner.frame( API, 16 + 8_000, "login" );
	assert.equal( owner.view().notice, "", "the line expires" );
});

test("a refusal shows the Agent's line and keeps the popup open", async () => {
	const { owner } = await openOwner( [
		{ status: 200, body: { ok: false, code: "ACCOUNT_EXISTS", message: "That ID is already taken." } }
	] );
	owner.type( REGISTER_ID, "taken" );
	owner.type( REGISTER_PASSWORD, "password1" );
	owner.type( REGISTER_CONFIRM, "password1" );
	owner.activate( REGISTER_SUBMIT, API );
	await settle();
	const view = owner.view();
	assert.equal( view.open, true );
	assert.equal( view.pending, false );
	assert.equal( view.error, true );
	assert.equal( view.message, "That ID is already taken." );
	assert.equal( owner.takeCreated(), null );
});

test("an answer after Cancel never lands", async () => {
	const { owner } = await openOwner( [ { status: 200, body: { ok: true, id: "late" } } ] );
	owner.type( REGISTER_ID, "late" );
	owner.type( REGISTER_PASSWORD, "password1" );
	owner.type( REGISTER_CONFIRM, "password1" );
	owner.activate( REGISTER_SUBMIT, API );
	owner.activate( REGISTER_CANCEL, API );
	await settle();
	assert.equal( owner.takeCreated(), null );
	assert.equal( owner.view().notice, "" );
});

test("leaving the login screen closes the popup", async () => {
	const { owner } = await openOwner();
	owner.type( REGISTER_ID, "draft" );
	owner.frame( API, 32, "title" );
	assert.equal( owner.isOpen(), false );
	assert.equal( owner.view().id, "", "the drafts are forgotten" );
});

test("a refusal without a usable message uses the code's text", () => {
	assert.equal( registerRefusalText( { code: "RATE_LIMITED" } ), "Too many registrations. Try again later." );
	assert.equal(
		registerRefusalText( { code: "ACCOUNT_EXISTS", message: "x".repeat( 500 ) } ),
		"That ID is already taken."
	);
	assert.equal( registerRefusalText( { code: "toString" } ), "The account could not be created." );
	assert.equal( registerRefusalText( null ), "The account could not be created." );
});

/*
================
loginFixture

The real title layout at 1024 x 768 on the login screen; render takes the
register view (or none) and returns the controls.
================
*/
function loginFixture() {
	let serial = 0, clock = 1000;
	const jobs = new Map();
	const owner = createTitleUi( {
		available: () => 8,
		request: url => {
			const bytes = readFileSync( CLIENT_PUBLIC_ROOT + new URL( url ).pathname );
			jobs.set( ++serial, bytes.buffer.slice( bytes.byteOffset, bytes.byteOffset + bytes.byteLength ) );
			return serial;
		},
		take: id => {
			const buffer = jobs.get( id );
			jobs.delete( id );
			return buffer ? { kind: "bytes", id, buffer } : null;
		},
		cancel: id => jobs.delete( id )
	}, "https://fixture.invalid" );
	const state = { phase: "login", generation: 1, elapsed: 10, alpha: 1, logoAlpha: 0, error: null };
	const servers = [ {
		id: "open",
		name: "Open",
		onlinePlayers: 3,
		capacity: 100,
		nativeServerId: 1,
		nativeFarmId: 1,
		isTest: false,
		operating: true,
		comingSoon: false,
		transportUrl: "https://127.0.0.1:9002"
	} ];
	const render = register =>
		owner.render( state, 1024, 768, "", "", servers, "open", false, false, {
			hover: null,
			pressed: null,
			focus: null,
			now: clock += 600,
			draft: "",
			offset: 0,
			message: "",
			...(register ? { register } : {})
		} ).controls;
	render();
	render();
	return { owner, render };
}

const CLOSED = {
	open: false,
	id: "",
	password: "",
	confirm: "",
	pending: false,
	message: "",
	error: false,
	notice: ""
};

test("without registration the login row is the native Connect and Exit", t => {
	const { owner, render } = loginFixture();
	t.after( () => owner.dispose() );
	const controls = render();
	const connect = controls.find( c => c.id === "login" ), exit = controls.find( c => c.id === "logout" );
	assert.ok( connect && exit );
	assert.equal( controls.some( c => c.id === REGISTER_OPEN ), false );
	// fitUiGroup may scale the group by a hair; the spacing is still 109.
	assert.equal( Math.round( exit.rect[0] - connect.rect[0] ), 109, "the native spacing: cx - 100 and cx + 9" );
});

test("with registration Register sits between Connect and Exit on one row", t => {
	const { owner, render } = loginFixture();
	t.after( () => owner.dispose() );
	const controls = render( CLOSED );
	const [connect, register, exit] = [ "login", REGISTER_OPEN, "logout" ].map( id =>
		controls.find( c => c.id === id )
	);
	assert.ok( connect && register && exit, "all three buttons render" );
	assert.equal( register.label, "Register" );
	assert.equal( connect.rect[1], register.rect[1] );
	assert.equal( register.rect[1], exit.rect[1] );
	assert.ok( connect.rect[0] + connect.rect[2] <= register.rect[0], "Connect ends before Register" );
	assert.ok( register.rect[0] + register.rect[2] <= exit.rect[0], "Register ends before Exit" );
});

test("the login window and the popup share one panel, larger with room", t => {
	const { owner, render } = loginFixture();
	t.after( () => owner.dispose() );
	const login = render( CLOSED );
	const open = { ...CLOSED, open: true };
	render( open );
	const popup = render( open );
	const pairs = [ [ "account", REGISTER_ID ], [ "password", REGISTER_PASSWORD ] ];
	for ( const [loginId, popupId] of pairs ) {
		const a = login.find( c => c.id === loginId ), b = popup.find( c => c.id === popupId );
		assert.ok( a && b, loginId + " and " + popupId + " render" );
		const round = rect => rect.map( v => Math.round( v * 100 ) / 100 );
		assert.deepEqual( round( b.rect ), round( a.rect ), popupId + " sits where " + loginId + " does" );
	}
	const account = login.find( c => c.id === "account" ), connect = login.find( c => c.id === "login" );
	assert.ok( account.rect[2] > 186, "1024 x 768 has room for the larger panel" );
	assert.ok( connect.rect[2] > 91, "its buttons grow with it" );
});

test("the open popup replaces the login window's controls", t => {
	const { owner, render } = loginFixture();
	t.after( () => owner.dispose() );
	const open = { ...CLOSED, open: true };
	render( open );
	const controls = render( open );
	for ( const id of [ REGISTER_ID, REGISTER_PASSWORD, REGISTER_CONFIRM, REGISTER_SUBMIT, REGISTER_CANCEL ] ) {
		assert.ok( controls.some( c => c.id === id ), id + " renders" );
	}
	assert.equal( controls.find( c => c.id === REGISTER_CONFIRM ).kind, "password" );
	assert.equal( controls.some( c => c.id === "login" || c.id === "account" ), false, "the login window is inert" );
	const pending = render( { ...open, pending: true } );
	assert.equal( pending.find( c => c.id === REGISTER_SUBMIT ).disabled, true, "one registration at a time" );
});
