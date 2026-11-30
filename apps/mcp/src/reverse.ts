/*
===========================================================================

reverse.ts - back to the farm by reverse return

Owner, 2026-11-28: with silk to spare, come back from town by the Reverse
Return Scroll instead of walking. A return scroll read at the farm leaves
the character's last recall point there (the server's), so a reverse
return to "last recall" lands back on the spot. recallToTown (actions.ts)
notes where it was read; the runtime asks reverseToSpot after a town
errand. The premium package's daily uses go first, then a scroll in the
bag. The mall stocks the scroll (runtime ensureStock).

===========================================================================
*/
import { REVERSE_RETURN_LAST_RECALL } from "@/engine/foundation/gameplay/count-job";
import { BAG_FIRST_SLOT } from "./actions";
import type { HeadlessClient } from "./client";
import { distance, type WorldPoint } from "./geo";
import { codenameForRef } from "./names";

export const REVERSE_SCROLL = "ITEM_MALL_REVERSE_RETURN_SCROLL";
// A recall point this close to where the hunt goes back to is taken; a
// farther one, up to NEAR_ENOUGH, when it saves at least half the walk (a
// recall 264 away left a seven-minute walk from town, play 2026-11-29).
const NEAR_TARGET = 200;
const NEAR_ENOUGH = 600;
// A walk shorter than this is not worth a scroll.
const WORTH_FROM = 300;
const CHOICE_WAIT_MS = 3000;
const ARRIVE_WAIT_MS = 60000;

const recalls = new WeakMap<HeadlessClient, { point: WorldPoint; at: number; }>();

// A return scroll took the character from point: the server's recall point.
export function noteRecall( c: HeadlessClient, point: WorldPoint ) {
	recalls.set( c, { point, at: Date.now() } );
}

// The recall point, kept in the playbook: the server keeps it too, but a
// reconnect starts a new client that knew of none and walked eight minutes
// back to the farm (playtest, 2026-11-28).
export function lastRecall( c: HeadlessClient ): WorldPoint | undefined {
	return recalls.get( c )?.point;
}

// The point last written to the playbook.
const written = new WeakMap<HeadlessClient, WorldPoint>();

/*
================
recallMoved

Whether the recall point changed since the last time this was asked: the
playbook is written then. A point noted just before a disconnect was lost
and the next session walked back (play, 2026-11-29).
================
*/
export function recallMoved( c: HeadlessClient ): boolean {
	const point = lastRecall( c );
	if ( !point || written.get( c ) === point ) return false;
	written.set( c, point );
	return true;
}

export function restoreRecall( c: HeadlessClient, point: WorldPoint ) {
	if ( !recalls.has( c ) ) recalls.set( c, { point, at: 0 } );
}

// The premium package's reverse returns left today.
export function premiumReverses( c: HeadlessClient ): number {
	return (c.gameplay?.countJobs ?? [])
		.filter( j => (codenameForRef( j.itemRefObjId ) ?? "").includes( "REVERSE_RETURN" ) )
		.reduce( ( sum, j ) => sum + j.uses, 0 );
}

function bagScroll( c: HeadlessClient ) {
	return (c.gameplay?.inventory ?? []).find( i =>
		i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && i.codename === REVERSE_SCROLL
	);
}

/*
================
reverseToSpot

Read a reverse return to the last recall point when a return scroll read
since `since` left it near target, or much nearer than the character is, and
the walk would be long. True when the character arrived there; false leaves
the walk to the caller.
================
*/
export async function reverseToSpot(
	c: HeadlessClient,
	target: { x: number; y: number; },
	since: number
): Promise<boolean> {
	const recall = recalls.get( c ), here = c.localPosition()?.point;
	const goal = { ...target, dungeon: false };
	if ( !recall || recall.at < since || !here || c.isDead() ) return false;
	const off = distance( recall.point, goal ), walk = distance( here, goal );
	if ( walk < WORTH_FROM || off > NEAR_TARGET && (off > NEAR_ENOUGH || off > walk / 2) ) return false;
	const premium = premiumReverses( c ) > 0, scroll = bagScroll( c );
	if ( !premium && !scroll ) return false;
	const before = c.travelState().revision, seq = c.lastEventSeq();
	const refused = () => c.eventsSince( seq ).some( e => e.kind === "refused" );
	if ( premium ) {
		// The chat command asks for its point first, then takes the choice.
		c.command( { kind: "premium-command", command: "reverse-return" } );
		if ( !await c.sleepUntil( () => !!c.gameplay?.reverseReturnChoice, CHOICE_WAIT_MS ) ) return false;
		c.command( { kind: "premium-command", command: "reverse-return", choice: REVERSE_RETURN_LAST_RECALL } );
	} else {
		c.command( { kind: "item-use", slot: scroll!.slot, reverseChoice: REVERSE_RETURN_LAST_RECALL } );
	}
	c.note( "task", `Reverse return ${premium ? "(premium)" : "scroll"} back to the hunting spot` );
	await c.sleepUntil(
		() =>
			c.isDead() || refused() ||
			c.travelState().revision !== before && c.travelState().settled && !!c.localPosition(),
		ARRIVE_WAIT_MS
	);
	const at = c.localPosition()?.point;
	return !c.isDead() && !refused() && !!at && distance( at, goal ) <= Math.max( WORTH_FROM, off + NEAR_TARGET );
}
