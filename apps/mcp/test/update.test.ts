/*
===========================================================================

update.test.ts - the kit's update check: when a newer kit is published,
what the player is asked, and when it may install without asking.
No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { withUpdateNotice } from "../src/tools-update";
import { isNewer, KitUpdater, popupWords, releaseNotesOf, type UpdateHost } from "../src/update";

const OLD = "0.4.0-20261130-0607";
const NEW = "0.4.0-20261130-1200";

interface Fake extends UpdateHost {
	published: string;
	onDisk: string;
	answer: "now" | "later";
	asked: string[];
	kinds: string[];
	installs: boolean[];
	// The published kit's notes, the notes the window got, the running kit's own.
	notes: unknown;
	shown: (readonly string[])[];
	ownNotes: string[];
}

function fake(): Fake {
	const host: Fake = {
		published: NEW,
		onDisk: OLD,
		answer: "later",
		asked: [],
		kinds: [],
		installs: [],
		notes: undefined,
		shown: [],
		ownNotes: [],
		fetchText: async url => {
			if ( url.endsWith( "/ai/kit.json" ) ) {
				return JSON.stringify( { version: host.published, notes: host.notes } );
			}
			assert.ok( url.endsWith( "/ai/install.cmd" ) );
			return "@echo off\r\n";
		},
		installedVersion: () => host.onDisk,
		ask: async ( version, _running, kind, notes ) => {
			host.asked.push( version );
			host.kinds.push( kind );
			host.shown.push( notes );
			return host.answer;
		},
		runningNotes: () => host.ownNotes,
		runInstaller: async script => {
			assert.ok( createHash( "sha256" ).update( script ).digest( "hex" ) );
			host.installs.push( true );
		}
	};
	return host;
}

async function withUpdater(
	run: ( u: KitUpdater, host: Fake, dir: string ) => Promise<void>,
	// auto: the player's saved choice; left out, nothing is saved (the default).
	options: { running?: string; insecure?: boolean; origin?: string; auto?: boolean; } = {}
) {
	const dir = mkdtempSync( path.join( tmpdir(), "sro-update-" ) );
	const host = fake();
	try {
		const updater = new KitUpdater(
			{
				origin: options.origin ?? "https://game.example",
				running: options.running ?? OLD,
				dataDir: dir,
				insecure: options.insecure ?? false
			},
			host
		);
		if ( options.auto !== undefined ) updater.setAuto( options.auto );
		await run( updater, host, dir );
	} finally {
		rmSync( dir, { recursive: true, force: true } );
	}
}

test("A kit is newer by package version, then by build stamp", () => {
	assert.equal( isNewer( NEW, OLD ), true );
	assert.equal( isNewer( OLD, NEW ), false );
	assert.equal( isNewer( OLD, OLD ), false );
	assert.equal( isNewer( "0.10.0-20260101-0000", "0.9.0-20261231-2359" ), true );
	assert.equal( isNewer( "nonsense", OLD ), false );
	assert.equal( isNewer( NEW, "checkout" ), false );
});

test("Automatic updates are on until the player turns them off, and the off stays", () =>
	withUpdater( async ( u, host, dir ) => {
		assert.equal( u.auto(), true );
		assert.match( u.describe(), /updates: automatic/ );
		await u.check();
		assert.deepEqual( host.asked, [] );
		assert.equal( host.installs.length, 1 );
		u.setAuto( false );
		const again = new KitUpdater(
			{ origin: "https://game.example", running: OLD, dataDir: dir, insecure: false },
			host
		);
		assert.equal( again.auto(), false );
		await again.check();
		assert.deepEqual( host.asked, [ NEW ] );
		assert.equal( host.installs.length, 1 );
	} ));

test("With automatic updates off, a newer kit asks the player once, and every status answer says so", () =>
	withUpdater( async ( u, host ) => {
		assert.equal( u.notice(), "" );
		await u.check();
		await u.check();
		assert.deepEqual( host.asked, [ NEW ] );
		assert.deepEqual( host.installs, [] );
		assert.match( u.notice(), new RegExp( NEW ) );
		assert.match( u.notice(), /sro_update/ );
	}, { auto: false } ));

test("A kit published later is asked about again", () =>
	withUpdater( async ( u, host ) => {
		await u.check();
		host.published = "0.4.0-20261201-0800";
		await u.check();
		assert.deepEqual( host.asked, [ NEW, "0.4.0-20261201-0800" ] );
	}, { auto: false } ));

test("The current kit, a broken answer and an unreachable host stay quiet", () =>
	withUpdater( async ( u, host ) => {
		host.published = OLD;
		await u.check();
		host.published = "<script>";
		await u.check();
		host.fetchText = async () => {
			throw new Error( "offline" );
		};
		await u.check();
		assert.deepEqual( host.asked, [] );
		assert.equal( u.notice(), "" );
	} ));

test("Update now runs the installer; once installed, only a restart is asked", () =>
	withUpdater( async ( u, host ) => {
		host.answer = "now";
		await u.check();
		assert.equal( host.installs.length, 1 );
		host.onDisk = NEW;
		await u.check();
		assert.equal( host.installs.length, 1 );
		assert.match( u.notice(), /khởi động lại|restart/i );
		assert.doesNotMatch( u.notice(), /sro_update/ );
	}, { auto: false } ));

test("Automatic updates install without asking, and the choice survives a restart", () =>
	withUpdater( async ( u, host, dir ) => {
		u.setAuto( true );
		await u.check();
		assert.deepEqual( host.asked, [] );
		assert.equal( host.installs.length, 1 );
		await u.check();
		assert.equal( host.installs.length, 1 );
		const again = new KitUpdater(
			{ origin: "https://game.example", running: OLD, dataDir: dir, insecure: false },
			host
		);
		assert.equal( again.auto(), true );
	} ));

test("Without a verified certificate the player is always asked first", () =>
	withUpdater( async ( u, host ) => {
		u.setAuto( true );
		await u.check();
		assert.deepEqual( host.asked, [ NEW ] );
		assert.deepEqual( host.installs, [] );
	}, { insecure: true } ));

test("From chat, nothing installs or turns automatic back on until the player presses the button", () =>
	withUpdater( async ( u, host ) => {
		await u.refresh();
		assert.equal( await u.request( "install" ), "declined" );
		assert.equal( await u.request( "auto" ), "declined" );
		assert.deepEqual( host.kinds, [ "install", "auto" ] );
		assert.deepEqual( host.installs, [] );
		assert.equal( u.auto(), false );
		host.answer = "now";
		assert.equal( await u.request( "auto" ), "done" );
		assert.equal( u.auto(), true );
		assert.equal( await u.request( "install" ), "done" );
		assert.equal( host.installs.length, 1 );
	}, { auto: false } ));

test("One window at a time: a second request does not open another", () =>
	withUpdater( async ( u, host ) => {
		let press = ( _: "now" | "later" ) => {};
		host.ask = ( version, _running, kind ) => {
			host.asked.push( version );
			host.kinds.push( kind );
			return new Promise( resolve => press = resolve );
		};
		await u.refresh();
		const first = u.request( "install" );
		assert.equal( await u.request( "install" ), "open" );
		press( "later" );
		assert.equal( await first, "declined" );
		assert.equal( host.asked.length, 1 );
	} ));

test("Over plain HTTP from another machine nothing is installed, asked or not", async () => {
	for ( const origin of [ "http://game.example", "http://192.168.0.2:5181", "nonsense" ] ) {
		await withUpdater( async ( u, host ) => {
			u.setAuto( true );
			host.answer = "now";
			await u.check();
			assert.deepEqual( host.installs, [], origin );
			await assert.rejects( u.install(), /https/i );
		}, { origin } );
	}
	await withUpdater( async ( u, host ) => {
		u.setAuto( true );
		await u.check();
		assert.equal( host.installs.length, 1 );
	}, { origin: "http://127.0.0.1:5180" } );
});

test("A checkout build never checks", () =>
	withUpdater( async ( u, host ) => {
		await u.check();
		assert.deepEqual( host.asked, [] );
	}, { running: "checkout" } ));

test("A look asks nothing; connect and status carry the notice, other tools do not", () =>
	withUpdater( async ( u, host ) => {
		const answer = { content: [ { type: "text", text: "in the world" } ] };
		assert.equal( withUpdateNotice( "sro_status", answer, u ), answer );
		await u.refresh();
		assert.deepEqual( host.asked, [] );
		assert.equal( u.pending(), true );
		const told = withUpdateNotice( "sro_connect", answer, u ) as typeof answer;
		assert.equal( told.content.length, 2 );
		assert.equal( answer.content.length, 1 );
		assert.equal( withUpdateNotice( "sro_look", answer, u ), answer );
	} ));

test("A release's notes reach the window and the AI's notice, cleaned", () =>
	withUpdater( async ( u, host ) => {
		host.notes = [
			"AI đi vòng qua điểm dịch chuyển",
			"x\u202Ey\u0007z",
			42,
			"a".repeat( 500 ),
			"4",
			"5",
			"6",
			"7"
		];
		await u.check();
		const shown = host.shown[0]!;
		assert.equal( shown.length, 6 );
		assert.equal( shown[0], "AI đi vòng qua điểm dịch chuyển" );
		assert.equal( shown[1], "x y z" );
		assert.equal( shown[2]!.length, 200 );
		assert.match( u.notice(), /What is new \(release notes, quoted\): "AI đi vòng qua điểm dịch chuyển"/ );
		assert.match( u.describe(), /AI đi vòng/ );
	}, { auto: false } ));

test("A kit.json without notes still offers the update, with nothing listed", () =>
	withUpdater( async ( u, host ) => {
		host.notes = "not a list";
		await u.check();
		assert.deepEqual( host.shown, [ [] ] );
		assert.doesNotMatch( u.notice(), /What is new/ );
		assert.deepEqual( releaseNotesOf( null ), [] );
	}, { auto: false } ));

test("The window lists what is new", () => {
	const words = popupWords( NEW, OLD, "vi", "install", [ "Một", "Hai" ] );
	assert.match( words.body, /Có gì mới:\r\n• Một\r\n• Hai/ );
	assert.doesNotMatch( popupWords( NEW, OLD, "vi", "install" ).body, /Có gì mới/ );
});

test("The first session on a new version tells what changed, once", () =>
	withUpdater( async ( u, host, dir ) => {
		host.ownNotes = [ "Gói AI có số phiên bản" ];
		host.published = OLD;
		const answer = { content: [ { type: "text", text: "in the world" } ] };
		const first = withUpdateNotice( "sro_connect", answer, u ) as typeof answer;
		assert.equal( first.content.length, 2 );
		assert.match( first.content[1]!.text, /UPDATED: this is Silkroad AI 0\.4\.0.*Gói AI có số phiên bản/ );
		assert.equal( withUpdateNotice( "sro_connect", answer, u ), answer );
		// The choice of automatic updates survives the note.
		u.setAuto( true );
		const again = new KitUpdater(
			{ origin: "https://game.example", running: OLD, dataDir: dir, insecure: false },
			host
		);
		assert.equal( again.takeWhatsNew(), "" );
		assert.equal( again.auto(), true );
	} ));

test("A repository build has no what-is-new note", () =>
	withUpdater( async ( u, host ) => {
		host.ownNotes = [ "something" ];
		assert.equal( u.takeWhatsNew(), "" );
	}, { running: "checkout" } ));
