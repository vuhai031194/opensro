/*
===========================================================================

vsroCharacterData.mjs - VSRO characterdata rows in the v1.150 column layout

LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1). The VSRO 1.188 client's
characterdata has 104 columns: it lacks the six status-resistance columns
that v1.150 keeps right after MaxMP (columns 61-66, ResistFrozen onward).
Every later column therefore sits six places early. The server reads the
v1.150 positions (monster.colPhysicalDef = 77, colBlockRate = 82, ...), so
a VSRO row put PD at the hit-rate cell and the 3000 ms knockdown recovery
in the block-rate cell: a 184% block chance that blocked every hit, both
ways. Inserting the six columns (as 0: the VSRO client data carries no
resistances) restores the layout for every server reader at once.

Verified on the VSRO data: MOB_CH_MANGNYANG reads PD 7, MD 10, ER 27,
BR 0, HR 27, KORecover 3000 and default skills 160/161 once shifted.

===========================================================================
*/

// A VSRO 1.188 characterdata row; v1.150 rows are wider.
export const VSRO_CHARACTER_COLUMNS = 104;
// v1.150's six resistance columns start after MaxMP (column 60).
export const RESIST_COLUMN_FIRST = 61;
export const RESIST_COLUMN_COUNT = 6;
const RESIST_FILL = "0";
const UTF16_BOM = "﻿";

/*
================
vsroCharacterLayoutEnabled
================
*/
export function vsroCharacterLayoutEnabled( env = process.env ) {
	return env.SRO_VSRO_BASE === "1";
}

/*
================
normalizeVsroCharacterRow

A VSRO-width row with the v1.150 resistance columns inserted; any other row
(a header, an index line, a row already in the v1.150 layout) unchanged.
================
*/
export function normalizeVsroCharacterRow( cols ) {
	if ( cols.length !== VSRO_CHARACTER_COLUMNS ) return cols;
	return [
		...cols.slice( 0, RESIST_COLUMN_FIRST ),
		...Array( RESIST_COLUMN_COUNT ).fill( RESIST_FILL ),
		...cols.slice( RESIST_COLUMN_FIRST )
	];
}

/*
================
normalizeVsroCharacterDataBytes

One characterdata shard file's bytes with every VSRO-width row normalized.
The UTF-16LE encoding, its byte-order mark and each line's ending are kept.
================
*/
export function normalizeVsroCharacterDataBytes( bytes ) {
	const text = Buffer.from( bytes ).toString( "utf16le" );
	const bom = text.startsWith( UTF16_BOM ) ? UTF16_BOM : "";
	const body = bom ? text.slice( bom.length ) : text;
	const out = body.split( /(\r?\n)/ ).map( ( part, index ) =>
		index % 2 === 1 ? part : normalizeVsroCharacterRow( part.split( "\t" ) ).join( "\t" )
	);
	return Buffer.from( bom + out.join( "" ), "utf16le" );
}
