/*
===========================================================================

tools-alchemy.ts - enhancement, only when the player asks

Owner decision, 2026-11-27: the AI does not enhance items unless the
player explicitly asks. sro_alchemy refuses without player_asked=true and
stops at the plus the player named. It reinforces the way the alchemy
window does (alchemy-open, alchemy-start mode reinforce with the item,
the elixir and an optional lucky powder, alchemy-close) and reports each
roll. On this build a failure resets the plus to 0, and from +5 up an
item can be destroyed: the tool says so before the first roll.

===========================================================================
*/
import { z } from "zod";
import type { InventoryItem } from "@/engine/contracts/gameplay";
import type { AlchemyState } from "@/engine/contracts/item-process";
import { equipmentSocket } from "@/engine/foundation/gameplay/item-activation";
import { BAG_FIRST_SLOT } from "./actions";
import type { HeadlessClient } from "./client";
import { fail, guard, ok, requireWorld, type Ctx } from "./context";
import { degreeOf } from "./gear";
import { itemSearch, nameForCodename } from "./names";

const OPEN_WAIT_MS = 4000;
const ROLL_WAIT_MS = 8000;
const MAX_ROLLS = 20;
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

function findElixir( bag: readonly InventoryItem[], target: InventoryItem ): InventoryItem | undefined {
	const want = elixirFamily( target.typeFlags );
	if ( !want ) return undefined;
	return bag.find( i => {
		const m = /^ITEM_(?:ETC|EVENT|EVENT_RENT)_ARCHEMY_REINFORCE_RECIPE_([A-Z]+)_([AB])$/.exec( i.codename ?? "" );
		return !!m && m[1] === want.family && (!want.bOnly || m[2] === "B");
	} );
}

function findPowder( bag: readonly InventoryItem[], target: InventoryItem ): InventoryItem | undefined {
	const degree = degreeOf( target );
	if ( !degree ) return undefined;
	const nn = String( degree ).padStart( 2, "0" );
	return bag.find( i => new RegExp( `^ITEM_ETC_ARCHEMY_REINFORCE_PROB_UP_[AB]_${nn}$` ).test( i.codename ?? "" ) );
}

export function registerAlchemyTools( ctx: Ctx ) {
	const { server } = ctx;

	server.registerTool(
		"sro_alchemy",
		{
			title: "Enhance an item (+N)",
			description:
				"Reinforce a bag item with elixirs (and a lucky powder of the item's degree when the bag has one) up to a target plus. ONLY when the player explicitly asked for enhancing: pass player_asked=true and the plus they named. A failure resets the item to +0, and from +5 up it may destroy the item. The item must be in the bag (take it off with sro_equip action=remove).",
			inputSchema: {
				player_asked: z.boolean().default( false ),
				item: z.union( [ z.number().int(), z.string() ] ).describe( "bag slot or part of the item's name" ),
				to_plus: z.number().int().min( 1 ).max( 12 ),
				max_rolls: z.number().int().min( 1 ).max( MAX_ROLLS ).default( 5 )
			}
		},
		guard( async ( a: { player_asked: boolean; item: number | string; to_plus: number; max_rolls: number; } ) => {
			if ( !a.player_asked ) {
				return fail(
					"The AI enhances nothing unless the player asks. Ask the player first; with their go-ahead pass player_asked=true."
				);
			}
			const { c } = requireWorld( ctx );
			const bag = () => (c.gameplay?.inventory ?? []).filter( i => i.slot >= BAG_FIRST_SLOT );
			const target0 = typeof a.item === "number" ?
				bag().find( i => i.slot === a.item ) :
				bag().find( i =>
					equipmentSocket( i.typeFlags ) !== null &&
					itemSearch( i.codename ).includes( String( a.item ).toLowerCase() )
				);
			if ( !target0 ) return fail( `No bag item matches ${a.item} (worn items must be taken off first).` );
			const slot = target0.slot, ref = target0.refObjId;
			if ( !elixirFamily( target0.typeFlags ) ) {
				return fail( `${nameForCodename( target0.codename )} cannot be reinforced.` );
			}
			const log: string[] = [];
			if ( a.to_plus >= 5 ) log.push( "Warning: from +5 a failed roll may destroy the item." );
			c.command( { kind: "alchemy-open" } );
			await c.sleepUntil( () => !!alchemy( c )?.visible, OPEN_WAIT_MS );
			try {
				for ( let roll = 0; roll < a.max_rolls; roll++ ) {
					const target = bag().find( i => i.slot === slot && i.refObjId === ref );
					if ( !target ) {
						log.push( "The item is gone." );
						break;
					}
					if ( target.plus >= a.to_plus ) {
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
			return ok( `${nameForCodename( target0.codename )}: ${log.join( " " )}` );
		} )
	);
}
