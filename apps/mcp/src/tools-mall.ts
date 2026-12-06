/*
===========================================================================

tools-mall.ts - the Item Mall: look, and buy with silk

Owner decisions, 2026-11-27: every account starts with 100,000 silk so
the AI can buy what helps (a pick-up pet first of all); the AI does not
enhance items unless the player asks for it, so the mall's alchemy shop
(magic stones, elixirs, lucky powder) is refused unless the call says
the player asked. The mall opens anywhere; one request at a time.

===========================================================================
*/
import { z } from "zod";
import type { MallOffer, MallState } from "@/engine/contracts/item-mall";
import type { HeadlessClient } from "./client";
import { fail, guard, ok, requireWorld, type Ctx } from "./context";
import { balanceText, mall, offerName, openMall, price, purchase } from "./mall";
import { codenameForRef, text } from "./names";
import { cooperating, cooperatorText } from "./shop-gate";

const LIST_MAX = 30;

function offerSearch( o: MallOffer ): string {
	const codes = o.itemIds.map( id => codenameForRef( id ) ?? "" ).join( " " );
	return `${offerName( o )} ${text( o.name ) ?? ""} ${o.name} ${codes}`.toLowerCase();
}

function tabLabel( m: MallState, o: MallOffer ): string {
	const tab = m.tabs.find( t => t.shop === o.shop && t.tab === o.tab );
	if ( !tab ) return `shop ${o.shop} tab ${o.tab}`;
	const key = tab.label || tab.category;
	return text( key ) ?? key.replace( /^SN_TAB_/, "" ).replace( /_/g, " " ).toLowerCase();
}

/*
================
isAlchemyOffer

The alchemy shop's goods, or anything whose items are enhancement
materials: the AI only buys these when the player asked.
================
*/
export function isAlchemyOffer( m: Pick<MallState, "tabs">, o: MallOffer, codenames: readonly string[] ): boolean {
	const tab = m.tabs.find( t => t.shop === o.shop && t.tab === o.tab );
	if ( tab && /arch?emy|alchemy/i.test( `${tab.category} ${tab.label}` ) ) return true;
	return codenames.some( c => /MAGICSTONE|ATTRSTONE|_ELIXIR|LUCKY|LUCK_POWDER|ALCHEMY|REINFORCE/.test( c ) );
}

function offerLine( m: MallState, o: MallOffer ): string {
	return `#${o.packageId} ${offerName( o )}: ${price( o )} (up to ${o.purchaseLimit} at once) [${tabLabel( m, o )}]`;
}

// Pet summons wear from level 5 (itemdata's ReqLevel of every COS_P scroll
// and flute).
const PET_SUMMON = /_COS_P_(?:[A-Z_]+_SCROLL(?:_SILK)?|FLUTE[A-Z_]*)$/;
const PET_SUMMON_LEVEL = 5;

/*
================
summonsTooEarly

What to say after buying a pet summon the character cannot use yet: a
level-1 character bought one and learned it only from the refused summon
(playtest, 2026-11-29).
================
*/
export function summonsTooEarly( codenames: readonly string[], level: number ): string | undefined {
	if ( level >= PET_SUMMON_LEVEL || !codenames.some( n => PET_SUMMON.test( n ) ) ) return undefined;
	return `A pet can be summoned from level ${PET_SUMMON_LEVEL}: keep it and use sro_pet action=summon then.`;
}

export function registerMallTools( ctx: Ctx ) {
	const { server } = ctx;

	server.registerTool(
		"sro_mall",
		{
			title: "Item Mall",
			description:
				"The Item Mall (bought with silk, opens anywhere). action=list: offers, filtered by search text. action=pets: the pet shelves (pick-up pets loot for you; buy one, then sro_pet action=summon). action=buy: buy an offer by package id or name. action=balance: your silk. Enhancement goods (magic stones, elixirs, lucky powder) are bought only when the player asked for enhancing: pass player_asked_alchemy=true then.",
			inputSchema: {
				action: z.enum( [ "list", "pets", "buy", "balance" ] ).default( "list" ),
				search: z.string().max( 60 ).optional().describe( "list: part of a name or codename" ),
				offer: z.union( [ z.number().int(), z.string() ] ).optional().describe(
					"buy: package id (#n from the list) or name"
				),
				quantity: z.number().int().min( 1 ).max( 50 ).default( 1 ),
				player_asked_alchemy: z.boolean().default( false ).describe(
					"buy: true only when the player explicitly asked to enhance items"
				)
			}
		},
		guard( async ( a: {
			action: "list" | "pets" | "buy" | "balance";
			search?: string;
			offer?: number | string;
			quantity: number;
			player_asked_alchemy: boolean;
		} ) => {
			const { c } = requireWorld( ctx );
			// A co-operator's mall answers the window it follows (shop-gate.ts).
			if ( cooperating( c ) ) return fail( cooperatorText( c ) );
			const m = await openMall( c );
			if ( a.action === "balance" ) return ok( balanceText( m ) );
			if ( a.action === "list" || a.action === "pets" ) {
				const wanted = a.search?.toLowerCase();
				const rows = m.offers.filter( o => {
					if ( a.action === "pets" ) {
						return /pet|cos_p|cos_c|horse|cart/i.test( `${tabLabel( m, o )} ${offerSearch( o )}` );
					}
					return !wanted || offerSearch( o ).includes( wanted ) ||
						tabLabel( m, o ).toLowerCase().includes( wanted );
				} );
				if ( !rows.length ) return ok( `${balanceText( m )}. No offer matches.` );
				const lines = rows.slice( 0, LIST_MAX ).map( o => offerLine( m, o ) );
				if ( rows.length > LIST_MAX ) {
					lines.push( `... and ${rows.length - LIST_MAX} more: narrow the search.` );
				}
				return ok( `${balanceText( m )}.\n${lines.join( "\n" )}` );
			}
			// buy
			if ( a.offer === undefined ) return fail( "Name the offer: its #package id or part of its name." );
			const byId = typeof a.offer === "number" || /^#?\d+$/.test( String( a.offer ) ) ?
				Number( String( a.offer ).replace( "#", "" ) ) :
				undefined;
			const matches = byId !== undefined ?
				m.offers.filter( o => o.packageId === byId ) :
				m.offers.filter( o => offerSearch( o ).includes( String( a.offer ).toLowerCase() ) );
			if ( !matches.length ) {
				return fail( `No offer matches "${a.offer}". sro_mall action=list search=... shows them.` );
			}
			if ( matches.length > 1 ) {
				return fail(
					`"${a.offer}" matches ${matches.length} offers; pick one by #id:\n${
						matches.slice( 0, 10 ).map( o => offerLine( m, o ) ).join( "\n" )
					}`
				);
			}
			const o = matches[0];
			const codenames = o.itemIds.map( id => codenameForRef( id ) ?? "" );
			if ( isAlchemyOffer( m, o, codenames ) && !a.player_asked_alchemy ) {
				return fail(
					`${
						offerName( o )
					} is an enhancement good. The AI enhances nothing unless the player asks; if they did, buy with player_asked_alchemy=true.`
				);
			}
			const bought = await purchase( c, m, o, a.quantity );
			const early = summonsTooEarly( codenames, c.gameplay?.progression?.level ?? 0 );
			return ok(
				early ?
					`${bought}
${early}` :
					bought
			);
		} )
	);
}
