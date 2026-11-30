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
import { equipmentSocket } from "@/engine/foundation/gameplay/item-activation";
import { BAG_FIRST_SLOT } from "./actions";
import { fail, guard, ok, requireWorld, type Ctx } from "./context";
import { itemSearch, nameForCodename } from "./names";
import { elixirFamily, reinforce } from "./reinforce";

const MAX_ROLLS = 20;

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
				auto_when_full: z.boolean().optional().describe(
					"Instead of enhancing now: allow (true) or forbid (false) the runtime to use stored elixirs on the worn gear, up to +5, when the storage runs short of room or elixirs pile up"
				),
				item: z.union( [ z.number().int(), z.string() ] ).optional().describe(
					"bag slot or part of the item's name"
				),
				to_plus: z.number().int().min( 1 ).max( 12 ).optional(),
				max_rolls: z.number().int().min( 1 ).max( MAX_ROLLS ).default( 5 )
			}
		},
		guard( async (
			a: {
				player_asked: boolean;
				auto_when_full?: boolean;
				item?: number | string;
				to_plus?: number;
				max_rolls: number;
			}
		) => {
			if ( !a.player_asked ) {
				return fail(
					"The AI enhances nothing unless the player asks. Ask the player first; with their go-ahead pass player_asked=true."
				);
			}
			const { c, rt } = requireWorld( ctx );
			if ( a.auto_when_full !== undefined ) {
				rt.autoEnhance = a.auto_when_full;
				rt.save();
				return ok(
					a.auto_when_full ?
						"Allowed: when the storage runs short of room or elixirs pile up, they enhance the worn gear up to +5." :
						"Off: stored elixirs are left alone."
				);
			}
			const { item, to_plus } = a;
			if ( item === undefined || to_plus === undefined ) return fail( "Give the item and the plus to reach." );
			const bag = () => (c.gameplay?.inventory ?? []).filter( i => i.slot >= BAG_FIRST_SLOT );
			const target0 = typeof item === "number" ?
				bag().find( i => i.slot === item ) :
				bag().find( i =>
					equipmentSocket( i.typeFlags ) !== null &&
					itemSearch( i.codename ).includes( String( item ).toLowerCase() )
				);
			if ( !target0 ) return fail( `No bag item matches ${item} (worn items must be taken off first).` );
			const slot = target0.slot, ref = target0.refObjId;
			if ( !elixirFamily( target0.typeFlags ) ) {
				return fail( `${nameForCodename( target0.codename )} cannot be reinforced.` );
			}
			const log: string[] = [];
			if ( to_plus > 5 ) log.push( "Warning: a roll on an item at +5 or more may destroy it when it fails." );
			log.push( ...await reinforce( c, slot, ref, to_plus, a.max_rolls ) );
			return ok( `${nameForCodename( target0.codename )}: ${log.join( " " )}` );
		} )
	);
}
