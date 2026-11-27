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
import { BAG_FIRST_SLOT, closeNpc, goToNpc } from "./actions";
import type { HeadlessClient } from "./client";
import { fail, fmtPoint, guard, ok, requireAlive, requireWorld, type Ctx } from "./context";
import { distance } from "./geo";
import { itemSearch, nameForCodename, namesLoaded, text } from "./names";
import { walkTo } from "./nav";
import { linksFrom, loadTeleports, type TeleportData, type TeleportLink, type TeleportPoint } from "./teleports";

const OPEN_WAIT_MS = 6000;
const MOVE_WAIT_MS = 8000;
const NEAR_SOURCES = 400;
const GATE_REACH = 40;
const WALK_BUDGET_MS = 30000;
const TRAVEL_START_MS = 10000;
const TRAVEL_DONE_MS = 25000;
const CAPABILITY_TELEPORT = 0x80, CAPABILITY_STORAGE = 0x4;

interface StorageView {
	readonly npc: number;
	readonly phase: string;
	readonly capacity: number;
	readonly gold: string;
	readonly items: readonly InventoryItem[];
	readonly guild?: boolean;
}

function storage( c: HeadlessClient ): StorageView | undefined {
	return (c.gameplay?.storage as StorageView | null | undefined) ?? undefined;
}

function lastNotice( c: HeadlessClient, from: number ): string {
	const notices = (c.gameplay?.notices ?? []).slice( from ) as unknown as Record<string, unknown>[];
	const words = notices.map( n => {
		const key = typeof n.key === "string" ? n.key : "";
		return (typeof n.text === "string" && n.text) || (key && (text( key ) ?? key)) || "";
	} ).filter( Boolean );
	return words.at( -1 ) ?? "";
}

function itemName( i: InventoryItem ): string {
	return i.codename ? nameForCodename( i.codename ) : i.name ?? `item ${i.refObjId}`;
}

// ============================================================================
// storage

async function openStorage( ctx: Ctx, c: HeadlessClient ): Promise<StorageView> {
	const open = storage( c );
	if ( open?.phase === "open" && !open.guild ) return open;
	const { npc } = await goToNpc( c, ctx.nav, { name: "warehouse" } );
	if ( !((c.gameplay?.targetCapabilities ?? 0) & CAPABILITY_STORAGE) ) {
		throw new Error( `${npc.name} keeps no storage.` );
	}
	const notices = c.gameplay?.notices?.length ?? 0;
	c.command( { kind: "storage-open", gid: npc.gid } );
	await c.sleepUntil(
		() => storage( c )?.phase === "open" || (c.gameplay?.notices?.length ?? 0) > notices,
		OPEN_WAIT_MS
	);
	const s = storage( c );
	if ( s?.phase !== "open" ) {
		throw new Error(
			`The storage did not open${lastNotice( c, notices ) ? `: ${lastNotice( c, notices )}` : ""}.`
		);
	}
	return s;
}

async function storageMove(
	c: HeadlessClient,
	move: { type: number; source: number; destination: number; quantity: number; gold: number; },
	changed: () => boolean
): Promise<string | undefined> {
	await c.sleepUntil( () => !c.gameplay?.inventoryPending, 3000 );
	const errorBefore = c.gameplay?.error, notices = c.gameplay?.notices?.length ?? 0;
	c.command( { kind: "storage-move", move } );
	await c.sleepUntil(
		() => !c.gameplay?.inventoryPending && (changed() || c.gameplay?.error !== errorBefore),
		MOVE_WAIT_MS
	);
	if ( changed() ) return undefined;
	return lastNotice( c, notices ) || (c.gameplay?.error !== errorBefore ? String( c.gameplay?.error ) : "no answer");
}

function storageText( s: StorageView ): string {
	const items = s.items.map( i => `${i.slot}: ${itemName( i )}${i.quantity > 1 ? ` x${i.quantity}` : ""}` );
	return `Storage ${s.items.length}/${s.capacity}, gold ${s.gold}.${items.length ? `\n${items.join( "\n" )}` : ""}`;
}

// ============================================================================
// teleports

function pointName( p: TeleportPoint ): string {
	return text( p.zoneSymbol ) ?? p.codename;
}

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
	data: TeleportData
): { point: TeleportPoint; far: number; links: TeleportLink[]; }[] {
	const here = c.localPosition()?.point;
	if ( !here ) return [];
	return [ ...data.points.values() ]
		.map( point => ({ point, far: distance( here, point.arrival ), links: linksFrom( data, point.id ) }) )
		.filter( s => s.links.length && s.far <= NEAR_SOURCES )
		.sort( ( a, b ) => a.far - b.far );
}

export function registerTravelTools( ctx: Ctx ) {
	const { server } = ctx;

	server.registerTool(
		"sro_storage",
		{
			title: "Storage",
			description:
				"The account's storage at the nearest Storage-keeper (walks there). action=list (default): what is stored. action=deposit item=<slot or name>: put a bag item (the whole stack) in storage (a small fee for some goods). action=withdraw item=<storage slot or name>: take it back. action=gold_in / gold_out amount=<n>.",
			inputSchema: {
				action: z.enum( [ "list", "deposit", "withdraw", "gold_in", "gold_out" ] ).default( "list" ),
				item: z.union( [ z.number().int(), z.string() ] ).optional(),
				amount: z.number().int().positive().optional()
			}
		},
		guard(
			async (
				a: {
					action: "list" | "deposit" | "withdraw" | "gold_in" | "gold_out";
					item?: number | string;
					amount?: number;
				}
			) => {
				const { c } = requireWorld( ctx );
				let s = await openStorage( ctx, c );
				const g = () => c.gameplay!;
				const pick = ( pool: readonly InventoryItem[] ) =>
					typeof a.item === "number" ?
						pool.find( i => i.slot === a.item ) :
						a.item ?
						pool.find( i => itemSearch( i.codename ).includes( String( a.item ).toLowerCase() ) ) :
						undefined;
				if ( a.action === "list" ) return ok( storageText( s ) );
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
			const sources = nearSources( c, data );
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
			const wanted = String( a.to ).replace( "#", "" ).toLowerCase();
			const match = ( l: TeleportLink ) => {
				const t = data.points.get( l.target )!;
				return String( l.target ) === wanted || pointName( t ).toLowerCase().includes( wanted ) ||
					t.codename.toLowerCase().includes( wanted );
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
			closeNpc( c );
			const here = c.localPosition()?.point;
			if ( here && distance( here, s.point.arrival ) > GATE_REACH ) {
				const walked = await walkTo( c, ctx.nav, s.point.arrival, WALK_BUDGET_MS );
				if ( !walked.arrived && distance( walked.at, s.point.arrival ) > GATE_REACH ) {
					return ok(
						`Walking to ${pointName( s.point )}: stopped at ${
							fmtPoint( walked.at )
						}; call again to continue.`
					);
				}
			}
			const gate = c.tracked().find( e => e.raw.refObjId === s.point.ref );
			if ( !gate ) return fail( `${pointName( s.point )} is not in sight from here.` );
			c.command( { kind: "select", gid: gate.gid } );
			await c.sleepUntil(
				() =>
					c.gameplay?.target === gate.gid && !c.gameplay?.targetPending &&
					c.gameplay?.targetCapabilities !== undefined,
				5000
			);
			if ( !((c.gameplay?.targetCapabilities ?? 0) & CAPABILITY_TELEPORT) ) {
				return fail(
					`${
						pointName( s.point )
					} offers no teleport on this shard right now (the server holds no live link for it).`
				);
			}
			const travel = c.travelState().revision, notices = c.gameplay?.notices?.length ?? 0;
			c.command( {
				kind: "travel-gate",
				gid: gate.gid,
				type: 2,
				target: l.target,
				...(l.minLevel ? { minLevel: l.minLevel } : {})
			} );
			const started = await c.sleepUntil(
				() => c.travelState().revision !== travel || (c.gameplay?.notices?.length ?? 0) > notices,
				TRAVEL_START_MS
			);
			if ( c.travelState().revision === travel ) {
				const why = lastNotice( c, notices );
				return fail(
					`The teleport was refused${
						why ? `: ${why}` : started ? "" : " (no answer: the link may not be live)"
					}.`
				);
			}
			const target = data.points.get( l.target )!;
			const arrived = await c.sleepUntil( () => {
				const at = c.localPosition()?.point;
				return c.inWorld() && c.travelState().settled && !!at && distance( at, target.arrival ) < 60;
			}, TRAVEL_DONE_MS );
			return arrived ?
				ok( `Arrived at ${pointName( target )} ${fmtPoint( c.localPosition()!.point )}.` ) :
				ok( `Travelling to ${pointName( target )}; sro_wait until the world is back.` );
		} )
	);
}
