/*
===========================================================================

tools-travel.ts - storage and teleports

sro_storage opens a Storage-keeper's room and moves items and gold the
way the storage window does (storage-open, storage-move, npc-close).
sro_teleport lists where the nearby gates, ferries and soldiers go
(teleports.ts) and travels: walk to the source, select it, travel-gate,
then wait for the world to come back at the destination.

===========================================================================
*/
import { z } from "zod";
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { BAG_FIRST_SLOT } from "./actions";
import { itemLabel, outgrownStored } from "./outfit";
import { savedBuild } from "./growth";
import type { HeadlessClient } from "./client";
import { openStorage, storage, storageMove, type StorageView, TOOL_WALK_MS } from "./storage";
import { fail, fmtPoint, guard, ok, requireAlive, requireWorld, type Ctx, pauseHunt } from "./context";
import { distance } from "./geo";
import { itemSearch, nameForCodename, namesLoaded } from "./names";
import { pointName, takeLink } from "./travel";
import { linksFrom, loadTeleports, type TeleportData, type TeleportLink, type TeleportPoint } from "./teleports";

const NEAR_SOURCES = 400;
// action=go looks this far for a point that goes there, and walks to it:
// from 500 units out of Donwhang its gate was "not near" (playtest,
// 2026-11-30).
const GO_SOURCES = 1500;
// Town names players use, by the town code in the points' codenames
// (GATE_CH Jangan, GATE_WC Donwhang, GATE_KT Hotan, GATE_EU Constantinople,
// GATE_CA Samarkand): "Donwhang" found nothing (playtest, 2026-11-30).
const TOWN_CODES: Readonly<Record<string, string>> = {
	jangan: "_CH_",
	changan: "_CH_",
	donwhang: "_WC_",
	dunhuang: "_WC_",
	hotan: "_KT_",
	khotan: "_KT_",
	constantinople: "_EU_",
	samarkand: "_CA_",
	// The Thieves' Den (GATE_TD; "Thief Town", "Làng Đạo Tặc" by name).
	den: "_TD_",
	thiefden: "_TD_",
	banditden: "_TD_"
};

// Lower case without the Vietnamese marks: "Don Hoang" finds "Đôn Hoàng".
function folded( text: string ): string {
	return text.normalize( "NFD" ).replace( /\p{M}/gu, "" ).replace( /đ/gi, "d" ).toLowerCase();
}

/*
================
goesTo

Whether a destination point answers what was asked: a number is only the
#id the list shows, never part of a name (to=2 went to a gate whose
codename held a 2, playtest 2026-11-30); words match its name with or
without marks, its codename, or a town's English name.
================
*/
export function goesTo(
	asked: string,
	point: { readonly id: number; readonly name: string; readonly codename: string; }
) {
	const wanted = asked.replace( "#", "" ).trim().toLowerCase();
	if ( /^\d+$/.test( wanted ) ) return String( point.id ) === wanted;
	const town = TOWN_CODES[folded( wanted ).replace( /\s+/g, "" )];
	return folded( point.name ).includes( folded( wanted ) ) || point.codename.toLowerCase().includes( wanted ) ||
		(!!town && `${point.codename}_`.includes( town ));
}
const WALK_BUDGET_MS = 30000;
// A running errand's walk ends at its next leg, within this.
const TASK_END_MS = 10000;

function itemName( i: InventoryItem ): string {
	return i.codename ? nameForCodename( i.codename ) : i.name ?? `item ${i.refObjId}`;
}

// ============================================================================
// storage

function storageText( s: StorageView ): string {
	const items = s.items.map( i => `${i.slot}: ${itemName( i )}${i.quantity > 1 ? ` x${i.quantity}` : ""}` );
	return `Storage ${s.items.length}/${s.capacity}, gold ${s.gold}.${items.length ? `\n${items.join( "\n" )}` : ""}`;
}

// ============================================================================
// teleports

function linkText( data: TeleportData, l: TeleportLink ): string {
	const target = data.points.get( l.target )!;
	const capped = l.maxLevel && l.maxLevel < 999 ? l.maxLevel : undefined;
	const level = (l.minLevel ?? 1) > 1 || capped ? ` [level ${l.minLevel ?? 1}${capped ? `-${capped}` : "+"}]` : "";
	return `#${l.target} ${pointName( target )}: ${l.fee ? `${l.fee} gold` : "free"}${level}${
		l.noTransport ? " (no transport animal)" : ""
	}`;
}

function nearSources(
	c: HeadlessClient,
	data: TeleportData,
	within = NEAR_SOURCES
): { point: TeleportPoint; far: number; links: TeleportLink[]; }[] {
	const here = c.localPosition()?.point;
	if ( !here ) return [];
	return [ ...data.points.values() ]
		.map( point => ({ point, far: distance( here, point.arrival ), links: linksFrom( data, point.id ) }) )
		.filter( s => s.links.length && s.far <= within )
		.sort( ( a, b ) => a.far - b.far );
}

export function registerTravelTools( ctx: Ctx ) {
	const { server } = ctx;

	server.registerTool(
		"sro_storage",
		{
			title: "Storage",
			description:
				"The account's storage at the nearest Storage-keeper (walks there). action=list (default): what is stored, and which stored seal gear is outgrown. action=clean: take the outgrown gear out, sell it at the smith and store what the bag holds (a background task; elixirs and gear for later levels stay). action=deposit item=<slot or name>: put a bag item (the whole stack) in storage (a small fee for some goods). action=withdraw item=<storage slot or name>: take it back. action=gold_in / gold_out amount=<n>.",
			inputSchema: {
				action: z.enum( [ "list", "clean", "deposit", "withdraw", "gold_in", "gold_out" ] ).default( "list" ),
				item: z.union( [ z.number().int(), z.string() ] ).optional(),
				amount: z.number().int().positive().optional()
			}
		},
		guard(
			async (
				a: {
					action: "list" | "clean" | "deposit" | "withdraw" | "gold_in" | "gold_out";
					item?: number | string;
					amount?: number;
				}
			) => {
				const { c, rt } = requireWorld( ctx );
				if ( a.action === "clean" ) {
					return rt.runTask( "clear the storage", () => rt.cleanStorage() ) ?
						ok( "Selling the outgrown gear in the storage; watch for task-done." ) :
						fail( `Busy with ${rt.task?.name}.` );
				}
				pauseHunt( rt );
				let s = await openStorage( c, ctx.nav, undefined, TOOL_WALK_MS );
				rt.rememberStorage();
				const g = () => c.gameplay!;
				const pick = ( pool: readonly InventoryItem[] ) =>
					typeof a.item === "number" ?
						pool.find( i => i.slot === a.item ) :
						a.item ?
						pool.find( i => itemSearch( i.codename ).includes( String( a.item ).toLowerCase() ) ) :
						undefined;
				if ( a.action === "list" ) {
					const old = outgrownStored( c, savedBuild( ctx.store, rt.character ) );
					return ok(
						old.length ?
							`${storageText( s )}\nOutgrown gear (action=clean sells it): ${
								old.map( itemLabel ).join( ", " )
							}` :
							storageText( s )
					);
				}
				if ( a.action === "gold_in" || a.action === "gold_out" ) {
					if ( !a.amount ) return fail( "Give the amount of gold." );
					const before = s.gold;
					const refused = await storageMove( c, {
						type: a.action === "gold_in" ? 0x0c : 0x0b,
						source: 0,
						destination: 0,
						quantity: 0,
						gold: a.amount
					}, () => storage( c )?.gold !== before );
					if ( refused ) return fail( `Gold move refused: ${refused}.` );
					return ok( storageText( storage( c )! ) );
				}
				if ( a.action === "deposit" ) {
					const item = pick( (g().inventory ?? []).filter( i => i.slot >= BAG_FIRST_SLOT ) );
					if ( !item ) return fail( `No bag item matches ${a.item ?? "(nothing given)"}.` );
					const used = new Set( s.items.map( i => i.slot ) );
					let destination = 0;
					while ( destination < s.capacity && used.has( destination ) ) destination++;
					if ( destination >= s.capacity ) return fail( "The storage is full." );
					const refused = await storageMove( c, {
						type: 0x02,
						source: item.slot,
						destination,
						quantity: 0,
						gold: 0
					}, () => !(g().inventory ?? []).some( i => i.slot === item.slot && i.refObjId === item.refObjId ) );
					if ( refused ) return fail( `${itemName( item )} was not stored: ${refused}.` );
					s = storage( c )!;
					return ok( `Stored ${itemName( item )}.\n${storageText( s )}` );
				}
				const item = pick( s.items );
				if ( !item ) return fail( `No stored item matches ${a.item ?? "(nothing given)"}.` );
				const taken = new Set( (g().inventory ?? []).map( i => i.slot ) );
				let destination = BAG_FIRST_SLOT;
				while ( destination < (g().inventorySlotCount ?? 0) && taken.has( destination ) ) destination++;
				if ( destination >= (g().inventorySlotCount ?? 0) ) return fail( "The bag is full." );
				const refused = await storageMove(
					c,
					{ type: 0x03, source: item.slot, destination, quantity: 0, gold: 0 },
					() => !(storage( c )?.items ?? []).some( i => i.slot === item.slot && i.refObjId === item.refObjId )
				);
				if ( refused ) return fail( `${itemName( item )} was not taken out: ${refused}.` );
				return ok( `Took out ${itemName( item )}.\n${storageText( storage( c )! )}` );
			}
		)
	);

	server.registerTool(
		"sro_teleport",
		{
			title: "Teleport",
			description:
				"Town gates, ferries and soldiers that move you across the map for a fee. action=list (default): the teleport points near you and where each goes. action=go to=<#id or part of the destination's name>: walk to the nearest point that goes there and travel (call again if the walk takes longer than one call). A summoned transport animal blocks town gates.",
			inputSchema: {
				action: z.enum( [ "list", "go" ] ).default( "list" ),
				to: z.union( [ z.number().int(), z.string() ] ).optional()
			}
		},
		guard( async ( a: { action: "list" | "go"; to?: number | string; } ) => {
			const { c } = requireAlive( ctx );
			const data = loadTeleports( namesLoaded() );
			if ( !data.points.size ) return fail( "The teleport tables were not found in the game data." );
			const sources = nearSources( c, data, a.action === "go" ? GO_SOURCES : NEAR_SOURCES );
			if ( a.action === "list" ) {
				if ( !sources.length ) {
					return ok( `No teleport point within ${NEAR_SOURCES} units. Walk to a town gate or a ferry.` );
				}
				return ok(
					sources.map( s =>
						`${pointName( s.point )} (${s.point.codename}) at ${fmtPoint( s.point.arrival )}, ${
							Math.round( s.far )
						} units away:\n${s.links.map( l => `  ${linkText( data, l )}` ).join( "\n" )}`
					).join( "\n" )
				);
			}
			if ( a.to === undefined ) return fail( "Name the destination (#id or name)." );
			const match = ( l: TeleportLink ) => {
				const t = data.points.get( l.target )!;
				return goesTo( String( a.to ), { id: l.target, name: pointName( t ), codename: t.codename } );
			};
			const choice = sources.flatMap( s => s.links.filter( match ).map( l => ({ s, l }) ) )[0];
			if ( !choice ) return fail( `No teleport point near you goes to "${a.to}". sro_teleport lists them.` );
			const { s, l } = choice;
			const level = c.gameplay?.progression?.level ?? 0;
			if ( l.minLevel && level < l.minLevel || l.maxLevel && level > l.maxLevel ) {
				return fail( `${linkText( data, l )} is outside your level.` );
			}
			if ( Number( c.gameplay?.progression?.gold ?? 0 ) < l.fee ) {
				return fail( `Not enough gold for ${linkText( data, l )}.` );
			}
			const target = data.points.get( l.target )!;
			// The runtime's own walk (to a hunting area) went on beside this one:
			// two walkers clicking in turn held a character a few units from
			// Jangan's west gate for minutes (playtest, 2026-11-30). Asked to
			// travel, it stops; the hunt comes back only once the character
			// stands idle (runtime-watchdog.ts, WALKED_ACT_MS).
			const { rt } = requireWorld( ctx );
			rt.stopHunt( "asked to walk" );
			if ( rt.task ) {
				rt.cancelTask( "asked to travel" );
				await rt.settleCancelled( TASK_END_MS );
				if ( rt.task ) return fail( `Busy with ${rt.task.name}; it stops at its next step: call again.` );
			}
			const taken = await takeLink( c, ctx.nav, { link: l, from: s.point, to: target }, WALK_BUDGET_MS );
			if ( taken.arrived ) {
				return ok( `Arrived at ${pointName( target )} ${fmtPoint( c.localPosition()!.point )}.` );
			}
			if ( taken.walking ) return ok( `On the way: ${taken.why}; call again to continue.` );
			if ( c.travelState().settled ) return fail( `${taken.why}.` );
			return ok( `Travelling to ${pointName( target )}; sro_wait until the world is back.` );
		} )
	);
}
