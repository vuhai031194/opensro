/*
===========================================================================

reverse.ts - back to the farm by reverse return

Owner, 2026-11-28: with silk to spare, come back from town by the Reverse
Return Scroll instead of walking. A return scroll read at the farm leaves
the character's last recall point there (the server's), so a reverse
return to "last recall" lands back on the spot. recallToTown (actions.ts)
notes where it was read; the runtime asks reverseToSpot after a town
errand. The scroll's other point is where the character last died (the
server records it at each death; client-events.ts notes it too). The
premium package's daily uses go first, then a scroll in the bag. The mall
stocks the scroll (runtime ensureStock).

===========================================================================
*/
import { REVERSE_RETURN_LAST_DEATH, REVERSE_RETURN_LAST_RECALL } from "@/engine/foundation/gameplay/count-job";
import { BAG_FIRST_SLOT } from "./actions";
import type { HeadlessClient } from "./client";
import { distance, type WorldPoint } from "./geo";
import { codenameForRef } from "./names";
import type { Playbook } from "./store";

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
// A recall point within FLED_NEAR of a place fled (or died at) within
// FLED_RECENT_MS is not read toward: the scroll that took a character away
// from a giant left the recall point beside it, and the reverse return put
// it back there five seconds later, at 13% HP (sro-94, 2026-12-01). The
// walk comes from town instead.
const FLED_NEAR = 100;
const FLED_RECENT_MS = 10 * 60000;
// The landing is among monsters at once: HP first comes back to this share
// (the potions drink meanwhile), waiting HP_WAIT_MS at most, or the walk
// goes instead.
const REVERSE_HP_PCT = 60;
const HP_WAIT_MS = 20000;

// A spot a walk was walled in at is not read toward for TRAP_MS: the return
// scroll out of it left the recall point there, a new walk started in town
// meanwhile, and its reverse return put the character back in two seconds
// (sro-62, 2026-12-01).
const TRAP_MS = 60 * 60000;

const recalls = new WeakMap<HeadlessClient, { point: WorldPoint; at: number; }>();
const traps = new WeakMap<HeadlessClient, { x: number; y: number; at: number; }[]>();

// A return scroll took the character from point: the server's recall point.
export function noteRecall( c: HeadlessClient, point: WorldPoint ) {
	recalls.set( c, { point, at: Date.now() } );
}

// A walk was walled in at point: noted before the scroll out is read.
export function noteTrap( c: HeadlessClient, point: WorldPoint, now = Date.now() ) {
	traps.set( c, [ ...(traps.get( c ) ?? []).filter( t => now - t.at < TRAP_MS ), {
		x: point.x,
		y: point.y,
		at: now
	} ] );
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

// The death point last written to the playbook.
const deathWritten = new WeakMap<HeadlessClient, unknown>();

/*
================
pointsMoved / savedPoints / restorePoints

The scroll's two points in the playbook: written when either moved, read
back at the next session. A character restarted in town knew no death
point, and walked 30 minutes to a field 145 units from where it had died
(sro-94, 2026-12-01).
================
*/
export function pointsMoved( c: HeadlessClient ): boolean {
	const recall = recallMoved( c ), death = deathWritten.get( c ) !== c.deathPoint;
	deathWritten.set( c, c.deathPoint );
	return recall || death;
}

export function savedPoints( c: HeadlessClient ): Pick<Playbook, "recall" | "death"> {
	const recall = lastRecall( c ), died = c.deathPoint;
	return {
		...(recall ? { recall: { x: Math.round( recall.x ), y: Math.round( recall.y ) } } : {}),
		...(died ? { death: { x: Math.round( died.point.x ), y: Math.round( died.point.y ), at: died.at } } : {})
	};
}

export function restorePoints( c: HeadlessClient, saved: Pick<Playbook, "recall" | "death"> ) {
	if ( saved.recall ) restoreRecall( c, { x: saved.recall.x, y: saved.recall.y, dungeon: false } );
	if ( saved.death && !c.deathPoint ) {
		c.deathPoint = { point: { x: saved.death.x, y: saved.death.y, dungeon: false }, at: saved.death.at };
		deathWritten.set( c, c.deathPoint );
	}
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

interface ScrollPoint {
	readonly point: WorldPoint;
	readonly choice: number;
	// When the character died there (the death point), else 0.
	readonly died: number;
}

/*
================
reverseToSpot

Read a reverse return toward target when the walk would be long and one of
the scroll's points lies near target, or much nearer than the character
is: the last recall point, when a return scroll read since `since` left it
there, else the last death point. Not to a point fled or died at lately
(fled, the runtime's dangers, and the death itself). True when the
character arrived there; false leaves the walk to the caller.
================
*/
export async function reverseToSpot(
	c: HeadlessClient,
	target: { x: number; y: number; },
	since: number,
	fled: readonly { readonly x: number; readonly y: number; readonly at: number; }[] = []
): Promise<boolean> {
	const recall = recalls.get( c ), died = c.deathPoint, here = c.localPosition()?.point;
	const goal = { ...target, dungeon: false };
	if ( !here || c.isDead() ) return false;
	const walk = distance( here, goal );
	const near = ( p: WorldPoint ) => {
		const off = distance( p, goal );
		return off <= NEAR_TARGET || off <= NEAR_ENOUGH && off <= walk / 2;
	};
	const points: ScrollPoint[] = [];
	if ( recall && recall.at >= since && near( recall.point ) ) {
		points.push( { point: recall.point, choice: REVERSE_RETURN_LAST_RECALL, died: 0 } );
	}
	// A return scroll out of a stuck pocket left the recall point 1,600 units
	// from a Shaman field 145 units from the last death (sro-94, 2026-12-01).
	if ( died && near( died.point ) ) {
		points.push( { point: died.point, choice: REVERSE_RETURN_LAST_DEATH, died: died.at } );
	}
	if ( walk < WORTH_FROM || !points.length ) return false;
	const premium = premiumReverses( c ) > 0, scroll = bagScroll( c );
	if ( !premium && !scroll ) return false;
	const now = Date.now();
	const beside = ( p: ScrollPoint, at: { x: number; y: number; } ) =>
		Math.hypot( at.x - p.point.x, at.y - p.point.y ) <= FLED_NEAR;
	const fledAt = ( p: ScrollPoint ) =>
		fled.find( f => now - f.at < FLED_RECENT_MS && beside( p, f ) )?.at ??
			(now - p.died < FLED_RECENT_MS ? p.died : undefined);
	const trapAt = ( p: ScrollPoint ) => traps.get( c )?.find( t => now - t.at < TRAP_MS && beside( p, t ) )?.at;
	const to = points.find( p => fledAt( p ) === undefined && trapAt( p ) === undefined );
	if ( !to ) {
		const fledThere = fledAt( points[0]! ), ago = ( at: number ) => Math.max( 1, Math.round( (now - at) / 60000 ) );
		c.note(
			"task",
			fledThere !== undefined ?
				`No reverse return: the spot it leads to was fled or died at ${
					ago( fledThere )
				} min ago; walking back instead` :
				`No reverse return: the spot it leads to walled a walk in ${
					ago( trapAt( points[0]! )! )
				} min ago; walking back instead`
		);
		return false;
	}
	const hpBack = () => {
		const me = c.localVitals();
		return !me?.maxHp || (me.hp ?? me.maxHp) * 100 >= me.maxHp * REVERSE_HP_PCT;
	};
	if ( !hpBack() && !await c.sleepUntil( hpBack, HP_WAIT_MS ) ) {
		c.note( "task", `No reverse return under ${REVERSE_HP_PCT}% HP: walking back instead` );
		return false;
	}
	const before = c.travelState().revision, seq = c.lastEventSeq();
	const refused = () => c.eventsSince( seq ).some( e => e.kind === "refused" );
	if ( premium ) {
		// The chat command asks for its point first, then takes the choice.
		c.command( { kind: "premium-command", command: "reverse-return" } );
		if ( !await c.sleepUntil( () => !!c.gameplay?.reverseReturnChoice, CHOICE_WAIT_MS ) ) return false;
		c.command( { kind: "premium-command", command: "reverse-return", choice: to.choice } );
	} else {
		c.command( { kind: "item-use", slot: scroll!.slot, reverseChoice: to.choice } );
	}
	c.note(
		"task",
		`Reverse return ${premium ? "(premium)" : "scroll"} back to the hunting spot${
			to.died ? ", by where the character last died" : ""
		}`
	);
	await c.sleepUntil(
		() =>
			c.isDead() || refused() ||
			c.travelState().revision !== before && c.travelState().settled && !!c.localPosition(),
		ARRIVE_WAIT_MS
	);
	const at = c.localPosition()?.point;
	// Where it landed is the server's point: one noted wrong (a scroll read
	// some other way) sent the character 29 minutes off, three times (sro-94,
	// 2026-12-01). Learnt, it is not read toward this goal again.
	if ( at && !refused() && distance( at, to.point ) > NEAR_TARGET ) {
		if ( to.died ) c.deathPoint = { point: at, at: to.died };
		else recalls.set( c, { point: at, at: recall!.at } );
	}
	const off = distance( to.point, goal );
	return !c.isDead() && !refused() && !!at && distance( at, goal ) <= Math.max( WORTH_FROM, off + NEAR_TARGET );
}

/*
================
reverseChoiceFor

The scroll's point a player names by hand (sro_use_item reverse): "recall"
(where the last return scroll was read) or "death" (where the character last
died). Without a choice the game's choice box would wait for a click.
================
*/
export function reverseChoiceFor( where: "recall" | "death" ): number {
	return where === "death" ? REVERSE_RETURN_LAST_DEATH : REVERSE_RETURN_LAST_RECALL;
}
