/*
===========================================================================

tools-gear.ts - wear the best gear the character can

sro_equip wears or takes off an item the way a double-click does (the
client's socket table; the server adds the companion moves: a shield off
for a two-handed weapon, arrows in for a bow). gearGuide (sro_guide
topic=gear) compares worn gear with the bag and with the open shop's
goods, using the client's own wear rules and tooltip numbers (gear.ts).

===========================================================================
*/
import { z } from "zod";
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { equipmentSocket, itemActivation } from "@/engine/foundation/gameplay/item-activation";
import { itemEquipmentOverlay } from "@/engine/foundation/ui/item-equipment-overlay";
import { BAG_FIRST_SLOT } from "./actions";
import type { HeadlessClient } from "./client";
import { fail, guard, ok, requireWorld, type Ctx } from "./context";
import {
	BUILD_WEAPONS,
	degreeOf,
	findUpgrades,
	gearScore,
	SOCKET_NAMES,
	WEAPON_KINDS,
	weaponKind,
	type StatStyleLike
} from "./gear";
import type { SavedBuild } from "./guide";
import { itemSearch, masteryName, nameForCodename, nameForRef, text } from "./names";

const MOVE_WAIT_MS = 5000;

function itemLabel( item: InventoryItem ): string {
	const name = item.codename ? nameForCodename( item.codename ) : nameForRef( item.refObjId, item.name ?? "" );
	const degree = degreeOf( item );
	const kind = weaponKind( item );
	return `${name}${item.plus ? ` +${item.plus}` : ""}${degree ? ` (D${degree}` : ""}${
		kind !== undefined && WEAPON_KINDS[kind] ? `${degree ? ", " : " ("}${WEAPON_KINDS[kind]}` : ""
	}${degree || kind !== undefined ? ")" : ""}`;
}

function canWear( c: HeadlessClient ): ( item: InventoryItem ) => boolean {
	const g = c.gameplay;
	const progression = g?.progression ?? { masteries: [] };
	const identity = { country: g?.guide?.country, sex: g?.localSex };
	return item => itemEquipmentOverlay( item, progression, identity, g?.inventory ?? [] ) !== "icon_disable";
}

/*
================
wearNeeds

What an item asks that the character lacks, read from the item's own
requirement rows the way the client greys its icon (item-equipment-
overlay): the game's refusal names no level or mastery (playtest,
2026-11-27: a D2 spear at level 7). Empty when nothing is known.
================
*/
function wearNeeds( c: HeadlessClient, item: InventoryItem ): string[] {
	const f = item.tooltip?.fields as Record<string, number | undefined> | undefined;
	if ( !f ) return [];
	const p = c.gameplay?.progression;
	const needs: string[] = [];
	for ( let i = 1; i <= 4; i++ ) {
		const type = f[`reqLevelType${i}`] ?? 0, required = f[`requiredLevel${i === 1 ? "" : i}`] ?? 0;
		if ( !type || !required ) continue;
		if ( type === 1 ) {
			if ( p?.level !== undefined && p.level < required ) needs.push( `level ${required} (now ${p.level})` );
		} else if ( type > 10 ) {
			// A mastery the character never trained does not count (native rule).
			const have = p?.masteries.find( m => m.id === type )?.level;
			if ( have !== undefined && have < required ) {
				needs.push( `${masteryName( type )} mastery ${required} (now ${have})` );
			}
		}
	}
	const str = p?.stats?.strength, int = p?.stats?.intellect;
	if ( str !== undefined && (f.reqStr ?? 0) > str ) needs.push( `${f.reqStr} STR (now ${str})` );
	if ( int !== undefined && (f.reqInt ?? 0) > int ) needs.push( `${f.reqInt} INT (now ${int})` );
	return needs;
}

function lastRefusal( c: HeadlessClient, before: number ): string {
	const notices = c.gameplay?.notices ?? [];
	const fresh = notices.slice( before ).map( n => {
		const r = n as unknown as Record<string, unknown>;
		const key = typeof r.key === "string" ? r.key : "";
		return (typeof r.text === "string" && r.text) || (key && (text( key ) ?? key)) || "";
	} ).filter( Boolean );
	return fresh.at( -1 ) ?? (c.gameplay?.error ? String( c.gameplay.error ) : "");
}

/*
================
moveAndWait

One inventory move, then wait for the server's answer: the pending flag
clears and the item has left its slot, or a refusal arrives.
================
*/
async function moveAndWait( c: HeadlessClient, source: number, destination?: number ): Promise<string | undefined> {
	const g = c.gameplay;
	if ( !g ) return "The inventory is not known yet.";
	if ( g.inventoryPending ) return "Another item move is still pending; try again in a moment.";
	const command = destination !== undefined ?
		{ kind: "inventory-move" as const, source, destination, quantity: 0, activation: true } :
		itemActivation( source, g.inventory ?? [], g.inventorySlotCount, g.inventoryPending );
	if ( !command || command.kind !== "inventory-move" ) {
		return source < BAG_FIRST_SLOT ? "No free bag slot to take it off into." : "That item is not equipment.";
	}
	const before = g.inventory?.find( i => i.slot === source );
	const notices = g.notices?.length ?? 0;
	const errorBefore = g.error;
	c.command( command );
	await c.sleepUntil( () => {
		const now = c.gameplay;
		if ( !now || now.inventoryPending ) return false;
		const there = now.inventory?.find( i => i.slot === source );
		return there?.refObjId !== before?.refObjId || (now.notices?.length ?? 0) > notices ||
			now.error !== errorBefore;
	}, MOVE_WAIT_MS );
	const after = c.gameplay?.inventory?.find( i => i.slot === command.destination );
	if ( after?.refObjId === before?.refObjId ) return undefined;
	return lastRefusal( c, notices ) || "The game did not move the item.";
}

function buildStyle( build: SavedBuild | undefined ): StatStyleLike {
	return build?.stats ?? "str";
}

/*
================
gearGuide
================
*/
export function gearGuide( c: HeadlessClient, build: SavedBuild | undefined ): string {
	const g = c.gameplay;
	if ( !g?.inventory ) return "The inventory is not known yet.";
	const style = buildStyle( build );
	const worn = g.inventory.filter( i => i.slot < BAG_FIRST_SLOT );
	const lines = [ `Worn (${style.toUpperCase()} build${build ? ` ${build.key}` : ", no build saved"}):` ];
	for ( const item of [ ...worn ].sort( ( a, b ) => a.slot - b.slot ) ) {
		const score = gearScore( item, style );
		lines.push(
			`  ${SOCKET_NAMES[item.slot] ?? item.slot}: ${itemLabel( item )}${
				score !== undefined ? ` [${score.toFixed( 1 )}]` : ""
			}${item.durability !== undefined && item.durability <= 6 ? " (needs repair)" : ""}`
		);
	}
	const empty = [ 0, 1, 2, 3, 4, 5, 6 ].filter( s => !worn.some( i => i.slot === s ) );
	if ( empty.length ) lines.push( `  empty: ${empty.map( s => SOCKET_NAMES[s] ).join( ", " )}` );
	const kinds = build ? BUILD_WEAPONS[build.key] : undefined;
	const wearable = canWear( c );
	const bag = g.inventory.filter( i => i.slot >= BAG_FIRST_SLOT );
	const fromBag = findUpgrades( worn, bag, style, wearable, kinds );
	lines.push( fromBag.length ? "Better items in the bag (wear them):" : "Nothing in the bag beats what is worn." );
	for ( const u of fromBag ) {
		lines.push(
			`  ${SOCKET_NAMES[u.socket]}: ${itemLabel( u.item )} [${u.score.toFixed( 1 )}] over ${
				u.worn ? `${itemLabel( u.worn )} [${(u.wornScore ?? 0).toFixed( 1 )}]` : "nothing"
			} -> sro_equip slot=${u.item.slot}${u.socket === 12 ? " to=12" : ""}`
		);
	}
	const shop = g.shop;
	if ( shop?.offers?.length ) {
		const goods = shop.offers.flatMap( o => (o.items ?? []).slice( 0, 1 ).map( item => ({ o, item }) ) );
		const upgrades = findUpgrades( worn, goods.map( x => x.item ), style, wearable, kinds );
		const gold = Number( g.progression?.gold ?? 0 );
		lines.push(
			upgrades.length ?
				`In the open shop (${shop.name ?? "shop"}), better than worn:` :
				"The open shop sells nothing better that you can wear."
		);
		for ( const u of upgrades ) {
			const offer = goods.find( x => x.item === u.item )!.o;
			const price = Number( offer.price );
			lines.push(
				`  ${SOCKET_NAMES[u.socket]}: ${itemLabel( u.item )} [${u.score.toFixed( 1 )}] for ${offer.price} gold${
					price > gold ? " (not enough gold)" : ""
				} -> sro_shop_buy tab=${offer.tab} slot=${offer.slot}, then sro_equip`
			);
		}
	} else {
		lines.push(
			"Open a shop to compare its goods: sro_shop_open at the Blacksmith (weapons, shields) or the Protector Trader (armour); the accessory seller for jewellery."
		);
	}
	return lines.join( "\n" );
}

export function registerGearTools( ctx: Ctx ) {
	const { server } = ctx;

	server.registerTool(
		"sro_equip",
		{
			title: "Wear or take off",
			description:
				"Wear an item from the bag (by slot or part of its name) the way a double-click does, or take a worn item off (action=remove with the socket slot 0-12 or a name). The game refuses items your level, mastery, gender, race or armour class does not allow; the reason comes back. sro_guide topic=gear says what is worth wearing.",
			inputSchema: {
				action: z.enum( [ "wear", "remove" ] ).default( "wear" ),
				slot: z.number().int().min( 0 ).max( 200 ).optional(),
				name: z.string().max( 60 ).optional(),
				to: z.number().int().min( 0 ).max( 12 ).optional().describe( "wear: a socket (12 = second ring)" )
			}
		},
		guard( async ( a: { action: "wear" | "remove"; slot?: number; name?: string; to?: number; } ) => {
			const { c } = requireWorld( ctx );
			const inventory = c.gameplay?.inventory ?? [];
			const pool = inventory.filter( i =>
				a.action === "wear" ? i.slot >= BAG_FIRST_SLOT : i.slot < BAG_FIRST_SLOT
			);
			const item = a.slot !== undefined ?
				pool.find( i => i.slot === a.slot ) :
				a.name ?
				pool.find( i => itemSearch( i.codename ).includes( a.name!.toLowerCase() ) ) :
				undefined;
			if ( !item ) {
				return fail(
					`No ${a.action === "wear" ? "bag" : "worn"} item matches ${a.slot ?? a.name ?? "(nothing given)"}.`
				);
			}
			if ( a.action === "wear" && equipmentSocket( item.typeFlags ) === null ) {
				return fail( `${itemLabel( item )} is not equipment (use sro_use_item).` );
			}
			const refused = await moveAndWait( c, item.slot, a.action === "wear" ? a.to : undefined );
			if ( refused ) {
				const needs = a.action === "wear" ? wearNeeds( c, item ) : [];
				return fail(
					`${itemLabel( item )}: ${refused}${needs.length ? `. Needs ${needs.join( ", " )}.` : ""}`
				);
			}
			return ok( a.action === "wear" ? `Wearing ${itemLabel( item )}.` : `Took off ${itemLabel( item )}.` );
		} )
	);
}
