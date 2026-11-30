/*
===========================================================================

runtime-enhance.ts - surplus elixirs go into the worn gear

The owner's rule (2026-11-30): every worn piece goes to +5 and no further.
On a town trip with the storage open, the stored and carried elixirs that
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
import { moveAndWait } from "./outfit";
import { elixirFamily, findElixir, findPowder, reinforce } from "./reinforce";
import type { Runtime } from "./runtime";
import { storage, storageMove } from "./storage";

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
