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
import { isNewer, KitUpdater, type UpdateHost } from "../src/update";

const OLD = "0.4.0-20261130-0607";
const NEW = "0.4.0-20261130-1200";

interface Fake extends UpdateHost {
	published: string;
	onDisk: string;
	answer: "now" | "later";
	asked: string[];
	installs: boolean[];
}

function fake(): Fake {
	const host: Fake = {
		published: NEW,
		onDisk: OLD,
		answer: "later",
		asked: [],
		installs: [],
		fetchText: async url => {
			if ( url.endsWith( "/ai/kit.json" ) ) return JSON.stringify( { version: host.published } );
			assert.ok( url.endsWith( "/ai/install.cmd" ) );
			return "@echo off\r\n";
		},
		installedVersion: () => host.onDisk,
		ask: async version => {
			host.asked.push( version );
			return host.answer;
		},
		runInstaller: async script => {
			assert.ok( createHash( "sha256" ).update( script ).digest( "hex" ) );
			host.installs.push( true );
		}
	};
	return host;
}

async function withUpdater(
	run: ( u: KitUpdater, host: Fake, dir: string ) => Promise<void>,
	options: { running?: string; insecure?: boolean; } = {}
) {
	const dir = mkdtempSync( path.join( tmpdir(), "sro-update-" ) );
	const host = fake();
	try {
		await run(
			new KitUpdater(
				{
					origin: "https://game.example",
					running: options.running ?? OLD,
					dataDir: dir,
					insecure: options.insecure ?? false
				},
				host
			),
			host,
			dir
		);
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

test("A newer kit asks the player once, and every status answer says so", () =>
	withUpdater( async ( u, host ) => {
		assert.equal( u.notice(), "" );
		await u.check();
		await u.check();
		assert.deepEqual( host.asked, [ NEW ] );
		assert.deepEqual( host.installs, [] );
		assert.match( u.notice(), new RegExp( NEW ) );
		assert.match( u.notice(), /sro_update/ );
	} ));

test("A kit published later is asked about again", () =>
	withUpdater( async ( u, host ) => {
		await u.check();
		host.published = "0.4.0-20261201-0800";
		await u.check();
		assert.deepEqual( host.asked, [ NEW, "0.4.0-20261201-0800" ] );
	} ));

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
	} ));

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
