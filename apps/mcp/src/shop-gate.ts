/*
===========================================================================

shop-gate.ts - when the AI may open a shop or the Item Mall, and use an item

A co-operator - the AI that entered with its control key while the owner's
own window already plays the character (key-play.ts) - follows that window.
The server runs its shop and Item Mall opens as the window's, and answers
the window, never the AI (server transport/mirror.go). The client's single
item lane then waited on those reads while every potion was refused, and
the notes still said "Drank" (MoonLight, 2026-12-06: five deaths). So a
co-operator opens neither and says why in plain words, no routine mall or
shop visit starts in the middle of a fight, and an item use the lane would
refuse is not sent.

===========================================================================
*/
import type { GameplayState } from "@/engine/contracts/gameplay";
import type { SessionState } from "@/engine/contracts/session";
import { nameForCodename } from "./names";
import type { Runtime } from "./runtime";

// The parts of the client read here, so a test passes a plain fake.
type Sharing = { readonly session?: Pick<SessionState, "keySession" | "mirror"> | null; };
type Bag = { readonly gameplay?: Pick<GameplayState, "inventoryPending" | "itemUseBusy"> | null; };

// Whether the shops-closed alert was given while the co-operation lasts.
const closedTold = new WeakSet<Runtime>();
// An item use the client's lane would refuse is not sent (runtime useItem):
// the client drops it with no word. Refused this long in a row, it is said
// once (MoonLight, 2026-12-06: the lane held for minutes while notes said
// "Drank"). Refusals further apart than LANE_STREAK_GAP_MS are two waits.
const LANE_BUSY_TELL_MS = 2000;
const LANE_STREAK_GAP_MS = 1500;
// When the lane began refusing a runtime's uses and last did, and whether
// that wait was told.
const laneBusySince = new WeakMap<Runtime, { since: number; last: number; }>();
const laneBusyTold = new WeakSet<Runtime>();
// The gameplay publication a use was sent under: until a newer one shows the
// client took it, the lane is taken to be busy with it. Two uses in one tick
// sent the second into the lane the first had just filled.
const useSentAt = new WeakMap<Runtime, number>();

/*
================
cooperating

Another session plays the character and this one follows it, acting
through it (the server's MirrorCooperator role).
================
*/
export function cooperating( c: Sharing ): boolean {
	return c.session?.mirror?.role === "cooperator";
}

/*
================
cooperatorText

Why no shop or Item Mall answers a co-operator, in the player's words.
The AI follows the owner's window when it entered with the control key;
signed in to the account, it follows a control key's session.
================
*/
export function cooperatorText( c: Sharing ): string {
	return c.session?.keySession === "control" ?
		"Your own game window is playing this character, so shops and the Item Mall answer it, not the AI: close that window or let the AI enter first." :
		"A session with this character's control key is playing it, so shops and the Item Mall answer that session, not this one: end it or let this one enter first.";
}

/*
================
shopsClosed

The runtime's question before a mall or shop visit: why none can be made
(cooperatorText), or null. The first time in a co-operation it is said
once, as an alert, so the owner learns what to change.
================
*/
export function shopsClosed( rt: Runtime ): string | null {
	if ( !cooperating( rt.client ) ) {
		closedTold.delete( rt );
		return null;
	}
	const why = cooperatorText( rt.client );
	if ( !closedTold.has( rt ) ) {
		closedTold.add( rt );
		rt.client.note( "alert", `${why} Until then the AI buys nothing: no potion bags, mall stock or supply trips.` );
	}
	return why;
}

/*
================
midFight

A fight is on: the hunt holds a target, something struck the character
lately with a monster near (underAttack), or a cast is striking it now.
================
*/
export function midFight( rt: Runtime ): boolean {
	return !!rt.hunt?.target || rt.underAttack() || rt.attackers().size > 0;
}

/*
================
itemUseBusy

The client would refuse an item use now: its item lane waits on an answer
(itemUseBusy; a shop's or the mall's catalogue read does not count). A
publication without that field reads the whole bag's pending.
================
*/
export function itemUseBusy( c: Bag ): boolean {
	const g = c.gameplay;
	return !!(g?.itemUseBusy ?? g?.inventoryPending);
}

/*
================
laneBusy

The runtime's question before an item use: the client would refuse it now
(itemUseBusy), or the last use went out under the publication still held,
which cannot show it yet.
================
*/
export function laneBusy( rt: Runtime ): boolean {
	if ( itemUseBusy( rt.client ) ) return true;
	const sent = useSentAt.get( rt ), revision = rt.client.gameplay?.revision;
	return sent !== undefined && revision === sent;
}

/*
================
useSent

A use went out: the wait, if any, is over, and the lane is taken to be
busy with it until the next publication.
================
*/
export function useSent( rt: Runtime ) {
	laneBusySince.delete( rt );
	laneBusyTold.delete( rt );
	const revision = rt.client.gameplay?.revision;
	if ( typeof revision === "number" ) useSentAt.set( rt, revision );
}

/*
================
laneRefused

A use the lane holds back: said once when it has waited LANE_BUSY_TELL_MS,
in place of the "Drank" a sent one gets.
================
*/
export function laneRefused( rt: Runtime, codename: string, lane?: "hp" | "mp" ) {
	const now = Date.now(), streak = laneBusySince.get( rt );
	const since = streak && now - streak.last <= LANE_STREAK_GAP_MS ? streak.since : now;
	if ( since === now ) laneBusyTold.delete( rt );
	laneBusySince.set( rt, { since, last: now } );
	if ( laneBusyTold.has( rt ) || now - since < LANE_BUSY_TELL_MS ) return;
	laneBusyTold.add( rt );
	const pending = rt.client.gameplay?.itemMall?.pending ? "an Item Mall purchase" : "another item request";
	rt.client.note(
		"potion",
		`${lane ? "Could not drink" : "Could not use"} ${nameForCodename( codename )}: the bag has waited ${
			Math.round( (now - since) / 1000 )
		} s on ${pending}; trying again`
	);
}
