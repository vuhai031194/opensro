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
import { equipmentSocket } from "@/engine/foundation/gameplay/item-activation";
import { BAG_FIRST_SLOT } from "./actions";
import type { HeadlessClient } from "./client";
import { fail, guard, ok, requireWorld, type Ctx } from "./context";
import { BUILD_WEAPONS, findUpgrades, gearScore, SOCKET_NAMES } from "./gear";
import type { SavedBuild } from "./guide";
import { itemSearch } from "./names";
import { buildStyle, itemLabel, judge, moveAndWait, wearNeeds } from "./outfit";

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
	// The runtime's rules: the client's wear rules within the worn armour class.
	const wearable = judge( c, build ).wearable;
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
