/*
===========================================================================

runtime-enhance.ts - surplus elixirs go into the worn gear

Elixirs are kept (owner, 2026-11-29), but for shield elixirs a build cannot
use (loot.ts): when the account storage runs
short of room, or holds far too many of one family, they enhance the gear
the character wears, the weapon first, each piece up to +5, with a stored
lucky powder of its degree. Off until the playbook switches it on
(sro_alchemy auto_when_full, with the player's word), since a failed roll
costs a piece its plus. Rolls up to +5 only ever reset the plus; nothing
can be destroyed. The piece comes off, is rolled and goes back on.

===========================================================================
*/
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { BAG_FIRST_SLOT, closeNpc } from "./actions";
import { codenameForRef, nameForCodename } from "./names";
import { moveAndWait } from "./outfit";
import { elixirFamily, findElixir, findPowder, reinforce } from "./reinforce";
import type { Runtime } from "./runtime";
import { storage, storageMove } from "./storage";

// The storage is short of room at this many free slots or fewer (a degree's
// gacha set takes eleven).
const STORAGE_SHORT = 15;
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

// A free bag slot beside the one kept for the piece that comes off.
function freeSlot( c: Runtime["client"] ): number | undefined {
	const held = new Set( (c.gameplay?.inventory ?? []).map( i => i.slot ) );
	let slot = BAG_FIRST_SLOT;
	while ( slot < (c.gameplay?.inventorySlotCount ?? 0) && held.has( slot ) ) slot++;
	return slot < (c.gameplay?.inventorySlotCount ?? 0) - 1 ? slot : undefined;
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
			// One slot stays free for the piece that comes off.
			const destination = freeSlot( c );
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
			const free = freeSlot( c );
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
	const short = s.capacity - s.items.length <= STORAGE_SHORT;
	if ( !short && !elixirSurplus( storedItems( c ) ) ) return [];
	if ( !this.autoEnhance ) {
		return [
			`elixirs pile up in the storage (${s.items.length}/${s.capacity}): they are used only when the player allows`
		];
	}
	const pieces = wantsPlus( c.gameplay?.inventory ?? [] );
	if ( !pieces.length ) return [ `elixirs pile up; all worn gear is +${WANTED_PLUS} or more` ];
	await takeElixirs( this, pieces );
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
				notes.push( `${nameForCodename( piece.codename )}: ${log.at( -1 ) ?? "not rolled"}` );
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
