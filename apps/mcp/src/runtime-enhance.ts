/*
===========================================================================

runtime-enhance.ts - surplus elixirs go into the worn gear

The owner's rule (2026-11-30): every worn piece goes to +5 and no further.
On every town trip, and with the storage open for another reason, the stored and carried elixirs that
fit a worn piece under +5 enhance it, the weapon first, with a stored lucky
powder of its degree. A failed roll up to +5 only resets the plus to 0
(server reinforce.go); from +5 up it destroys the item half the time, so
no roll goes past +5. At this shard's rates a piece takes about 22
elixirs on average. On for every character; a playbook may switch it off
(sro_alchemy auto_when_full=false). The piece comes off, is rolled and
goes back on.

===========================================================================
*/
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { BAG_FIRST_SLOT, closeNpc } from "./actions";
import { codenameForRef, nameForCodename } from "./names";
import { savedBuild } from "./growth";
import { moveAndWait, storeAway } from "./outfit";
import { elixirFamily, findElixir, findPowder, reinforce } from "./reinforce";
import type { Runtime } from "./runtime";
import { openStorage, storage, storageMove } from "./storage";

// Up to here a failed roll can only reset the plus: an item is destroyed
// only when rolled at +5 or more (server reinforce.go).
export const WANTED_PLUS = 5;
// Elixirs of one family held in the storage that are far too many.
const ELIXIR_SURPLUS = 20;
// Elixirs taken out for one piece, and the rolls spent on it.
const ELIXIRS_PER_PIECE = 10;
const ROLLS_PER_PIECE = 20;
const WEAPON_SOCKET = 6;
// Equipment sockets come before the bag; the ammunition rides in socket 7.
const WORN_SLOTS = 13;
const MOVE_WITHDRAW = 0x03;
const ELIXIR = /_ARCHEMY_REINFORCE_RECIPE_/;
// The rounds of one errand, each about half a minute.
const ROUNDS = 4;

/*
================
wantsPlus

The worn pieces under WANTED_PLUS that an elixir can reinforce.
================
*/
export function wantsPlus( inventory: readonly InventoryItem[] ): InventoryItem[] {
	const weapon = ( i: InventoryItem ) => Number( i.slot === WEAPON_SOCKET );
	return inventory.filter( i =>
		i.slot < WORN_SLOTS && i.quantity > 0 && (i.plus ?? 0) < WANTED_PLUS && !!elixirFamily( i.typeFlags ) &&
		!/^ITEM_(ETC|MALL|EVENT)/.test( i.codename ?? "" ) && i.rentExpiresUnixMs === undefined
	).sort( ( a, b ) => weapon( b ) - weapon( a ) );
}

// The storage's items with their codenames.
function storedItems( c: Runtime["client"] ): InventoryItem[] {
	return (storage( c )?.items ?? []).map( i => ({ ...i, codename: i.codename ?? codenameForRef( i.refObjId ) }) );
}

/*
================
freeSlot

A free bag slot while another stays free for the piece that comes off. With
the bag's last slot in use the elixirs took every free one, and the bow stayed
on at +1 with 37 elixirs stored, trip after trip (play, 2026-12-04).
================
*/
export function freeSlot( inventory: readonly { readonly slot: number; }[], size: number ): number | undefined {
	const held = new Set( inventory.map( i => i.slot ) );
	const free: number[] = [];
	for ( let slot = BAG_FIRST_SLOT; slot < size && free.length < 2; slot++ ) {
		if ( !held.has( slot ) ) free.push( slot );
	}
	return free.length > 1 ? free[0] : undefined;
}

function spareSlot( c: Runtime["client"] ): number | undefined {
	return freeSlot( c.gameplay?.inventory ?? [], c.gameplay?.inventorySlotCount ?? 0 );
}

/*
================
elixirSurplus

Whether the storage holds far too many elixirs of one family.
================
*/
export function elixirSurplus( items: readonly InventoryItem[] ): boolean {
	const held = new Map<string, number>();
	for ( const item of items ) {
		const family = /_ARCHEMY_REINFORCE_RECIPE_([A-Z]+)_[AB]$/.exec( item.codename ?? "" )?.[1];
		if ( family ) held.set( family, (held.get( family ) ?? 0) + item.quantity );
	}
	return [ ...held.values() ].some( count => count >= ELIXIR_SURPLUS );
}

/*
================
takeElixirs

With the storage open: bring each wanting piece's elixirs into the bag,
leaving FREE_KEPT bag slots.
================
*/
async function takeElixirs( rt: Runtime, pieces: readonly InventoryItem[] ) {
	const c = rt.client;
	for ( const piece of pieces ) {
		for ( let have = 0; have < ELIXIRS_PER_PIECE && !rt.taskAborted; have++ ) {
			const destination = spareSlot( c );
			if ( destination === undefined ) return;
			const elixir = findElixir( storedItems( c ), piece );
			if ( !elixir ) break;
			const refused = await storageMove(
				c,
				{ type: MOVE_WITHDRAW, source: elixir.slot, destination, quantity: 0, gold: 0 },
				() => !(storage( c )?.items ?? []).some( i => i.slot === elixir.slot && i.refObjId === elixir.refObjId )
			);
			if ( refused ) return;
			// A lucky powder of the piece's degree beside it, while stored.
			const powder = findPowder( storedItems( c ), piece );
			const free = spareSlot( c );
			if ( powder && free !== undefined ) {
				await storageMove(
					c,
					{ type: MOVE_WITHDRAW, source: powder.slot, destination: free, quantity: 0, gold: 0 },
					() =>
						!(storage( c )?.items ?? []).some( i =>
							i.slot === powder.slot && i.refObjId === powder.refObjId
						)
				);
			}
		}
	}
}

/*
================
enhanceFromStorage

Called with the storage open, after a town trip stored its goods. Nothing
while the storage has room and no family of elixirs piles up. The notes for the trip's report.
================
*/
export async function enhanceFromStorage( this: Runtime ): Promise<string[]> {
	const c = this.client, s = storage( c );
	if ( s?.phase !== "open" ) return [];
	// Owner, 2026-11-30: every worn piece goes to +5 with the stored elixirs,
	// whenever some fit it, not only when the storage fills.
	const pieces = wantsPlus( c.gameplay?.inventory ?? [] );
	const held = [ ...storedItems( c ), ...(c.gameplay?.inventory ?? []).filter( i => i.slot >= BAG_FIRST_SLOT ) ];
	if ( !pieces.some( piece => findElixir( held, piece ) ) ) return [];
	if ( !this.autoEnhance ) {
		return [
			`elixirs in the storage fit the worn gear, but this playbook keeps them (sro_alchemy auto_when_full)`
		];
	}
	await takeElixirs( this, pieces );
	this.rememberStorage();
	closeNpc( c );
	const notes: string[] = [];
	for ( const piece of pieces ) {
		if ( this.taskAborted ) break;
		const bag = (c.gameplay?.inventory ?? []).filter( i => i.slot >= BAG_FIRST_SLOT );
		if ( !findElixir( bag, piece ) ) continue;
		const socket = piece.slot, ref = piece.refObjId;
		const refused = await moveAndWait( c, socket );
		if ( refused ) {
			notes.push( `${nameForCodename( piece.codename )} stayed on: ${refused}` );
			continue;
		}
		const off = () => (c.gameplay?.inventory ?? []).find( i => i.slot >= BAG_FIRST_SLOT && i.refObjId === ref );
		try {
			const item = off();
			if ( item ) {
				const log = await reinforce( c, item.slot, ref, WANTED_PLUS, ROLLS_PER_PIECE, () => this.taskAborted );
				const now = (c.gameplay?.inventory ?? []).find( i => i.slot === item.slot && i.refObjId === ref );
				notes.push(
					`${nameForCodename( piece.codename )}: +${piece.plus ?? 0} -> ${
						now ? `+${now.plus ?? 0}` : log.at( -1 ) ?? "gone"
					}`
				);
			}
		} finally {
			const item = off();
			const back = item ? await moveAndWait( c, item.slot, socket ) : undefined;
			if ( back ) {
				c.note( "hunt", `Could not wear ${nameForCodename( piece.codename )} again (${back}): use sro_equip` );
			}
		}
	}
	return notes;
}

/*
================
enhanceErrand

Part of every town errand: to the storage when it held, seen last, elixirs
that fit a worn piece under WANTED_PLUS, or the bag does; what is left of
them goes back in. Only a full bag's trip did it, and gear stayed at +0 all
session with 126 elixirs stored (play, 2026-12-04). Never fails the errand.
================
*/
export async function enhanceErrand( rt: Runtime ): Promise<string[]> {
	const c = rt.client, stop = () => rt.taskAborted;
	const bag = () => (c.gameplay?.inventory ?? []).filter( i => i.slot >= BAG_FIRST_SLOT );
	const seen = (rt.storageSeen ?? []).map( i => ({ ...i, codename: i.codename ?? codenameForRef( i.refObjId ) }) );
	const fits = ( items: readonly InventoryItem[] ) =>
		wantsPlus( c.gameplay?.inventory ?? [] ).some( piece => findElixir( items, piece ) );
	if ( !rt.autoEnhance || stop() || !fits( [ ...seen, ...bag() ] ) ) return [];
	const notes: string[] = [];
	try {
		// A round takes out what the free slots hold; what it leaves goes back in
		// first, so the next has the room.
		for ( let round = 0; round <= ROUNDS && !stop(); round++ ) {
			await openStorage( c, rt.deps.nav, stop );
			if ( round && bag().some( i => ELIXIR.test( i.codename ?? "" ) ) ) {
				await storeAway( c, savedBuild( rt.deps.store, rt.deps.character ), stop );
			}
			rt.rememberStorage();
			if ( round === ROUNDS || !fits( [ ...storedItems( c ), ...bag() ] ) ) break;
			const told = await rt.enhanceFromStorage();
			notes.push( ...told.map( line => `${line.replace( /\.$/, "" )}.` ) );
			if ( !told.length ) break;
		}
	} catch ( error ) {
		notes.push( `No enhancing: ${error instanceof Error ? error.message : String( error )}.` );
	} finally {
		closeNpc( c );
	}
	return notes;
}
