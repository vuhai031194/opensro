/*
===========================================================================

mall.ts - the Item Mall's state, opening and purchases

The one place that opens the mall and buys from it: the sro_mall tool
(tools-mall.ts) and the runtime's supplies (potion bags, quivers) both
go through it. The mall opens anywhere; one request at a time.

===========================================================================
*/
import type { MallOffer, MallState } from "@/engine/contracts/item-mall";
import { freeBagSlots } from "./actions";
import type { HeadlessClient } from "./client";
import { codenameForRef, nameForRef, text } from "./names";
import { cooperating, cooperatorText } from "./shop-gate";
import { tally } from "./tally";

const OPEN_WAIT_MS = 8000;
const BUY_WAIT_MS = 12000;

export function mall( c: HeadlessClient ): MallState | undefined {
	return c.gameplay?.itemMall as MallState | undefined;
}

/*
================
openMall

The catalogue, as held when it is, else asked for. A co-operator's open
is answered to the window it follows, never here (shop-gate.ts): it says
so instead.
================
*/
export async function openMall( c: HeadlessClient ): Promise<MallState> {
	if ( cooperating( c ) ) throw new Error( cooperatorText( c ) );
	const now = mall( c );
	if ( now && !now.pending && now.offers.length ) return now;
	c.command( { kind: "mall-open" } );
	const loaded = await c.sleepUntil( () => {
		const m = mall( c );
		return !!m && !m.pending && m.offers.length > 0;
	}, OPEN_WAIT_MS );
	const m = mall( c );
	if ( !loaded || !m ) throw new Error( `The Item Mall did not open${m?.error ? `: ${m.error}` : ""}.` );
	return m;
}

export function offerName( o: MallOffer ): string {
	const shown = text( o.name );
	if ( shown ) return shown;
	return o.itemIds.length ? nameForRef( o.itemIds[0], o.name ) : o.name;
}

export function price( o: MallOffer ): string {
	return o.silk ? `${o.silk} silk` : o.giftSilk ? `${o.giftSilk} gift silk` : "free";
}

export function balanceText( m: MallState ): string {
	return `Silk ${m.silk + m.earnedSilk}${m.earnedSilk ? ` (${m.earnedSilk} earned)` : ""}, gift silk ${m.giftSilk}`;
}

/*
================
purchase

Buy quantity of one mall offer (up to its purchase limit), checking silk
and a free bag slot first. Throws with the reason when it cannot.
================
*/
export async function purchase( c: HeadlessClient, m: MallState, o: MallOffer, wanted: number ): Promise<string> {
	const quantity = Math.min( wanted, o.purchaseLimit || 1 );
	const silkNeeded = o.silk * quantity, giftNeeded = o.giftSilk * quantity;
	if ( silkNeeded > m.silk + m.earnedSilk || giftNeeded > m.giftSilk ) {
		throw new Error(
			`Not enough silk: ${offerName( o )} x${quantity} costs ${price( o )} each. ${balanceText( m )}.`
		);
	}
	const free = freeBagSlots( c );
	if ( free !== undefined && free < 1 ) throw new Error( "The bag is full: sell or store something first." );
	const revision = m.revision;
	c.command( {
		kind: "mall-buy",
		request: {
			group: o.group,
			shop: o.shop,
			tab: o.tab,
			slot: o.slot,
			quantity,
			points: 0,
			packageId: o.packageId
		}
	} );
	const answered = await c.sleepUntil( () => {
		const now = mall( c );
		return !!now && !now.pending && (now.revision !== revision || !!now.error);
	}, BUY_WAIT_MS );
	const after = mall( c );
	if ( !answered || !after || after.error ) {
		throw new Error(
			`The purchase was not completed${
				after?.error ? `: ${after.error}` : c.session?.error ? `: ${c.session.error}` : ""
			}.`
		);
	}
	tally( c, "mallBuys" );
	tally( c, "mallSilk", silkNeeded + giftNeeded );
	return `Bought ${offerName( o )} x${quantity}. ${balanceText( after )}.`;
}

/*
================
buyMallItem

For the runtime's supplies: buy quantity packages (one by default) of the
first codename, in the order given, that some mall offer holds.
Throws when the mall sells none of them or the purchase fails.
================
*/
export async function buyMallItem( c: HeadlessClient, codenames: readonly string[], quantity = 1 ): Promise<string> {
	const m = await openMall( c );
	for ( const codename of codenames ) {
		const o = m.offers.find( offer => offer.itemIds.some( id => codenameForRef( id ) === codename ) );
		if ( o ) return await purchase( c, m, o, quantity );
	}
	throw new Error( `The Item Mall sells none of ${codenames.join( ", " )}.` );
}
