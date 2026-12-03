/*
===========================================================================

names.ts - display names from the server's game-data textdata

The client simulation knows reference ids and codenames; the display
names live in textdata, which the browser loads on its main thread. The
MCP reads the same rows from the server's game-data projection:

	characterdata_*.txt / itemdata_*.txt   col1 id, col2 CodeName, col5 NameStrID
	textdata_*.txt / textzonename.txt      col1 key, col8 English, col9 Vietnamese

Missing data is not an error: names fall back to a tidied codename.

===========================================================================
*/
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { decodeTcvn3 } from "./tcvn3";

export type Language = "en" | "vi";

const COL_ID = 1, COL_CODENAME = 2, COL_NAMESTRID = 5;
// characterdata: the most HP, read for the pets (one row a level).
const COL_MAX_HP = 59;
const PET_ROW = /^COS_P_/;
const petHp = new Map<number, number>();
// itemdata only: the item's base shop price (ITEM_ETC_HP_POTION_01 60), and
// its first requirement: type 1 is the character level (a D2 spear: 1, 8).
const COL_ITEM_PRICE = 26, COL_ITEM_REQ_TYPE = 32, COL_ITEM_REQ_LEVEL = 33;
const REQ_CHARACTER_LEVEL = 1;
const COL_EN = 8, COL_VI = 9;
// skilldata: effect tags and their arguments from column 69 on. "att" is
// damage; a freeze ("fz"), stun ("st") or frostbite ("fb") without it makes
// a skill that only holds its target.
const COL_SKILL_ID = 1, SKILL_PARAMS_FROM = 69;
const ATTACK_TAG = 0x617474;
const CONTROL_TAGS = [ [ 0x667a, "freeze" ], [ 0x7374, "stun" ], [ 0x6662, "slow" ] ] as const;

export type ControlKind = (typeof CONTROL_TAGS)[number][1];

const controlById = new Map<number, ControlKind>();
// itemdata: TypeID1..4 from column 9, Param1..6 at every second column from
// 118. A character's cures are TypeID 3/3/2: TypeID4 1 treats one state at a
// grade (Param1 mask, Param2 grade), 6 and the mall's bags (8) remove cure
// points from states 0..5; 7 is the pet's.
const COL_ITEM_TYPES = 9, COL_ITEM_PARAMS = 118, PARAM_STRIDE = 2, CURE_STATES = 6;
const CURE_BY_GRADE = "3,3,2,1";
const CURE_BY_POINTS: ReadonlySet<string> = new Set( [ "3,3,2,6", "3,3,2,8" ] );
// A bag's -1 points are the server's largest cure (uint16 of -1).
const MOST_CURE_POINTS = 0xffff;

export type CureItem =
	| { readonly kind: "points"; readonly points: readonly number[]; }
	| { readonly kind: "grade"; readonly mask: number; readonly grade: number; };

const cureByCodename = new Map<string, CureItem>();

const codenameById = new Map<number, string>();
const idByCodename = new Map<string, number>();
const nameStrByCodename = new Map<string, string>();
const priceByCodename = new Map<string, number>();
const levelByCodename = new Map<string, number>();
const textByKey = new Map<string, { en: string; vi: string; }>();
let language: Language = "en";

// Where NPCs stand (npcpos.txt: ref id, region, x, y, z), for planning
// trips to NPCs the player cannot see yet.
export interface Place {
	readonly codename: string;
	readonly name: string;
	// What a search matches: display name, English name and codename.
	readonly search: string;
	readonly regionId: number;
	readonly x: number;
	readonly z: number;
}
export const places: Place[] = [];
const masteryNameCode = new Map<number, string>();
const levelExp = new Map<number, number>();
// leveldata column 5: the monster EXP basis the server divides skill EXP by
// (action/reward.go: SEXP = ExpToGive * grade * 100 / basis * factors).
const monsterExpBasis = new Map<number, number>();
// Mastery training SP by current mastery level (the client's masteryCosts shape).
export const masteryCost: Record<number, number> = {};

// A pet's most HP at its level; undefined for another character or unloaded data.
export function petMaxHp( refObjId: number ): number | undefined {
	return petHp.get( refObjId ) || undefined;
}

/*
================
levelEconomy

What a level costs and pays: the EXP to the next level, the SP of one
mastery level trained at this level, and the monster EXP basis the
server's skill EXP is divided by. Undefined past the level table.
================
*/
export function levelEconomy(
	level: number
): { expRequired: number; masteryCost: number; monsterExpBasis: number; } | undefined {
	const exp = levelExp.get( level ), basis = monsterExpBasis.get( level ), cost = masteryCost[level];
	if ( exp === undefined || basis === undefined || cost === undefined ) return undefined;
	return { expRequired: exp, masteryCost: cost, monsterExpBasis: basis };
}

/*
================
experienceToLevel
================
*/
export function experienceToLevel( level: number ): number | undefined {
	return levelExp.get( level );
}

/*
================
masteryName
================
*/
export function masteryName( id: number ): string {
	return text( masteryNameCode.get( id ) ) ?? `mastery ${id}`;
}
let loadedFrom = "";

/*
================
readUtf16Rows
================
*/
export function readUtf16Rows( path: string ): string[][] {
	const raw = readFileSync( path );
	const text = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString( "utf16le" ).slice( 1 ) : raw.toString( "utf8" );
	const rows: string[][] = [];
	for ( const line of text.split( /\r?\n/ ) ) {
		if ( !line || line.startsWith( "//" ) ) continue;
		rows.push( line.split( "\t" ) );
	}
	return rows;
}

/*
================
loadNames
================
*/
export function loadNames( dir: string, lang: Language ): string {
	language = lang;
	if ( !dir || !existsSync( dir ) ) return `textdata not found at ${dir || "(unset)"}`;
	const files = readdirSync( dir );
	let refRows = 0, textRows = 0;
	for ( const file of files ) {
		if ( !/^(characterdata|itemdata)(_\d+)?\.txt$/i.test( file ) ) continue;
		const items = /^itemdata/i.test( file );
		for ( const row of readUtf16Rows( join( dir, file ) ) ) {
			const id = Number( row[COL_ID] ), codename = row[COL_CODENAME], nameStr = row[COL_NAMESTRID];
			if ( !Number.isInteger( id ) || !codename ) continue;
			codenameById.set( id, codename );
			idByCodename.set( codename, id );
			if ( nameStr && nameStr !== "xxx" ) nameStrByCodename.set( codename, nameStr );
			const price = Number( row[COL_ITEM_PRICE] );
			if ( items && price > 0 ) priceByCodename.set( codename, price );
			if ( items ) noteCure( codename, row );
			if ( !items && PET_ROW.test( codename ) ) petHp.set( id, Number( row[COL_MAX_HP] ) || 0 );
			const required = Number( row[COL_ITEM_REQ_LEVEL] );
			if ( items && Number( row[COL_ITEM_REQ_TYPE] ) === REQ_CHARACTER_LEVEL && required > 1 ) {
				levelByCodename.set( codename, required );
			}
			refRows++;
		}
	}
	loadControlSkills( dir, files );
	for ( const file of files ) {
		if ( !/^text.*\.txt$/i.test( file ) ) continue;
		for ( const row of readUtf16Rows( join( dir, file ) ) ) {
			const key = row[1];
			if ( !key ) continue;
			const en = row[COL_EN] ?? "", vi = decodeTcvn3( row[COL_VI] ?? "" );
			if ( en || vi ) {
				textByKey.set( key, { en, vi } );
				textRows++;
			}
		}
	}
	// leveldata.txt: level, EXP to the next level, mastery training SP at that level.
	const levels = join( dir, "leveldata.txt" );
	if ( existsSync( levels ) ) {
		for ( const row of readUtf16Rows( levels ) ) {
			const level = Number( row[0] ), exp = Number( row[1] ), sp = Number( row[2] ), basis = Number( row[5] );
			if ( !Number.isInteger( level ) ) continue;
			if ( Number.isFinite( exp ) ) levelExp.set( level, exp );
			if ( Number.isFinite( sp ) ) masteryCost[level] = sp;
			if ( Number.isFinite( basis ) && basis > 0 ) monsterExpBasis.set( level, basis );
		}
	}
	// Mastery ids and their UI name codes (skillmasterydata.txt: id, name, code).
	const masteries = join( dir, "skillmasterydata.txt" );
	if ( existsSync( masteries ) ) {
		for ( const row of readUtf16Rows( masteries ) ) {
			const id = Number( row[0] );
			if ( Number.isInteger( id ) && row[2] && row[2] !== "xxx" ) masteryNameCode.set( id, row[2] );
		}
	}
	const npcpos = join( dir, "npcpos.txt" );
	if ( existsSync( npcpos ) ) {
		for ( const row of readUtf16Rows( npcpos ) ) {
			const ref = Number( row[0] ), region = Number( row[1] ), x = Number( row[2] ), z = Number( row[4] );
			const codename = codenameById.get( ref );
			if ( !codename?.startsWith( "NPC_" ) || !Number.isFinite( x ) || !Number.isFinite( z ) ) continue;
			const name = nameForCodename( codename );
			places.push( { codename, name, search: searchKey( name, codename ), regionId: region, x, z } );
		}
	}
	loadedFrom = dir;
	return `names: ${refRows} reference rows, ${textRows} text rows, ${places.length} NPC places from ${dir}`;
}

/*
================
noteCure

An itemdata row that cures a character's states is remembered.
================
*/
function noteCure( codename: string, row: readonly string[] ) {
	const types = row.slice( COL_ITEM_TYPES, COL_ITEM_TYPES + 4 ).join( "," );
	const param = ( i: number ) => Number( row[COL_ITEM_PARAMS + i * PARAM_STRIDE] );
	if ( types === CURE_BY_GRADE ) {
		cureByCodename.set( codename, { kind: "grade", mask: param( 0 ), grade: param( 1 ) } );
	} else if ( CURE_BY_POINTS.has( types ) ) {
		const points = Array.from( { length: CURE_STATES }, ( _, i ) => param( i ) );
		cureByCodename.set( codename, {
			kind: "points",
			points: points.map( n => n < 0 ? MOST_CURE_POINTS : n )
		} );
	}
}

/*
================
cureItem

What an item cures; undefined for anything else.
================
*/
export function cureItem( codename: string ): CureItem | undefined {
	return cureByCodename.get( codename );
}

/*
================
loadControlSkills

The skills that hold a target and hurt nothing, from skilldata_*.txt (the
enc copies are skipped).
================
*/
function loadControlSkills( dir: string, files: readonly string[] ) {
	controlById.clear();
	for ( const file of files ) {
		if ( !/^skilldata_\d+\.txt$/i.test( file ) ) continue;
		for ( const row of readUtf16Rows( join( dir, file ) ) ) {
			const id = Number( row[COL_SKILL_ID] );
			if ( row[0] !== "1" || !Number.isInteger( id ) ) continue;
			const params = new Set( row.slice( SKILL_PARAMS_FROM ).map( Number ) );
			if ( params.has( ATTACK_TAG ) ) continue;
			const hit = CONTROL_TAGS.find( ( [tag] ) => params.has( tag ) );
			if ( hit ) controlById.set( id, hit[1] );
		}
	}
}

/*
================
controlSkillKind

How a skill that deals no damage holds its target; undefined for any other.
================
*/
export function controlSkillKind( id: number ): ControlKind | undefined {
	return controlById.get( id );
}

/*
================
priceForCodename

An item's base shop price from itemdata; undefined when unknown.
================
*/
export function priceForCodename( codename: string ): number | undefined {
	return priceByCodename.get( codename );
}

/*
================
levelForCodename

The character level an item asks before it can be worn or used, from
itemdata; undefined when it asks none above 1.
================
*/
export function levelForCodename( codename: string ): number | undefined {
	return levelByCodename.get( codename );
}

export function namesLoaded(): string {
	return loadedFrom;
}

/*
================
text
================
*/
export function text( key: string | undefined ): string | undefined {
	if ( !key ) return undefined;
	const row = textByKey.get( key );
	if ( !row ) return undefined;
	return (language === "vi" ? row.vi || row.en : row.en || row.vi) || undefined;
}

/*
================
tidyCodename

MOB_CH_TIGER -> "Tiger", ITEM_ETC_HP_POTION_01 -> "Hp Potion 01".
================
*/
export function tidyCodename( codename: string ): string {
	const words = codename
		.replace( /^(MOB|NPC|ITEM|CHAR|COS|SKILL)_/, "" )
		.replace( /^(CH|EU|OV|ETC|COMMON|MALL|EVENT)_/, "" )
		.split( "_" )
		.filter( Boolean );
	return words.map( w => w.charAt( 0 ) + w.slice( 1 ).toLowerCase() ).join( " " ) || codename;
}

/*
================
nameForCodename
================
*/
export function nameForCodename( codename: string | undefined ): string {
	if ( !codename ) return "";
	return text( nameStrByCodename.get( codename ) ) ?? text( `SN_${codename}` ) ?? tidyCodename( codename );
}

/*
================
nameForSkill

Skill rows name their text by convention: SN_ plus the codename without
its level suffix (SKILL_CH_SWORD_SMASH_A_01 -> SN_SKILL_CH_SWORD_SMASH_A).
================
*/
export function nameForSkill( codename: string | undefined ): string {
	if ( !codename ) return "";
	const family = codename.replace( /_\d+$/, "" );
	// A chain's steps (SKILL_CH_SWORD_CHAIN_A_1S_01) share the chain's name
	// key (SN_SKILL_CH_SWORD_CHAIN_A, skilldata column 62); without it the
	// model read "Sword Chain A 1s 01" (playtest, 2026-11-27).
	const chain = family.replace( /_\d+S$/, "" );
	return text( `SN_${codename}` ) ?? text( `SN_${family}` ) ?? text( `SN_${chain}` ) ?? text( codename ) ??
		tidyCodename( codename.replace( /^SKILL_/, "" ) );
}

/*
================
codenameForRef
================
*/
export function codenameForRef( refObjId: number ): string | undefined {
	return codenameById.get( refObjId );
}

/*
================
refForCodename
================
*/
export function refForCodename( codename: string ): number | undefined {
	return idByCodename.get( codename );
}

/*
================
nameForRef
================
*/
/*
================
searchKey

The lower-case text a name search matches: the shown name plus the
English name and the codename, so "Herbalist" finds the herbalist while
names are shown in Vietnamese.
================
*/
export function searchKey( shown: string, codename: string | undefined ): string {
	if ( !codename ) return shown.toLowerCase();
	const english = textIn( nameStrByCodename.get( codename ), "en" ) ?? textIn( `SN_${codename}`, "en" ) ?? "";
	return `${shown} ${english} ${codename}`.toLowerCase();
}

/*
================
itemSearch / skillSearch / masterySearch

Search keys for items, skills and masteries: shown, English and codename.
================
*/
export function itemSearch( codename: string | undefined ): string {
	return searchKey( nameForCodename( codename ), codename );
}

export function skillSearch( codename: string | undefined ): string {
	if ( !codename ) return "";
	const family = codename.replace( /_\d+$/, "" );
	const english = textIn( `SN_${codename}`, "en" ) ?? textIn( `SN_${family}`, "en" ) ?? "";
	return `${nameForSkill( codename )} ${english} ${codename}`.toLowerCase();
}

export function masterySearch( id: number ): string {
	return `${masteryName( id )} ${textIn( masteryNameCode.get( id ), "en" ) ?? ""}`.toLowerCase();
}

function textIn( key: string | undefined, lang: Language ): string | undefined {
	if ( !key ) return undefined;
	const row = textByKey.get( key );
	if ( !row ) return undefined;
	return (lang === "vi" ? row.vi : row.en) || undefined;
}

export function nameForRef( refObjId: number, fallback = "" ): string {
	const codename = codenameById.get( refObjId );
	if ( !codename ) return fallback || `#${refObjId}`;
	return nameForCodename( codename );
}

/*
================
zoneName

textzonename keys are region ids; the field uses the region's own id.
================
*/
export function zoneName( regionId: number ): string | undefined {
	return text( String( regionId ) );
}
