/*
===========================================================================

client-window.ts - the player's game window as the character's client

Part of HeadlessClient (client.ts), split by responsibility: each function
runs with the HeadlessClient as its this, and the class binds it by name, so its
state stays in one place.

===========================================================================
*/
import type { GameplayState } from "@/engine/contracts/gameplay";
import type { WorldEvent } from "@/engine/contracts/world";
import type { SessionState } from "@/engine/contracts/session";
import type { WindowSnapshot } from "./client";
import type { HeadlessClient } from "./client";

/*
================
attachWindow

The player's window plays this character now: the local simulation
stops, and the model starts again from the window's snapshot. What
the window already shows (chat, notices, the bags) is not news.
================
*/
export function attachWindow(
	this: HeadlessClient,
	send: ( message: Record<string, unknown> ) => void,
	snapshot: WindowSnapshot,
	cachedCatalog?: GameplayState["skillCatalog"]
) {
	// The window leaves the skill catalogue out (reference data, megabytes):
	// the one this client loaded for the same character stays, or the one
	// an earlier session saved (a client that joined without signing in).
	const skillCatalog = this.gameplay?.skillCatalog ?? cachedCatalog;
	this.stopLocal();
	this.resetModel();
	this.link = "window";
	this.windowSend = send;
	this.windowGeneration++;
	this.session = snapshot.session;
	this.lastPhase = snapshot.session?.phase ?? "";
	this.gameplay = snapshot.gameplay && !snapshot.gameplay.skillCatalog && skillCatalog ?
		{ ...snapshot.gameplay, skillCatalog } :
		snapshot.gameplay;
	for ( const entity of snapshot.entities ) this.entities.set( entity.gid, entity );
	for ( const [gid, hp] of snapshot.hp ) this.hp.set( gid, hp );
	for ( const gid of snapshot.dead ) this.dead.add( gid );
	this.setSimTime( snapshot.simTimeMs );
	this.berserk = snapshot.berserk;
	this.chatSeen = this.gameplay?.chat?.lines?.length ?? 0;
	this.noticeSeen = (this.gameplay as { notices?: readonly unknown[]; } | null)?.notices?.length ?? 0;
	this.enteredAt = Date.now();
	this.lootArmed = true;
	this.wasDead = this.isDead();
	this.wake();
}

/*
================
ingestWindow

One message of the window's feed, folded exactly as the local
simulation's would be. An event the model cannot read is skipped:
the window is the game, but its feed is data.
================
*/
export function ingestWindow(
	this: HeadlessClient,
	feed: { events?: readonly WorldEvent[]; session?: SessionState; simTimeMs?: number; }
) {
	if ( this.link !== "window" ) return;
	for ( const event of feed.events ?? [] ) {
		try {
			this.applyWorldEvent( event );
		} catch {
			// A malformed event changes nothing the model holds.
		}
	}
	if ( feed.session ) this.applySession( feed.session );
	if ( feed.simTimeMs !== undefined ) this.setSimTime( feed.simTimeMs );
	this.noteRevival();
	this.wake();
}

/*
================
detachWindow

The window is gone: nothing feeds the model until the character is
signed in again (restartLocal) or another window attaches.
================
*/
export function detachWindow( this: HeadlessClient, why: string ) {
	if ( this.link !== "window" ) return;
	this.link = "none";
	this.windowSend = null;
	this.heldByPlayer = false;
	this.session = {
		...(this.session ?? {}),
		phase: "disconnected",
		revision: (this.session?.revision ?? 0) + 1,
		disconnectMessage: why
	};
	this.wake();
}
