/*
===========================================================================

shop-gear.ts - the gear a shop sells that is worth buying now

What counts as an upgrade, and wearing it, is outfit.ts's.

===========================================================================
*/
import { BAG_FIRST_SLOT, buy } from "./actions";
import type { HeadlessClient } from "./client";
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { degreeOf, findUpgrades } from "./gear";
import type { SavedBuild } from "./guide";
import { codenameForRef, levelForCodename } from "./names";
import { itemLabel, judge, moveAndWait, noteRefusal } from "./outfit";

// The order a shop's upgrades are bought in (owner, 2026-11-27): the weapon,
// then chest and legs, then the rest of the armour, the shield, jewellery.
const BUY_ORDER = [ 6, 1, 4, 0, 2, 3, 5, 7, 9, 10, 11, 12 ];
const WEAPON_SOCKET = 6;
const RING_SOCKETS: ReadonlySet<number> = new Set( [ 11, 12 ] );
// The jewellery sockets and what their shop rows are called.
const JEWELLERY: readonly (readonly [number, string])[] = [
	[ 9, "EARRING" ],
	[ 10, "NECKLACE" ],
	[ 11, "RING" ],
	[ 12, "RING" ]
];
const DEGREES = 12;
// Levels: about a quarter of an hour at this shard's EXP.
const NEXT_SOON = 4;

/*
================
waitsForNext

Whether the shop's next piece of that kind opens within NEXT_SOON levels: the
one wearable now is not bought. A character that gains a level in minutes paid
1.1 million for a degree 6 set at level 52 and wore degree 7 half an hour
later, its gold gone (owner, 2026-12-03: "level cao nhưng ko có vàng").
================
*/
export function waitsForNext(
	shelf: readonly { readonly typeFlags: number; readonly needs?: number; }[],
	typeFlags: number,
	level: number
): boolean {
	return shelf.some( x =>
		x.typeFlags === typeFlags && x.needs !== undefined && x.needs > level && x.needs <= level + NEXT_SOON
	);
}

/*
================
jewelleryDue

Whether a jewellery socket is empty or holds a lower degree than the level
wears, with no next degree opening within NEXT_SOON levels: else the shop is
not worth the walk. Both races' rows ask the same levels.
================
*/
export function jewelleryDue(
	inventory: readonly Pick<InventoryItem, "slot" | "tooltip">[],
	level: number,
	levelOf: ( codename: string ) => number | undefined = levelForCodename
): boolean {
	return JEWELLERY.some( ( [socket, part] ) => {
		const worn = inventory.find( i => i.slot === socket );
		if ( !worn ) return true;
		const opens = ( degree: number ) => levelOf( `ITEM_CH_${part}_${String( degree ).padStart( 2, "0" )}_A` );
		let best = 1;
		for ( let d = 2; d <= DEGREES && (opens( d ) ?? Infinity) <= level; d++ ) best = d;
		return best > (degreeOf( worn ) ?? best) && (opens( best + 1 ) ?? Infinity) > level + NEXT_SOON;
	} );
}

/*
================
buyUpgrades

At the open shop: buy what beats the worn gear and the character can wear
now, weapon first (BUY_ORDER), each within the gold above keepGold and none
but the weapon when the next opens soon (waitsForNext) and something is worn
there; wear it at once. Rings are worn in pairs: the same one is bought
twice. The notes, one per item bought.
================
*/
export async function buyUpgrades(
	c: HeadlessClient,
	build: SavedBuild | undefined,
	keepGold: number,
	stop: () => boolean = () => false
): Promise<string[]> {
	const notes: string[] = [];
	const tried = new Set<number>(), pairs = new Set<number>();
	for ( let round = 0; round < BUY_ORDER.length && !stop(); round++ ) {
		const shop = c.gameplay?.shop;
		if ( !shop?.offers.length ) break;
		const budget = Number( c.gameplay?.progression?.gold ?? 0 ) - keepGold;
		const goods = shop.offers
			.filter( o => !tried.has( o.refObjId ) && Number( o.price ) > 0 && Number( o.price ) <= budget )
			.flatMap( o => (o.items ?? []).slice( 0, 1 ).map( item => ({ o, item }) ) );
		const j = judge( c, build ), level = c.gameplay?.progression?.level ?? 0;
		const shelf = shop.offers.flatMap( o =>
			(o.items ?? []).slice( 0, 1 ).map( item => ({
				typeFlags: item.typeFlags,
				needs: levelForCodename( codenameForRef( o.refObjId ) ?? "" )
			}) )
		);
		const ups = findUpgrades( j.worn, goods.map( x => x.item ), j.style, j.wearable, j.kinds )
			.filter( u =>
				u.socket === WEAPON_SOCKET || !(c.gameplay?.inventory ?? []).some( i => i.slot === u.socket ) ||
				!waitsForNext( shelf, u.item.typeFlags, level )
			);
		const pick = BUY_ORDER.map( socket => ups.find( u => u.socket === socket ) ).find( u => !!u );
		if ( !pick ) break;
		const offer = goods.find( x => x.item === pick.item )!.o;
		tried.add( offer.refObjId );
		const slotsBefore = new Set( (c.gameplay?.inventory ?? []).map( i => i.slot ) );
		let spent = 0;
		try {
			const bought = await buy( c, { tab: offer.tab, slot: offer.slot }, 1, keepGold );
			if ( !bought.bought ) continue;
			spent = bought.spent;
		} catch ( error ) {
			noteRefusal( offer.refObjId, error instanceof Error ? error.message : String( error ) );
			continue;
		}
		const landed = (c.gameplay?.inventory ?? []).find( i =>
			i.slot >= BAG_FIRST_SLOT && !slotsBefore.has( i.slot ) && i.refObjId === offer.refObjId
		);
		const refused = landed ?
			await moveAndWait( c, landed.slot, pick.socket === 12 ? 12 : undefined ) :
			"not in the bag";
		if ( !refused && RING_SOCKETS.has( pick.socket ) && !pairs.has( offer.refObjId ) ) {
			pairs.add( offer.refObjId );
			tried.delete( offer.refObjId );
		}
		notes.push(
			refused ?
				`Bought ${itemLabel( pick.item )} for ${spent} gold, but could not wear it: ${refused}` :
				`Bought and equipped ${itemLabel( pick.item )} for ${spent} gold${
					pick.worn ? ` instead of ${itemLabel( pick.worn )}` : ""
				} (+${pick.gain.toFixed( 1 )} score)`
		);
	}
	return notes;
}
