/*
===========================================================================

runtime-wardrobe.ts - the trip that wears stored gear

Between fights a hunt looks for stored pieces the level now allows
(wardrobe.ts). A new weapon, several pieces, or any piece while in town is
worth the trip: back by return scroll, out of the storage, on, and what
came off goes in. The hunt resumes after it (the reverse return leads
back).

===========================================================================
*/
import { noteStoredElixirs } from "./surplus";
import { BAG_FIRST_SLOT, closeNpc, inTown, recallToTown } from "./actions";
import { codenameForRef, nameForCodename } from "./names";
import { moveAndWait, outgrownStored, storeAway, upgradesNow } from "./outfit";
import type { Runtime } from "./runtime";
import type { HuntState } from "./runtime-shared";
import { savedBuild } from "./growth";
import { openStorage, storage, storageMove } from "./storage";
import { dueFromStorage, piece, ringSockets } from "./wardrobe";

const LOOK_MS = 60000;
// After a trip, and after one that failed, the next waits this long.
const TRIP_GAP_MS = 15 * 60000;
// This many pieces due are worth a trip from the field.
const PIECES_WORTH_A_TRIP = 3;
const WEAPONS: ReadonlySet<string> = new Set( [ "BOW", "SWORD", "BLADE", "SPEAR", "TBLADE" ] );
// The storage-move type that takes a stored item into a bag slot.
const MOVE_WITHDRAW = 0x03;

/*
================
rememberStorage

Whenever the account storage is open, what it holds, and whether it was
full.
================
*/
export function rememberStorage( this: Runtime ) {
	const s = storage( this.client );
	if ( s?.phase !== "open" || s.guild ) return;
	this.storageFullAt = s.items.length >= s.capacity ? Date.now() : 0;
	if ( s.items === this.storageSeen ) return;
	this.storageSeen = s.items;
	noteStoredElixirs( this.client, s.items );
	this.storedOutgrown = outgrownStored( this.client, savedBuild( this.deps.store, this.deps.character ) ).length;
	this.stored = s.items
		.map( i => i.codename ?? codenameForRef( i.refObjId ) ?? "" )
		.filter( codename => !!piece( codename ) );
	this.save();
}

/*
================
wardrobeTick

True when it sent the character to change.
================
*/
export function wardrobeTick( this: Runtime, h: HuntState, now: number ): boolean {
	if ( h.returnTo || this.task || this.held() || now < this.wardrobeAt ) return false;
	this.wardrobeAt = now + LOOK_MS;
	const level = this.client.gameplay?.progression?.level;
	if ( !level || !this.stored.length ) return false;
	const due = dueFromStorage( this.stored, this.client.gameplay?.inventory ?? [], level );
	const weapon = due.some( codename => WEAPONS.has( piece( codename )!.key ) );
	if ( !weapon && due.length < PIECES_WORTH_A_TRIP && !(due.length && inTown( this.client )) ) return false;
	this.wardrobeAt = now + TRIP_GAP_MS;
	return this.runTask( "wear stored gear", () => this.wardrobeTrip() );
}

/*
================
wardrobeTrip
================
*/
export async function wardrobeTrip( this: Runtime ): Promise<string> {
	const c = this.client, abort = () => this.taskAborted;
	if ( !inTown( c ) ) await recallToTown( c );
	const opened = await openStorage( c, this.deps.nav, abort );
	this.rememberStorage();
	const level = c.gameplay?.progression?.level ?? 1;
	const due = dueFromStorage( this.stored, c.gameplay?.inventory ?? [], level );
	const taken: string[] = [], problems: string[] = [];
	const used = new Set<number>();
	for ( const codename of due ) {
		if ( abort() ) break;
		const item = (storage( c )?.items ?? opened.items).find( i =>
			(i.codename ?? codenameForRef( i.refObjId )) === codename && !used.has( i.slot )
		);
		if ( !item ) continue;
		used.add( item.slot );
		const full = new Set( (c.gameplay?.inventory ?? []).map( i => i.slot ) );
		let destination = BAG_FIRST_SLOT;
		while ( destination < (c.gameplay?.inventorySlotCount ?? 0) && full.has( destination ) ) destination++;
		if ( destination >= (c.gameplay?.inventorySlotCount ?? 0) ) {
			problems.push( "the bag is full" );
			break;
		}
		const refused = await storageMove(
			c,
			{ type: MOVE_WITHDRAW, source: item.slot, destination, quantity: 0, gold: 0 },
			() => !(storage( c )?.items ?? []).some( i => i.slot === item.slot && i.refObjId === item.refObjId )
		);
		if ( refused ) problems.push( `${nameForCodename( codename )}: ${refused}` );
		else taken.push( codename );
	}
	closeNpc( c );
	const worn: string[] = [];
	// The better ring first, each to its own socket.
	const isRing = ( codename: string ) => piece( codename )?.key === "RING";
	const sockets = ringSockets( c.gameplay?.inventory ?? [], taken.filter( isRing ).length );
	for ( const codename of taken ) {
		const item = c.gameplay?.inventory?.find( i => i.slot >= BAG_FIRST_SLOT && i.codename === codename );
		if ( !item ) continue;
		// Its rank is a guess: the stats decide.
		const build = savedBuild( this.deps.store, this.deps.character );
		if ( !isRing( codename ) && !upgradesNow( c, build, false ).some( u => u.upgrade.item.slot === item.slot ) ) {
			continue;
		}
		const refused = await moveAndWait( c, item.slot, isRing( codename ) ? sockets.shift() : undefined );
		if ( refused ) problems.push( `${nameForCodename( codename )}: ${refused}` );
		else worn.push( nameForCodename( codename ) );
	}
	let kept = 0;
	if ( !abort() && taken.length ) {
		await openStorage( c, this.deps.nav, abort );
		kept = (await storeAway( c, savedBuild( this.deps.store, this.deps.character ), abort )).count;
		this.rememberStorage();
		problems.push( ...await this.enhanceFromStorage() );
		closeNpc( c );
		if ( this.storedOutgrown && !abort() ) problems.push( await this.cleanStorage() );
	}
	return [
		worn.length ? `Wearing ${worn.join( ", " )}` : "Nothing new was worn",
		`stored ${kept} items`,
		...problems
	].join( "; " );
}
