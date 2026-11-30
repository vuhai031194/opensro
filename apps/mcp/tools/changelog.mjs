/*
===========================================================================

changelog.mjs - the kit's release notes, read from CHANGELOG.md

CHANGELOG.md holds one section per release, newest first:

	## 0.5.0 - 2026-11-30
	- what a player notices, one line each

pack-kit.mjs refuses a kit whose package version has no section at the
top, and puts the top section's lines into kit.json: the /ai page, the
update window and the AI's update notice show them. Only the "-" lines of
a section are notes; the file's own preamble is for the people writing it.

===========================================================================
*/

const RELEASE_HEADING = /^##\s+(\d+\.\d+\.\d+)\s*(?:-\s*(.+?))?\s*$/;
const NOTE_LINE = /^[-*]\s+(.+?)\s*$/;
// What one note may be on the wire: installed kits read kit.json every 15
// minutes, and the update window has room for a few short lines.
export const MAX_NOTE_CHARS = 200;
export const MAX_NOTES = 12;
export const MAX_HISTORY = 10;

/**
 * @typedef {{ version: string, date: string, notes: string[] }} Release
 */

/*
================
readChangelog

Every release section, newest first, as written.
================
*/
/**
 * @param {string} text
 * @returns {Release[]}
 */
export function readChangelog( text ) {
	/** @type {Release[]} */
	const releases = [];
	for ( const raw of text.split( /\r?\n/ ) ) {
		const heading = RELEASE_HEADING.exec( raw );
		if ( heading ) {
			releases.push( { version: heading[1], date: heading[2] ?? "", notes: [] } );
			continue;
		}
		if ( /^#{1,2}\s/.test( raw ) ) continue;
		const note = NOTE_LINE.exec( raw );
		const current = releases.at( -1 );
		if ( note && current ) current.notes.push( note[1] );
	}
	return releases;
}

/*
================
releaseNotes

The release a kit of this package version ships: the top section, which
must be this version and say something. Throws with what to fix.
================
*/
/**
 * @param {string} text
 * @param {string} version
 * @returns {{ release: Release, history: Release[] }}
 */
export function releaseNotes( text, version ) {
	const releases = readChangelog( text );
	const top = releases[0];
	if ( !top || top.version !== version ) {
		throw new Error(
			`CHANGELOG.md has no section for ${version} at the top (found ${top?.version ?? "none"}): ` +
				`add "## ${version} - <date>" with what players will notice`
		);
	}
	if ( !top.notes.length ) throw new Error( `CHANGELOG.md section ${version} has no "-" lines` );
	const long = top.notes.find( note => note.length > MAX_NOTE_CHARS );
	if ( long ) throw new Error( `CHANGELOG.md ${version}: a line is over ${MAX_NOTE_CHARS} characters: ${long}` );
	if ( top.notes.length > MAX_NOTES ) throw new Error( `CHANGELOG.md ${version}: more than ${MAX_NOTES} lines` );
	return { release: top, history: releases.slice( 0, MAX_HISTORY ) };
}

/*
================
packageVersionOf

The package version a published kit version starts with
("0.5.0-20261130-1400" -> "0.5.0"), or "" for anything else.
================
*/
/**
 * @param {unknown} kitVersion
 * @returns {string}
 */
export function packageVersionOf( kitVersion ) {
	const match = typeof kitVersion === "string" ? /^(\d+\.\d+\.\d+)-\d{8}-\d{4}$/.exec( kitVersion ) : null;
	return match ? match[1] : "";
}
