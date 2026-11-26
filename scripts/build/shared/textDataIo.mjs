import { readFileSync, readdirSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";

/*
================
readTextDataSourceSync

LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1): a VSRO client turns textdataname.txt
and textquest.txt into an index of shard files (TextData_Object.txt, ...), where
v1.150 keeps the rows in the file itself. Read the shards in index order.
================
*/
// Only these tables hold rows in v1.150 but become shard indexes in VSRO; the
// characterdata/itemdata/skilldata indexes exist in both and keep their own readers.
const VSRO_INDEXED_TABLES = new Set( [ "textdataname.txt", "textquest.txt" ] );

/*
================
readVsroIndexedText

The joined shard text when sourcePath is one of VSRO_INDEXED_TABLES written as an
index of shard files, else null. Shared by the sync readers here and readText.
================
*/
export function readVsroIndexedText( sourcePath ) {
	if ( process.env.SRO_VSRO_BASE !== "1" || !VSRO_INDEXED_TABLES.has( path.basename( sourcePath ).toLowerCase() ) ) {
		return null;
	}
	const text = readFileSync( sourcePath, "utf16le" ).replace( /^\ufeff/, "" );
	const lines = text.split( /\r?\n/ ).map( ( line ) => line.trim() ).filter( Boolean );
	if ( !lines.length || !lines.every( ( line ) => !line.includes( "\t" ) && /\.txt$/i.test( line ) ) ) return null;
	const directory = path.dirname( sourcePath );
	const names = new Map( readdirSync( directory ).map( ( name ) => [ name.toLowerCase(), name ] ) );
	return lines.map( ( line ) => {
		const name = names.get( line.toLowerCase() );
		if ( !name ) throw new Error( `[vsro-local] ${path.basename( sourcePath )} lists a missing shard: ${line}` );
		return readFileSync( path.join( directory, name ), "utf16le" ).replace( /^\ufeff/, "" );
	} ).join( "\r\n" );
}

function readTextDataSourceSync( sourcePath ) {
	return readVsroIndexedText( sourcePath ) ?? readFileSync( sourcePath, "utf16le" ).replace( /^\ufeff/, "" );
}

/**
 * Iterate decoded textdata framing without imposing a cell policy. Whole-line
 * comments and blank rows are optional; callers choose whether yielded rows
 * retain authored whitespace for position-sensitive tab formats.
 */
export function* iterateTextDataLines(
	rawText,
	{ trim = false, skipBlank = true, skipComments = true } = {}
) {
	for ( const rawLine of String( rawText ).split( /\r?\n/ ) ) {
		const framed = rawLine.trim();
		if ( skipBlank && !framed ) continue;
		if ( skipComments && framed.startsWith( "//" ) ) continue;
		yield trim ? framed : rawLine;
	}
}

export function stripFullLineComment( rawLine ) {
	return rawLine.trim().startsWith( "//" ) ? "" : rawLine;
}

/**
 * Read the native UTF-16LE textdata framing used by the synchronous data
 * builders. Content columns remain byte-for-byte equivalent after decoding:
 * only the BOM, blank rows, and whole-line comments are removed.
 */
export function readTextDataLinesSync( sourcePath ) {
	const text = readTextDataSourceSync( sourcePath );
	return [ ...iterateTextDataLines( text ) ];
}

/** Split a column-indexed textdata row without trimming or collapsing empty cells. */
export function splitTextDataRow( line ) {
	return line.split( "\t" );
}

/** Read framed textdata lines and split each into position-stable raw cells. */
export function readTextDataRowsSync( sourcePath ) {
	return readTextDataLinesSync( sourcePath ).map( splitTextDataRow );
}

/** 797240 localized-text framing: CR ends records; bare LF belongs to a
 * language cell. Splitting on every LF truncates multiline quest articles. */
export function readLocalizedTextDataRowsSync( sourcePath ) {
	const text = readTextDataSourceSync( sourcePath );
	return text.split( /\r\n?/ ).filter( line => line.trim() && !line.trimStart().startsWith( "//" ) ).map(
		splitTextDataRow
	);
}

/** Preserve the directory's native order; several table folds are last-row-wins. */
export function listTextDataShardNamesSync( textDataDirectory, fileNamePattern ) {
	return readdirSync( textDataDirectory ).filter( ( fileName ) => matches( fileNamePattern, fileName ) );
}

/** Async sibling for resource builders that use the BOM/codepage-aware readText helper. */
export async function listTextDataShardNames( textDataDirectory, fileNamePattern ) {
	return (await readdir( textDataDirectory )).filter( ( fileName ) => matches( fileNamePattern, fileName ) );
}

function matches( pattern, value ) {
	pattern.lastIndex = 0;
	return pattern.test( value );
}
