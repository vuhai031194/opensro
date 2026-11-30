/*
===========================================================================

tools-town.ts - NPCs, shops, repairs and supply trips

The errands themselves live in actions.ts; these tools expose them one
step at a time, plus the two long trips (restock, repair) that run in
the background as runtime tasks so the model is not held for minutes.

===========================================================================
*/
import { z } from "zod";
import { buy, closeNpc, goToNpc, openShop, repairAll, restock, sell, shopText, BAG_FIRST_SLOT } from "./actions";
import type { HeadlessClient } from "./client";
import { fail, guard, ok, requireAlive, requireWorld, type Ctx, pauseHunt } from "./context";
import { itemSearch, text } from "./names";

// A background trip may cross a town and back.
const TRIP_TIMEOUT_MS = 240000;

function dialogueText( c: HeadlessClient ): string {
	const conv = c.gameplay?.npcConversation as {
		phase: string;
		dialogue?: { prompt: string; options: readonly { choice: number; symbol: string; }[]; } | null;
	} | undefined;
	if ( !conv || conv.phase === "closed" ) return "No conversation open.";
	if ( !conv.dialogue ) return `Conversation ${conv.phase}.`;
	const d = conv.dialogue;
	const options = d.options.map( o => `  choice ${o.choice}: ${text( o.symbol ) ?? o.symbol}` ).join( "\n" );
	return `${text( d.prompt ) ?? d.prompt}${options ? `\n${options}` : ""}`;
}

export function registerTownTools( ctx: Ctx ) {
	const { server } = ctx;

	server.registerTool(
		"sro_npc",
		{
			title: "Go to an NPC",
			description:
				"Walk up to an NPC (by gid, or by name/role even when out of sight, using the NPC directory) and select it. Reports what it offers: shop, talk, repair, ... Next: sro_shop_open, sro_npc_talk or sro_repair.",
			inputSchema: { gid: z.number().int().optional(), name: z.string().optional() }
		},
		guard( async ( { gid, name }: { gid?: number; name?: string; } ) => {
			const { c, rt } = requireAlive( ctx );
			pauseHunt( rt );
			const { npc, services } = await goToNpc( c, ctx.nav, { gid, name } );
			return ok( `Selected ${npc.name} (gid ${npc.gid}). Offers: ${services.join( ", " ) || "nothing"}.` );
		} )
	);

	server.registerTool(
		"sro_npc_talk",
		{
			title: "Talk to the selected NPC",
			description:
				"Open the selected NPC's dialogue, or pick an option from it (choice number from the previous answer).",
			inputSchema: { choice: z.number().int().optional() }
		},
		guard( async ( { choice }: { choice?: number; } ) => {
			const { c } = requireAlive( ctx );
			const revision = () =>
				(c.gameplay?.npcConversation as { dialogueRevision?: number; } | undefined)?.dialogueRevision ?? -1;
			const before = revision();
			c.command( choice === undefined ? { kind: "npc-talk" } : { kind: "npc-choice", choice } );
			await c.sleepUntil( () => {
				const conv = c.gameplay?.npcConversation as { phase: string; } | undefined;
				return !!conv && conv.phase !== "waiting" && revision() !== before;
			}, 5000 );
			return ok( dialogueText( c ) );
		} )
	);

	server.registerTool(
		"sro_shop_open",
		{
			title: "Open the selected NPC's shop",
			description:
				"Open the shop of the merchant selected with sro_npc and list its goods with tab, slot and price.",
			inputSchema: {}
		},
		guard( async () => {
			const { c } = requireAlive( ctx );
			await openShop( c );
			return ok( shopText( c ) );
		} )
	);

	server.registerTool(
		"sro_shop_buy",
		{
			title: "Buy from the open shop",
			description:
				'Buy goods from the open shop by (part of) name or by tab and slot. Large quantities are split into lines the shop accepts. Gear above your level is refused unless ahead=true (the shop list marks it "needs level N").',
			inputSchema: {
				name: z.string().optional(),
				tab: z.number().int().optional(),
				slot: z.number().int().optional(),
				quantity: z.number().int().positive().max( 1000 ).default( 1 ),
				ahead: z.boolean().default( false ).describe( "Buy even what your level cannot wear or use yet" )
			}
		},
		guard( async ( a: { name?: string; tab?: number; slot?: number; quantity: number; ahead: boolean; } ) => {
			const { c } = requireAlive( ctx );
			// (Re)open the selected merchant's shop first: the server sells only
			// while its shop function is open, which closing or walking away ends.
			await openShop( c );
			const r = await buy( c, a, a.quantity );
			return ok(
				`Bought ${r.bought} x ${r.name} for ${r.spent} gold. Gold now ${c.gameplay?.progression?.gold}.`
			);
		} )
	);

	server.registerTool(
		"sro_shop_sell",
		{
			title: "Sell to the open shop",
			description:
				"Sell a bag item by slot, by (part of) name, or every item whose name matches `all_matching` (junk). Equipped items are never sold.",
			inputSchema: {
				slot: z.number().int().optional(),
				name: z.string().optional(),
				all_matching: z.string().optional(),
				quantity: z.number().int().positive().default( 999 )
			}
		},
		guard( async ( a: { slot?: number; name?: string; all_matching?: string; quantity: number; } ) => {
			const { c } = requireAlive( ctx );
			await openShop( c );
			const bag = (c.gameplay?.inventory ?? []).filter( i => i.slot >= BAG_FIRST_SLOT );
			const match = ( s: string ) => ( i: { codename?: string; } ) =>
				itemSearch( i.codename ).includes( s.toLowerCase() );
			const picks = a.slot !== undefined ?
				bag.filter( i => i.slot === a.slot ) :
				a.all_matching ?
				bag.filter( match( a.all_matching ) ) :
				a.name ?
				bag.filter( match( a.name ) ).slice( 0, 1 ) :
				[];
			if ( !picks.length ) return fail( "No matching bag item." );
			const lines: string[] = [];
			let earned = 0;
			for ( const item of picks ) {
				const r = await sell( c, item.slot, a.quantity );
				earned += r.earned;
				lines.push( `${r.name} +${r.earned}` );
			}
			return ok( `Sold ${lines.join( ", " )}. Earned ${earned} gold; now ${c.gameplay?.progression?.gold}.` );
		} )
	);

	server.registerTool(
		"sro_npc_close",
		{
			title: "Close the NPC window",
			description: "Close the open shop or NPC dialogue.",
			inputSchema: {}
		},
		guard( () => {
			const { c } = requireWorld( ctx );
			closeNpc( c );
			return ok( "Closed." );
		} )
	);

	server.registerTool(
		"sro_repair",
		{
			title: "Repair equipment",
			description:
				"Walk to a smith (default the nearest Blacksmith; a Protector Trader also repairs) and repair everything. Runs in the background; a task-done or task-failed event reports the result.",
			inputSchema: { npc: z.string().default( "Blacksmith" ) }
		},
		guard( ( { npc }: { npc: string; } ) => {
			const { c, rt } = requireAlive( ctx );
			const started = rt.runTask( "repair", async () => {
				const { npc: who } = await goToNpc( c, ctx.nav, { name: npc }, TRIP_TIMEOUT_MS );
				const cost = await repairAll( c );
				closeNpc( c );
				// The errand also sells the junk and buys gear upgrades (runtime.ts townOutfit).
				return [
					cost ?
						`${who.name} repaired everything for ${cost} gold.` :
						`Nothing was worn down, so ${who.name} had nothing to repair.`,
					...await rt.townOutfit( npc )
				].join( " " );
			} );
			return started ?
				ok( `Going to ${npc} to repair; watch for task-done.` ) :
				fail( `Busy with ${rt.task?.name}.` );
		} )
	);

	server.registerTool(
		"sro_restock",
		{
			title: "Supply trip",
			description:
				"Walk to the nearest NPC called `npc` (e.g. Herbalist), buy `quantity` of `item`, and, if a hunt was running, walk back and resume it. Runs in the background; task-done or task-failed reports the result.",
			inputSchema: {
				// A default, not required: a call without it failed validation
				// before the model saw why (playtest, 2026-11-27).
				item: z.string().default( "hp-potion" ).describe(
					'Part of the item name, e.g. "Vigor Recovery Herb"; or "hp-potion" (the default) / "mp-potion" for the cheapest potion of that kind the shop sells'
				),
				quantity: z.number().int().positive().max( 500 ).default( 20 ),
				npc: z.string().default( "Herbalist" )
			}
		},
		guard( ( a: { item: string; quantity: number; npc: string; } ) => {
			const { c, rt } = requireAlive( ctx );
			// A purse that buys not even one: the walk would end in a refused
			// purchase. (An asked-for trip spends all the gold; no reserve.)
			const gold = c.gameplay?.progression?.gold;
			if ( gold !== undefined && Number( gold ) <= 0 ) {
				return fail( "No gold to buy with. Hunt first (monsters drop gold), then restock." );
			}
			const price = rt.supplyPrice( a.item );
			if ( gold !== undefined && price && Number( gold ) < price ) {
				return fail(
					`${gold} gold buys no ${a.item} (${price} gold each). Hunt for gold first, then restock.`
				);
			}
			const started = rt.runTask( `restock ${a.item}`, async () =>
				[
					await restock( c, ctx.nav, a.npc, a.item, a.quantity, TRIP_TIMEOUT_MS ),
					...await rt.townOutfit( a.npc )
				].join( " " ) );
			return started ?
				ok( `Supply trip started: ${a.quantity} x ${a.item} from ${a.npc}. Watch for task-done.` ) :
				fail( `Busy with ${rt.task?.name}.` );
		} )
	);
}
