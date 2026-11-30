/*
===========================================================================

runtime-status.ts - the status lines for ammunition and premium

Part of the runtime (runtime.ts), split by responsibility: each function
runs with the Runtime as its this, and the class binds it by name.

===========================================================================
*/
import { equippedWeaponKind } from "@/engine/foundation/gameplay/press-admission";
import { BAG_FIRST_SLOT } from "./actions";
import { codenameForRef, nameForCodename } from "./names";
import type { Runtime } from "./runtime";
import { AMMO_SLOT, AMMUNITION } from "./runtime-shared";

// The package installs ITEM_PRE_GOLTAM_4W (its param: UIU1:ITEM_PRE_GOLTAM_4W).
const PREMIUM_TICKET = /(GOLD_TIME|GOLDTIME|GOLTAM|SILVER_TIME|PREMIUM|^ITEM_PRE_)/;

/*
================
ammoStatus

The status line for a shooting weapon: what is loaded and what the
bag holds (arrows, or a mall quiver). Undefined for other weapons.
================
*/
export function ammoStatus( this: Runtime ): string | undefined {
	const inventory = this.client.gameplay?.inventory ?? [];
	const ammo = AMMUNITION[equippedWeaponKind( inventory )];
	if ( !ammo ) return undefined;
	const loaded = inventory.find( i => i.slot === AMMO_SLOT && ammo.codename.test( i.codename ?? "" ) );
	const spare = inventory.filter( i => i.slot >= BAG_FIRST_SLOT && ammo.codename.test( i.codename ?? "" ) );
	const inBag = spare.reduce( ( sum, i ) => sum + i.quantity, 0 );
	return `Ammunition: ${loaded?.quantity ?? 0} ${ammo.item}s loaded${
		loaded ? ` (${nameForCodename( loaded.codename )})` : ""
	}, ${inBag} in the bag${
		Date.now() < this.mallRefusedUntil ? "" : "; in the field a quiver comes from the Item Mall"
	}`;
}

/*
================
premiumStatus

The premium ticket running on the board and its time left, or none.
================
*/
export function premiumStatus( this: Runtime ): string {
	const c = this.client, rows = c.gameplay?.paramJobs ?? [];
	const ticket = rows.find( r => PREMIUM_TICKET.test( codenameForRef( r.itemRefObjId ) ?? "" ) );
	if ( !ticket ) return "Premium: none";
	const left = Math.max( 0, ticket.remainingSec - Math.max( 0, (c.simTimeMs - ticket.receivedAtMs) / 1000 ) );
	const name = ticket.reference.name || nameForCodename( codenameForRef( ticket.itemRefObjId ) );
	const days = Math.floor( left / 86400 ),
		hours = Math.floor( (left % 86400) / 3600 ),
		minutes = Math.floor( (left % 3600) / 60 );
	return `Premium: ${name}, ${days ? `${days} d ` : ""}${hours}:${String( minutes ).padStart( 2, "0" )} left`;
}
