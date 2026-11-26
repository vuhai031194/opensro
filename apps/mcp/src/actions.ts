/*
===========================================================================

actions.ts - errands an AI player runs: NPCs, shops, repairs, supplies

Each errand is a short sequence of the same commands a player's clicks
send, waiting on the game's own answers between steps. The MCP tools call
them one by one; the runtime chains them when a playbook rule sends the
character to town to restock. Every function throws an Error whose
message the model can read.

===========================================================================
*/
import type { HeadlessClient, TrackedEntity } from "./client";
import { distance, toWorld, type WorldPoint } from "./geo";
import { type NavQuery, walkTo } from "./nav";
import { codenameForRef, itemSearch, nameForCodename, nameForRef, places, searchKey, text } from "./names";

// The selected NPC's service bits (the targeting answer's capabilities).
const NPC_SERVICES: readonly [number, string][] = [
	[ 0x801, "shop" ],
	[ 0x2, "talk" ],
	[ 0x8, "repair" ],
	[ 0x40, "menu" ],
	[ 0x200, "withdraw" ],
	[ 0x4000, "guild storage" ]
];
const SERVICE_REPAIR = 0x8;
const NPC_REACH = 3;
const APPROACH_MS = 45000;
// Bag slots start after the 13 equipment slots.
export const BAG_FIRST_SLOT = 13;
// A shop sale line carries at most this many (and each offer its own limit).
const MAX_BUY_PER_LINE = 50;
const REPAIR_ALL_SLOTS = 2;
const SHOP_GOODS_MS = 4000;

const HP_POTION = /(_HP_(S)?POTION|_ALL_(S)?POTION|_ALL_HERB|HP_RECOVER)/;
const MP_POTION = /(_MP_(S)?POTION|_ALL_(S)?POTION|_ALL_HERB|MP_RECOVER)/;
// Item queries by kind rather than by name: the cheapest potion of that
// kind the open shop sells. Names and codenames differ between game
// versions (on the VSRO base the Herbalist's first herb is the all-round
// ITEM_ETC_ALL_POTION_01), the kind does not.
export const POTION_KINDS: Readonly<Record<string, RegExp>> = { "hp-potion": HP_POTION, "mp-potion": MP_POTION };

export function services( bits: number ): string[] {
	return NPC_SERVICES.filter( ( [bit] ) => (bits & bit) !== 0 ).map( ( [, name] ) => name );
}

// ============================================================================
// supplies

/*
================
potionSlot

The first bag slot holding a recovery item for kind.
================
*/
export function potionSlot( c: HeadlessClient, kind: "hp" | "mp" ): number | undefined {
	const pattern = kind === "hp" ? HP_POTION : MP_POTION;
	return (c.gameplay?.inventory ?? []).find( item =>
		item.slot >= BAG_FIRST_SLOT && !!item.codename && pattern.test( item.codename ) && item.quantity > 0
	)?.slot;
}

/*
================
potionCount
================
*/
export function potionCount( c: HeadlessClient, kind: "hp" | "mp" ): number {
	const pattern = kind === "hp" ? HP_POTION : MP_POTION;
	return (c.gameplay?.inventory ?? [])
		.filter( item => item.slot >= BAG_FIRST_SLOT && !!item.codename && pattern.test( item.codename ) )
		.reduce( ( sum, item ) => sum + item.quantity, 0 );
}

/*
================
freeBagSlots
================
*/
export function freeBagSlots( c: HeadlessClient ): number | undefined {
	const size = c.gameplay?.inventorySlotCount;
	if ( !size ) return undefined;
	const used = (c.gameplay?.inventory ?? []).filter( item => item.slot >= BAG_FIRST_SLOT ).length;
	return Math.max( 0, size - BAG_FIRST_SLOT - used );
}

/*
================
itemCount

How many of an item whose display name or codename contains name.
================
*/
export function itemCount( c: HeadlessClient, name: string ): number {
	const wanted = name.toLowerCase();
	return (c.gameplay?.inventory ?? [])
		.filter( item =>
			item.slot >= BAG_FIRST_SLOT &&
			itemSearch( item.codename ).includes( wanted )
		)
		.reduce( ( sum, item ) => sum + item.quantity, 0 );
}

// ============================================================================
// NPCs

/*
================
findNpc

An NPC in view by gid, or the nearest whose name contains name.
================
*/
export function findNpc( c: HeadlessClient, gid?: number, name?: string ): TrackedEntity | undefined {
	const npcs = c.tracked().filter( e => e.kind === "npc" );
	if ( gid !== undefined ) return npcs.find( e => e.gid === gid );
	const wanted = (name ?? "").toLowerCase();
	const here = c.localPosition()?.point;
	return npcs
		.filter( e => e.search.includes( wanted ) )
		.sort( ( a, b ) => (here ? distance( here, a.pos ) - distance( here, b.pos ) : 0) )[0];
}

/*
================
nearestPlace

The nearest NPC of the world directory whose name contains name.
================
*/
export function nearestPlace( c: HeadlessClient, name: string ): { name: string; at: WorldPoint; } | undefined {
	const here = c.localPosition()?.point;
	if ( !here ) return undefined;
	const wanted = name.toLowerCase();
	let best: { name: string; at: WorldPoint; } | undefined, bestDistance = Infinity;
	for ( const p of places ) {
		if ( !p.search.includes( wanted ) ) continue;
		const at = toWorld( p.regionId, p.x, p.z );
		if ( at.dungeon ) continue;
		const d = distance( here, at );
		if ( d < bestDistance ) {
			best = { name: p.name, at };
			bestDistance = d;
		}
	}
	return best;
}

/*
================
goToNpc

Walk next to an NPC (in view, or found in the world directory and walked
toward until it comes into view) and select it. Returns the NPC and the
services it offers.
================
*/
export async function goToNpc(
	c: HeadlessClient,
	nav: NavQuery | null,
	query: { gid?: number; name?: string; },
	timeoutMs = APPROACH_MS
): Promise<{ npc: TrackedEntity; services: string[]; }> {
	let npc = findNpc( c, query.gid, query.name );
	if ( !npc && query.name ) {
		const place = nearestPlace( c, query.name );
		if ( !place ) throw new Error( `No NPC named "${query.name}" is known.` );
		const r = await walkTo( c, nav, place.at, timeoutMs );
		npc = findNpc( c, undefined, query.name );
		if ( !npc ) {
			throw new Error(
				`Walking to ${place.name} stopped at (${r.at.x.toFixed( 0 )}, ${r.at.y.toFixed( 0 )})${
					r.note ? ` (${r.note})` : ""
				}; call again to continue.`
			);
		}
	}
	if ( !npc ) throw new Error( `No NPC ${query.gid ?? query.name ?? ""} in view.` );
	const here = c.localPosition();
	if ( !here ) throw new Error( "Own position is not known yet." );
	const away = distance( here.point, npc.pos );
	if ( away > NPC_REACH ) {
		// Stop just short of the NPC: a click on the NPC itself is no walk.
		const k = (away - NPC_REACH + 0.5) / away;
		const stand = {
			x: here.point.x + (npc.pos.x - here.point.x) * k,
			y: here.point.y + (npc.pos.y - here.point.y) * k
		};
		const r = await walkTo( c, nav, stand, timeoutMs );
		if ( !r.arrived && distance( r.at, npc.pos ) > NPC_REACH * 2 ) {
			throw new Error(
				`Could not reach ${npc.name}: stopped at (${r.at.x.toFixed( 0 )}, ${r.at.y.toFixed( 0 )})${
					r.note ? ` (${r.note})` : ""
				}.`
			);
		}
	}
	const gid = npc.gid;
	c.command( { kind: "select", gid } );
	const selected = await c.sleepUntil(
		() => c.gameplay?.target === gid && !c.gameplay?.targetPending && c.gameplay?.targetCapabilities !== undefined,
		5000
	);
	if ( !selected ) throw new Error( `Selecting ${npc.name} got no answer.` );
	return { npc, services: services( c.gameplay?.targetCapabilities ?? 0 ) };
}

// ============================================================================
// shops

/*
================
openShop
================
*/
export async function openShop( c: HeadlessClient ): Promise<void> {
	const gid = c.gameplay?.target ?? 0;
	if ( !gid ) throw new Error( "Select a merchant first." );
	if ( c.gameplay?.shop?.npc === gid ) return;
	c.command( { kind: "shop-open", gid } );
	const opened = await c.sleepUntil(
		() => c.gameplay?.shop?.npc === gid && (c.gameplay.shop.offers.length > 0 || !!c.gameplay.shop.error),
		SHOP_GOODS_MS
	);
	// Some shops open with nothing for sale on this server's data: still open.
	if ( !opened && c.gameplay?.shop?.npc !== gid ) {
		throw new Error( "The shop did not open (is the selected NPC a merchant?)." );
	}
}

export function shopText( c: HeadlessClient ): string {
	const shop = c.gameplay?.shop;
	if ( !shop ) return "No shop open.";
	const lines = shop.offers.map( o =>
		`  tab ${o.tab} slot ${o.slot}: ${offerName( o )} — ${o.price} gold${
			o.purchaseLimit ? ` (limit ${o.purchaseLimit})` : ""
		}`
	);
	const shopName = shop.name?.startsWith( "NPC_" ) ? nameForCodename( shop.name ) : text( shop.name ) ?? shop.name;
	if ( !shop.offers.length ) return `${shopName ? `${shopName}: ` : ""}the shop is open but lists no goods.`;
	return `${shopName ? `${shopName}: ` : ""}${shop.offers.length} goods${
		shop.error ? ` (error: ${shop.error})` : ""
	}\n${lines.join( "\n" )}`;
}

function offerName( o: { name: string; refObjId: number; } ): string {
	return o.name || nameForRef( o.refObjId );
}

/*
================
buy

Buy quantity of the open shop's goods matching name (or tab/slot), split
into lines the shop accepts. Returns the count bought and the gold spent.
================
*/
export async function buy(
	c: HeadlessClient,
	query: { name?: string; tab?: number; slot?: number; },
	quantity: number
): Promise<{ bought: number; spent: number; name: string; }> {
	const shop = c.gameplay?.shop;
	if ( !shop ) throw new Error( "No shop open." );
	const wanted = (query.name ?? "").toLowerCase();
	const kind = POTION_KINDS[wanted];
	const offer = query.tab !== undefined && query.slot !== undefined ?
		shop.offers.find( o => o.tab === query.tab && o.slot === query.slot ) :
		kind ?
		shop.offers.filter( o => kind.test( codenameForRef( o.refObjId ) ?? "" ) ).sort( ( a, b ) =>
			Number( a.price ) - Number( b.price )
		)[0] :
		shop.offers.find( o => searchKey( offerName( o ), codenameForRef( o.refObjId ) ).includes( wanted ) );
	if ( !offer ) throw new Error( `This shop does not sell "${query.name ?? `${query.tab}:${query.slot}`}".` );
	const goldStart = Number( c.gameplay?.progression?.gold ?? 0 );
	const perLine = Math.max( 1, Math.min( offer.purchaseLimit ?? MAX_BUY_PER_LINE, MAX_BUY_PER_LINE ) );
	let bought = 0;
	while ( bought < quantity ) {
		const n = Math.min( perLine, quantity - bought );
		const gold = c.gameplay?.progression?.gold;
		c.command( { kind: "shop-buy", tab: offer.tab, slot: offer.slot, quantity: n } );
		const answered = await c.sleepUntil(
			() => c.gameplay?.progression?.gold !== gold || !!c.gameplay?.shop?.error,
			5000
		);
		if ( !answered || c.gameplay?.shop?.error ) {
			if ( bought === 0 ) {
				throw new Error(
					`Purchase refused${
						c.gameplay?.shop?.error ? `: ${c.gameplay.shop.error}` : " (not enough gold or bag space?)"
					}.`
				);
			}
			break;
		}
		bought += n;
	}
	return { bought, spent: goldStart - Number( c.gameplay?.progression?.gold ?? 0 ), name: offerName( offer ) };
}

/*
================
sell
================
*/
export async function sell(
	c: HeadlessClient,
	slot: number,
	quantity: number
): Promise<{ name: string; earned: number; }> {
	if ( !c.gameplay?.shop ) throw new Error( "No shop open." );
	const item = (c.gameplay.inventory ?? []).find( i => i.slot === slot );
	if ( !item || item.slot < BAG_FIRST_SLOT ) throw new Error( "No such bag item (equipped items cannot be sold)." );
	const gold = Number( c.gameplay.progression?.gold ?? 0 );
	c.command( { kind: "shop-sell", slot, quantity: Math.min( quantity, item.quantity ) } );
	await c.sleepUntil(
		() => Number( c.gameplay?.progression?.gold ?? 0 ) !== gold || !!c.gameplay?.shop?.error,
		5000
	);
	if ( c.gameplay?.shop?.error ) throw new Error( `Sale refused: ${c.gameplay.shop.error}` );
	return { name: nameForCodename( item.codename ), earned: Number( c.gameplay?.progression?.gold ?? 0 ) - gold };
}

/*
================
repairAll

Repair every worn and carried item at the selected smith or armourer
(their shop must be open: the server prices against it).
================
*/
export async function repairAll( c: HeadlessClient ): Promise<number> {
	if ( !((c.gameplay?.targetCapabilities ?? 0) & SERVICE_REPAIR) ) {
		throw new Error( "The selected NPC does not repair (try a Blacksmith or Protector Trader)." );
	}
	await openShop( c );
	const gold = Number( c.gameplay?.progression?.gold ?? 0 );
	c.command( { kind: "shop-repair", mode: REPAIR_ALL_SLOTS, slot: 0 } );
	await c.sleepUntil( () => Number( c.gameplay?.progression?.gold ?? 0 ) !== gold, 5000 );
	return gold - Number( c.gameplay?.progression?.gold ?? 0 );
}

/*
================
closeNpc
================
*/
export function closeNpc( c: HeadlessClient ) {
	if ( c.gameplay?.shop || (c.gameplay?.npcConversation as { phase?: string; } | undefined)?.phase !== "closed" ) {
		c.command( { kind: "npc-close" } );
	}
}

/*
================
restock

The whole trip: to the nearest NPC called npc, buy quantity of item, close.
================
*/
export async function restock(
	c: HeadlessClient,
	nav: NavQuery | null,
	npc: string,
	item: string,
	quantity: number,
	timeoutMs = APPROACH_MS
): Promise<string> {
	const { npc: who } = await goToNpc( c, nav, { name: npc }, timeoutMs );
	await openShop( c );
	const result = await buy( c, { name: item }, quantity );
	closeNpc( c );
	return `Bought ${result.bought} x ${result.name} from ${who.name} for ${result.spent} gold.`;
}
