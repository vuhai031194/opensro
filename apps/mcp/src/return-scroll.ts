/*
===========================================================================

return-scroll.ts - back to town by return scroll

Which items are return scrolls, what must end before one is read (the fight, the
mount, an open shop, an item still being used), and whether the server took it.

===========================================================================
*/
import { BAG_FIRST_SLOT } from "./actions";
import type { HeadlessClient } from "./client";
import { fromWorld } from "./geo";
import { dismount } from "./mount";
import { codenameForRef, nameForCodename } from "./names";
import { closeNpc, npcOpen } from "./nav";
import { noteRecall } from "./reverse";
import { itemUseBusy } from "./shop-gate";

// The mall's Instant Return Scroll (ITEM_MALL_RETURN_SCROLL_HIGH_SPEED, 3
// silk) is a return scroll too, and the quickest: read first.
const RETURN_SCROLL = /^(ITEM_ETC_SCROLL_RETURN_(0\d|NEWBIE_\d+)|ITEM_MALL_RETURN_SCROLL_HIGH_SPEED)$/;
const INSTANT_RETURN = "ITEM_MALL_RETURN_SCROLL_HIGH_SPEED";
// The longest cast plus the travel to town; a refused scroll (a summoned
// transport, a murderer) gives up after this and walks.
const RECALL_WAIT_MS = 45000;
// The server refuses a scroll while one of the character's casts is open,
// a normal attack too (returnCastAdmission): a step ends the attack loop,
// and the swing still under way ends within this.
const RECALL_SETTLE_MS = 2000;
// The server takes the scroll from the bag as its cast begins: not gone by then,
// it was never read.
const RECALL_TAKEN_MS = 1500;
const RECALL_TRIES = 3;

// Whether the codename is a return scroll (RETURN_SCROLL).
export function isReturnScroll( codename: string | undefined ): boolean {
	return !!codename && RETURN_SCROLL.test( codename );
}

/*
================
holdsReturnScroll
================
*/
export function holdsReturnScroll( c: HeadlessClient ): boolean {
	return (c.gameplay?.inventory ?? []).some( i =>
		i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && !!i.codename && RETURN_SCROLL.test( i.codename )
	);
}

// The instant return in the bag or left of the premium package's: read in one
// second (itemdata Param1), and no blow stops it, only death (server returnscroll.go).
export function holdsInstantReturn( c: HeadlessClient ): boolean {
	const g = c.gameplay;
	return (g?.inventory ?? []).some( i =>
		i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && i.codename === INSTANT_RETURN
	) ||
		(g?.countJobs ?? []).some( j => j.uses > 0 && codenameForRef( j.itemRefObjId ) === INSTANT_RETURN );
}

// The return scrolls left, the premium package's instant ones too.
function returnsLeft( c: HeadlessClient ): number {
	const g = c.gameplay;
	return (g?.inventory ?? []).filter( i => i.slot >= BAG_FIRST_SLOT && isReturnScroll( i.codename ) )
		.reduce( ( sum, i ) => sum + i.quantity, 0 ) +
		(g?.countJobs ?? []).filter( j => codenameForRef( j.itemRefObjId ) === INSTANT_RETURN )
			.reduce( ( sum, j ) => sum + j.uses, 0 );
}

/*
================
recallToTown

Read a return scroll from the bag (the one in slot first) and wait until the character has
arrived in town (the travel it starts has settled). False when the bag
holds none, the character died, or the server refused the scroll: the
caller walks then. A refusal used to hold the walk for the whole wait
while a monster went on hitting the character, which died there
(playtest, 2026-11-27).

The client drops an item use while another one is unanswered, and says nothing:
at half its HP, a potion just drunk, an archer waited 45 s among three monsters
for a scroll still in its bag (play, 2026-12-04). So the potion is waited for, and
a scroll that is not taken is read again.
================
*/
export async function recallToTown( c: HeadlessClient, slot?: number ): Promise<boolean> {
	const had = returnsLeft( c );
	const taken = () => returnsLeft( c ) < had;
	for ( let attempt = 0; attempt < RECALL_TRIES; attempt++ ) {
		if ( c.isDead() ) return false;
		const scrolls = (c.gameplay?.inventory ?? []).filter( i =>
			i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && isReturnScroll( i.codename )
		);
		const scroll = scrolls.find( i => i.slot === slot ) ?? scrolls.find( i => i.codename === INSTANT_RETURN ) ??
			scrolls[0];
		// None in the bag: the premium package's daily instant return.
		const premium = !scroll &&
			(c.gameplay?.countJobs ?? []).some( j =>
				j.uses > 0 && codenameForRef( j.itemRefObjId ) === INSTANT_RETURN
			);
		if ( !scroll && !premium ) return false;
		// Refused twice ("most often a shop that is no longer open"), the
		// walk back took five minutes (playtest, 2026-11-30).
		if ( npcOpen( c ) ) {
			closeNpc( c );
			await c.sleepUntil( () => !npcOpen( c ), RECALL_SETTLE_MS );
		}
		// The mount goes with the dismount; the town is reached without it.
		await dismount( c );
		await standDown( c );
		// The use under way, not a catalogue read: that holds no item use.
		if ( itemUseBusy( c ) ) await c.sleepUntil( () => !itemUseBusy( c ), RECALL_SETTLE_MS );
		if ( c.isDead() ) return false;
		const from = c.localPosition()?.point;
		const before = c.travelState().revision, seq = c.lastEventSeq();
		const refused = () =>
			!taken() &&
			c.eventsSince( seq ).some( e => e.kind === "refused" && /Inventory rejected|Item use/.test( e.text ) );
		const travels = () => c.travelState().revision !== before;
		if ( scroll ) c.command( { kind: "item-use", slot: scroll.slot } );
		else c.command( { kind: "premium-command", command: "return" } );
		c.note( "task", `Reading ${nameForCodename( scroll?.codename ?? INSTANT_RETURN )} to save the walk` );
		await c.sleepUntil( () => c.isDead() || refused() || taken() || travels(), RECALL_TAKEN_MS );
		if ( c.isDead() ) return false;
		if ( !taken() && !travels() ) continue;
		const arrived = await c.sleepUntil(
			() => c.isDead() || travels() && c.travelState().settled && !!c.localPosition(),
			RECALL_WAIT_MS
		);
		if ( c.isDead() ) return false;
		// Noted even when the arrival was not seen: a reconnect on the
		// teleport ends the wait blind, and the walk back was eleven
		// minutes with a reverse return in the bag (play, 2026-11-29). A
		// scroll that never took effect only costs reverseToSpot its check.
		if ( from ) noteRecall( c, from );
		return arrived;
	}
	c.note( "task", "The return scroll was refused; walking instead" );
	return false;
}

/*
================
standDown

End the attack loop and let the swing under way finish: a short step,
then wait until none of the character's own casts is open.
================
*/
export async function standDown( c: HeadlessClient ) {
	const here = c.localPosition(), me = c.localGid();
	if ( !here ) return;
	const fighting = () => (c.gameplay?.casts ?? []).some( k => k.caster === me && !k.cancelledAtMs );
	if ( !fighting() && !c.gameplay?.target ) return;
	c.command( { kind: "move", destination: fromWorld( here.point.x + 1, here.point.y, here.height ) } );
	await c.sleepUntil( () => !fighting(), RECALL_SETTLE_MS );
}
