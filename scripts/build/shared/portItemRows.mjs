/*
===========================================================================

portItemRows.mjs - port-only item rows appended to the itemdata projections

Port-only, not native (owner, 2026-10-14): the attack-pet expansion's
equipment (SRO_ATTACK_PET_EXPANSION). Every pet wears one gear family in
three slots (collar, harness, charm) of degrees 1-10, dropped by monsters
with random blue options. The rows come from the pet design's one source,
the server's embedded companion/petdesign.json (#1631), read in place.
v1.150 has no pet equipment, so each piece is a plain carry item cloned
from a native no-use ETC row (TypeID 3/3/9/0) with an owned32x32 gear icon; its blue
options ride the item body like equipment (item/wire IsPetGearRef). The
server's companion package gives the pieces their meaning.

One list feeds the server bundle, the client presentation and the English
text, so every product sees the same reference IDs and names.

The Item Mall reset scrolls (SRO_STAT_RESET_SCROLL, SRO_SKILL_RESET_SCROLL,
owner, 2026-12-02) ride the same mechanism on a VSRO base, which has no
v1.696 client to take their rows from (scripts/reset_scroll_import.py does
that on the variant build). Each is a clone of the native stat recall scroll
ITEM_MALL_STATS_POINT_RECALL (3/3/13/13, Param1 2) without its level window;
the skill scroll carries Param1 5 and the skill restoration potion's icon.
The rows are always in the data, as the pet gear is: the server's switch
decides what is listed and usable (commerce/resetscrolls.go), so a switch
turned on later needs a GameWorld restart and no asset rebuild.

===========================================================================
*/
import fs from "node:fs";
import path from "node:path";
import { serverSourceRoot } from "../world/paths.mjs";

// The pet design under the server tree; the fingerprint's server-pet-design root.
export const PET_DESIGN_PATH = path.join( "internal", "game", "companion", "petdesign.json" );
const design = JSON.parse( fs.readFileSync( path.join( serverSourceRoot(), PET_DESIGN_PATH ), "utf8" ) );

// The native template: an ETC item with no use, no stats and a ground model.
export const PORT_ITEM_TEMPLATE = "ITEM_ETC_E051021_REDPEARL";
// Logical resource identity for our owned GLB; no retail BSR is replaced.
export const PORT_PET_DROP_MODEL = "item/etc/drop_pet_caravan_collar.bsr";

// itemdata columns (0-based) rewritten in each clone; see enterworld itemrefs.go.
const COL_REF_OBJ_ID = 1;
const COL_CODENAME = 2;
const COL_NATIVE_NAME = 3;
const COL_NAME_SYMBOL = 5;
const COL_DESC_SYMBOL = 6;
const COL_PRICE = 26;
const COL_SELL_PRICE = 31;
const COL_ICON = 54;
const COL_DROP_MODEL = 53;
const COL_MAX_STACK = 57;
const COL_REQUIREMENTS = 32;
const COL_PARAM1 = 118;

// The native scroll the reset scrolls are cloned from, and the cells that
// hold no level window: four typed requirement pairs, types at 32/34/36/38.
export const RESET_SCROLL_TEMPLATE = "ITEM_MALL_STATS_POINT_RECALL";
const LEVEL_FREE = [ "-1", "0", "-1", "0", "-1", "0", "-1", "0" ];

/*
================
RESET_SCROLLS

The two reset scrolls: codenames as commerce/resetscrolls.go names them,
IDs above the VSRO table's highest (41945) and clear of the pet gear
(30100-30339). Param1 picks the server family (action/itemuse_admission.go):
2 is the stat point recall, 5 the skill reset.
================
*/
export const RESET_SCROLLS = Object.freeze( [
	{
		id: 41950,
		codename: "ITEM_MALL_STATS_POINT_RECALL_ALL",
		param1: "2",
		icon: undefined,
		name: "Stat Recall (All Levels)",
		description: "Returns every stat point you have spent: STR and INT go back to their values for your level."
	},
	{
		id: 41951,
		codename: "ITEM_MALL_SKILL_POINT_RECALL_A",
		param1: "5",
		icon: "item\\etc\\mall_skill_restoration_potion.ddj",
		name: "Scroll of Skill Restore",
		description: "Returns every skill and mastery point you have spent: your skills are forgotten and every " +
			"mastery goes back to 0."
	}
] );

/*
================
PORT_ITEMS

Every pet gear row: ID, codename, English name and description, icon and
gold price (sell price a tenth).
================
*/
export const PORT_ITEMS = Object.freeze(
	design.gear.flatMap( degree =>
		degree.items.flatMap( item =>
			[ 0, 1, 2, 3 ].map( seal => ({
				id: item.id + seal * 10,
				seal,
				slot: item.slot,
				degree: degree.degree,
				codename: item.codename + [ "", "_STAR", "_MOON", "_SUN" ][seal],
				icon: `item\\pet\\${item.slot.toLowerCase()}_${String( degree.degree ).padStart( 2, "0" )}.ddj`,
				price: 5000 * degree.degree * degree.degree,
				name: `${item.name} (Degree ${degree.degree})`,
				description: `Attack-pet gear (${item.slot}). Up to ${degree.maxBlues} blues.`
			}) )
		)
	)
);

/*
================
PORT_ITEM_TEXT

The English name and description symbols of every port row.
================
*/
export const PORT_ITEM_TEXT = Object.freeze( Object.fromEntries( [ ...PORT_ITEMS, ...RESET_SCROLLS ].flatMap( item => [
	[ "SN_" + item.codename, item.name ],
	[ "SN_" + item.codename + "_TT_DESC", item.description ]
] ) ) );

/*
================
portItemColumns

The port rows cloned from the template's columns.
================
*/
export function portItemColumns( template ) {
	return PORT_ITEMS.map( item => {
		const columns = [ ...template ];
		columns[0] = "1";
		columns[COL_REF_OBJ_ID] = String( item.id );
		columns[COL_CODENAME] = item.codename;
		columns[COL_NATIVE_NAME] = item.codename;
		columns[COL_NAME_SYMBOL] = "SN_" + item.codename;
		columns[COL_DESC_SYMBOL] = "SN_" + item.codename + "_TT_DESC";
		columns[COL_PRICE] = String( item.price );
		columns[COL_SELL_PRICE] = String( item.price / 10 );
		columns[COL_ICON] = item.icon;
		columns[COL_DROP_MODEL] = PORT_PET_DROP_MODEL;
		columns[COL_MAX_STACK] = "1";
		columns[15] = item.seal ? "2" : "0";
		columns[61] = String( (item.degree - 1) * 3 + (item.seal || 1) );
		return columns;
	} );
}

/*
================
resetScrollColumns

The reset scrolls cloned from the native stat recall scroll's columns: no
level window, Param1 and icon as the scroll needs, the stack and price of a
mall scroll kept.
================
*/
export function resetScrollColumns( template ) {
	return RESET_SCROLLS.map( scroll => {
		const columns = [ ...template ];
		columns[COL_REF_OBJ_ID] = String( scroll.id );
		columns[COL_CODENAME] = scroll.codename;
		columns[COL_NATIVE_NAME] = scroll.codename;
		columns[COL_NAME_SYMBOL] = "SN_" + scroll.codename;
		columns[COL_DESC_SYMBOL] = "SN_" + scroll.codename + "_TT_DESC";
		columns.splice( COL_REQUIREMENTS, LEVEL_FREE.length, ...LEVEL_FREE );
		columns[COL_PARAM1] = scroll.param1;
		if ( scroll.icon ) columns[COL_ICON] = scroll.icon;
		return columns;
	} );
}

/*
================
portRowsFollowing

The port rows that follow one itemdata record: the pet gear after its
template, the reset scrolls after the native stat recall scroll. Empty for
every other record.
================
*/
export function portRowsFollowing( columns ) {
	const codename = columns[COL_CODENAME]?.trim();
	if ( codename === PORT_ITEM_TEMPLATE ) return portItemColumns( columns );
	if ( codename === RESET_SCROLL_TEMPLATE ) return resetScrollColumns( columns );
	return [];
}

/*
================
appendPortItemRecords

Appends the port rows right after their template record in one itemdata
file's text. Idempotent: a row whose codename the text already holds is
not added again.
================
*/
export function appendPortItemRecords( text ) {
	return text.replace( /[^\r]+/g, record => {
		const fields = record.split( "\t" );
		if ( fields[0].trim() !== "1" ) return record;
		const rows = portRowsFollowing( fields ).filter( columns =>
			!text.includes( "\t" + columns[COL_CODENAME] + "\t" )
		);
		return record + rows.map( columns => "\r\n" + columns.join( "\t" ) ).join( "" );
	} );
}
