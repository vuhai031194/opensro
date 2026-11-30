/*
===========================================================================

changelog.test.ts - every kit release has its notes

pack-kit takes a release's notes from the top section of CHANGELOG.md
(tools/changelog.mjs) and refuses a package version without one. These
check the reading, the refusals, and that the repository's own
CHANGELOG.md starts with package.json's version. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
// @ts-expect-error: plain JavaScript build helper
import { packageVersionOf, readChangelog, releaseNotes } from "../tools/changelog.mjs";

const SAMPLE = [
	"# Nhật ký thay đổi",
	"",
	"Lời dẫn cho người viết, không phải ghi chú.",
	"- cũng không phải ghi chú",
	"",
	"## 0.5.0 - 2026-11-30",
	"",
	"- Một",
	"- Hai",
	"",
	"## 0.4.0",
	"- Cũ"
].join( "\n" );

test("Sections are read newest first, with only their - lines", () => {
	const releases = readChangelog( SAMPLE );
	assert.deepEqual( releases, [
		{ version: "0.5.0", date: "2026-11-30", notes: [ "Một", "Hai" ] },
		{ version: "0.4.0", date: "", notes: [ "Cũ" ] }
	] );
});

test("A release needs its section on top, with notes that fit", () => {
	assert.deepEqual( releaseNotes( SAMPLE, "0.5.0" ).release.notes, [ "Một", "Hai" ] );
	assert.throws( () => releaseNotes( SAMPLE, "0.5.1" ), /no section for 0\.5\.1/ );
	assert.throws( () => releaseNotes( SAMPLE, "0.4.0" ), /found 0\.5\.0/ );
	assert.throws( () => releaseNotes( "## 0.6.0\n", "0.6.0" ), /no "-" lines/ );
	assert.throws( () => releaseNotes( `## 0.6.0\n- ${"x".repeat( 201 )}\n`, "0.6.0" ), /over 200/ );
});

test("A published kit version names its package version", () => {
	assert.equal( packageVersionOf( "0.5.0-20261130-1400" ), "0.5.0" );
	assert.equal( packageVersionOf( "checkout" ), "" );
	assert.equal( packageVersionOf( 5 ), "" );
});

test("This repository's CHANGELOG.md starts with package.json's version", () => {
	const root = path.resolve( "." );
	const version = JSON.parse( readFileSync( path.join( root, "package.json" ), "utf8" ) ).version;
	const { release } = releaseNotes( readFileSync( path.join( root, "CHANGELOG.md" ), "utf8" ), version );
	assert.equal( release.version, version );
});
