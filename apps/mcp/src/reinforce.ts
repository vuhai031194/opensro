/*
===========================================================================

reinforce.ts - one item enhanced with elixirs, as the alchemy window does

alchemy-open, alchemy-start mode reinforce with the item, an elixir of its
family and a lucky powder of its degree when the bag has one, then
alchemy-close, each roll reported. The player's sro_alchemy
(tools-alchemy.ts) and the runtime's use of a full storage's elixirs
(runtime-enhance.ts) both use it.

===========================================================================
*/
import type { InventoryItem } from "@/engine/contracts/gameplay";
import type { AlchemyState } from "@/engine/contracts/item-process";
import { BAG_FIRST_SLOT } from "./actions";
import type { HeadlessClient } from "./client";
import { degreeOf } from "./gear";

const OPEN_WAIT_MS = 4000;
const ROLL_WAIT_MS = 8000;
// Outcome flag bits (alchemy outcome, inventory.ts).
const SUCCESS = 0x10, FAILURE = 0x20, DESTROYED = 0x40;

/*
================
elixirFamily

The elixir a target needs, by its item class (TID3): weapon, shield,
armour or accessory; European armour and jewellery take only B elixirs.
================
*/
export function elixirFamily( typeFlags: number ): { family: string; bOnly: boolean; } | undefined {
	const tid3 = (typeFlags >>> 7) & 15;
	if ( tid3 === 6 ) return { family: "WEAPON", bOnly: false };
	if ( tid3 === 4 ) return { family: "SHIELD", bOnly: false };
	if ( [ 1, 2, 3 ].includes( tid3 ) ) return { family: "ARMOR", bOnly: false };
	if ( [ 9, 10, 11 ].includes( tid3 ) ) return { family: "ARMOR", bOnly: true };
	if ( tid3 === 5 ) return { family: "ACCESSARY", bOnly: false };
	if ( tid3 === 12 ) return { family: "ACCESSARY", bOnly: true };
	return undefined;
}

function alchemy( c: HeadlessClient ): AlchemyState | undefined {
	return c.gameplay?.alchemy;
}

export function findElixir( bag: readonly InventoryItem[], target: InventoryItem ): InventoryItem | undefined {
	const want = elixirFamily( target.typeFlags );
	if ( !want ) return undefined;
	return bag.find( i => {
		const m = /^ITEM_(?:ETC|EVENT|EVENT_RENT)_ARCHEMY_REINFORCE_RECIPE_([A-Z]+)_([AB])$/.exec( i.codename ?? "" );
		return !!m && m[1] === want.family && (!want.bOnly || m[2] === "B");
	} );
}

export function findPowder( bag: readonly InventoryItem[], target: InventoryItem ): InventoryItem | undefined {
	const degree = degreeOf( target );
	if ( !degree ) return undefined;
	const nn = String( degree ).padStart( 2, "0" );
	return bag.find( i => new RegExp( `^ITEM_ETC_ARCHEMY_REINFORCE_PROB_UP_[AB]_${nn}$` ).test( i.codename ?? "" ) );
}

/*
================
reinforce

Roll the bag item at slot (item ref) until it reads toPlus, the elixirs or
maxRolls run out, or the game refuses. One line per roll.
================
*/
export async function reinforce(
	c: HeadlessClient,
	slot: number,
	ref: number,
	toPlus: number,
	maxRolls: number,
	abort?: () => boolean
): Promise<string[]> {
	const bag = () => (c.gameplay?.inventory ?? []).filter( i => i.slot >= BAG_FIRST_SLOT );
	const log: string[] = [];
	c.command( { kind: "alchemy-open" } );
	await c.sleepUntil( () => !!alchemy( c )?.visible, OPEN_WAIT_MS );
	try {
		for ( let roll = 0; roll < maxRolls && !abort?.(); roll++ ) {
			const target = bag().find( i => i.slot === slot && i.refObjId === ref );
			if ( !target ) {
				log.push( "The item is gone." );
				break;
			}
			if ( target.plus >= toPlus ) {
				log.push( `Reached +${target.plus}.` );
				break;
			}
			const elixir = findElixir( bag(), target );
			if ( !elixir ) {
				log.push( "No fitting elixir left in the bag." );
				break;
			}
			const powder = findPowder( bag(), target );
			const before = alchemy( c )?.outcome?.sequence ?? 0;
			await c.sleepUntil( () => !c.gameplay?.inventoryPending, 3000 );
			c.command( {
				kind: "alchemy-start",
				mode: "reinforce",
				slots: [ slot, elixir.slot, ...(powder ? [ powder.slot ] : []) ]
			} );
			const answered = await c.sleepUntil( () => {
				const s = alchemy( c );
				return !!s && !s.pending && !s.preparing &&
					((s.outcome?.sequence ?? 0) > before || s.error !== null);
			}, ROLL_WAIT_MS );
			const s = alchemy( c );
			if ( !answered || !s ) {
				log.push( "The game did not answer the roll." );
				break;
			}
			if ( s.error !== null && (s.outcome?.sequence ?? 0) <= before ) {
				log.push( `Refused (code ${s.error}).` );
				break;
			}
			const o = s.outcome!;
			if ( o.flags & DESTROYED ) {
				log.push( `Roll ${roll + 1}: failed, the item was destroyed.` );
				break;
			}
			log.push(
				`Roll ${roll + 1}${powder ? " (with lucky powder)" : ""}: ${
					o.flags & SUCCESS ? "success" : o.flags & FAILURE ? "failed" : "done"
				}, +${o.previousPlus} -> +${o.plus}.`
			);
		}
	} finally {
		c.command( { kind: "alchemy-close" } );
	}
	return log;
}
