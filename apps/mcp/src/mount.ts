/*
===========================================================================

mount.ts - a riding mount for long walks

The owner's rule (2026-11-27): ride on walks over RIDE_MIN_WALK units and
get off to fight. On this server a riding summon is mounted the moment it
comes out and is gone with its dismount (cosride.go, costerminate.go), so
every ride spends one summon item; the Item Mall's Pegasus costs 1 silk
and 50 stack in one slot. A rider cannot attack or cast (coscommand.go:
"Riders dismount to fight"), and a monster's hit on a rider lands on the
mount. A summon is refused in a fight.

===========================================================================
*/
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { BAG_FIRST_SLOT } from "./actions";
import type { HeadlessClient } from "./client";
import { buyMallItem } from "./mall";
import { nameForRef } from "./names";

// A walk shorter than this is walked (owner, 2026-11-27).
export const RIDE_MIN_WALK = 400;
// The server refuses a mount for 20 s after the last hit given or taken
// (Inventory rejected: 120): asked again on the way after this long.
export const RIDE_AGAIN_MS = 21000;
// Ridden walks were off from 2026-11-30: a Pegasus seemed to stop answering
// clicks. It had answered each one; the pose the AI read stood still until
// the server's next position (client.ts followServerWalks, measured live
// 2026-12-03: 200 units in 34 s, then in 16 s). SRO_MCP_RIDE=0 turns it off.
export const RIDING = process.env.SRO_MCP_RIDE !== "0";
// Riding summons, the mall's first: one summon a ride.
const RIDE_ITEM = /^ITEM_(?:EVENT_)?COS_C_/;
const MALL_RIDES = [ "ITEM_COS_C_PEGASUS_SCROLL" ] as const;
const MALL_BATCH = 50;
const MOUNT_WAIT_MS = 5000;
const DISMOUNT_WAIT_MS = 3000;
// A dismount asked again after this long without one.
const DISMOUNT_AGAIN_MS = 2000;

const dismountAsked = new WeakMap<HeadlessClient, number>();

/*
================
mountOf

The gid of the mount the character sits on, or 0 on foot.
================
*/
export function mountOf( c: HeadlessClient ): number {
	// Test clients may stand in without an entity table.
	return c.localEntity?.()?.mountedOn ?? 0;
}

/*
================
rideItem

A riding summon in the bag the character's level allows.
================
*/
export function rideItem( c: HeadlessClient ): InventoryItem | undefined {
	const level = c.gameplay?.progression?.level ?? 0;
	return (c.gameplay?.inventory ?? []).find( i =>
		i.slot >= BAG_FIRST_SLOT && RIDE_ITEM.test( i.codename ?? "" ) &&
		(i.tooltip?.fields?.requiredLevel ?? 0) <= level
	);
}

/*
================
rideText

What the character rides, for the status.
================
*/
export function rideText( c: HeadlessClient ): string | undefined {
	const gid = mountOf( c );
	if ( !gid ) return undefined;
	const mount = c.entities.get( gid );
	return `Riding ${mount ? nameForRef( mount.refObjId, mount.name ) : "a mount"}`;
}

/*
================
ride

Mount for a walk of walk units: with a summon from the bag, or one bought
from the Item Mall (buy). The reason when the walk goes on foot, or
undefined when the character rides.
================
*/
export async function ride( c: HeadlessClient, walk: number, buy: boolean ): Promise<string | undefined> {
	if ( mountOf( c ) ) return undefined;
	if ( walk < RIDE_MIN_WALK ) return "short walk";
	let item = rideItem( c );
	if ( !item && buy ) {
		try {
			c.note( "task", `Riding: ${await buyMallItem( c, MALL_RIDES, MALL_BATCH )}` );
		} catch ( error ) {
			return `no mount bought (${error instanceof Error ? error.message : String( error )})`;
		}
		await c.sleepUntil( () => !!rideItem( c ), MOUNT_WAIT_MS );
		item = rideItem( c );
	}
	if ( !item ) return "no mount in the bag";
	const asked = c.lastEventSeq();
	c.command( { kind: "item-use", slot: item.slot } );
	const refused = () => c.eventsSince( asked ).some( e => e.kind === "refused" );
	await c.sleepUntil( () => !!mountOf( c ) || refused(), MOUNT_WAIT_MS );
	if ( !mountOf( c ) ) return "the mount did not come (a fight less than 20 s ago?)";
	c.note( "task", `${rideText( c )} for a walk of ${Math.round( walk )} units` );
	return undefined;
}

/*
================
dismount

Off the mount once it stands (the server refuses a step down from a running
one); it leaves with the dismount. True when on foot.
================
*/
export async function dismount( c: HeadlessClient ): Promise<boolean> {
	const gid = mountOf( c );
	if ( !gid ) return true;
	await c.sleepUntil( () => !c.gameplay?.moving, DISMOUNT_WAIT_MS );
	c.command( { kind: "cos-ride", gid, mounted: false } );
	dismountAsked.set( c, Date.now() );
	return await c.sleepUntil( () => !mountOf( c ), DISMOUNT_WAIT_MS );
}

/*
================
dismountSoon

From a tick: ask to get off once the mount stands, not more than once every
DISMOUNT_AGAIN_MS. True while the character still rides.
================
*/
export function dismountSoon( c: HeadlessClient ): boolean {
	const gid = mountOf( c );
	if ( !gid ) return false;
	if ( c.gameplay?.moving ) return true;
	if ( Date.now() - (dismountAsked.get( c ) ?? 0) >= DISMOUNT_AGAIN_MS ) {
		dismountAsked.set( c, Date.now() );
		c.command( { kind: "cos-ride", gid, mounted: false } );
	}
	return true;
}
