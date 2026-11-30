/*
===========================================================================

storage.ts - the account storage at the Storage-keeper

Opening the room and moving items the way the storage window does
(storage-open, storage-move). sro_storage (tools-travel.ts) and the full
bag's town trip (runtime.ts) both use it.

===========================================================================
*/
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { goToNpc } from "./actions";
import type { HeadlessClient } from "./client";
import { text } from "./names";
import type { NavQuery } from "./nav";
import { noticeMark, noticesSince } from "./notices";

// An errand's walk to the Storage-keeper, and a tool call's: a tool answers
// within 50 s.
const ERRAND_WALK_MS = 4 * 60000;
export const TOOL_WALK_MS = 40000;
const OPEN_WAIT_MS = 6000;
const MOVE_WAIT_MS = 8000;
const CAPABILITY_STORAGE = 0x4;
// The storage-move type that puts a bag item into a storage slot.
const MOVE_DEPOSIT = 0x02;

export interface StorageView {
	readonly npc: number;
	readonly phase: string;
	readonly capacity: number;
	readonly gold: string;
	readonly items: readonly InventoryItem[];
	readonly guild?: boolean;
}

export function storage( c: HeadlessClient ): StorageView | undefined {
	return (c.gameplay?.storage as StorageView | null | undefined) ?? undefined;
}

export function lastNotice( c: HeadlessClient, from: number ): string {
	const notices = noticesSince( c, from ) as unknown as Record<string, unknown>[];
	const words = notices.map( n => {
		const key = typeof n.key === "string" ? n.key : "";
		return (typeof n.text === "string" && n.text) || (key && (text( key ) ?? key)) || "";
	} ).filter( Boolean );
	return words.at( -1 ) ?? "";
}

/*
================
openStorage

The account storage, open: at once when it already is, else after the walk
to the Storage-keeper, of at most walkMs. An errand gets the whole walk: at
45 s the way from a field through a town gate ran out of time and read as a
walk stuck at the gate (nav trace, 2026-11-30: both "stalls" came 45.0 s
after their walk began). A tool answering its caller passes less.
================
*/
export async function openStorage(
	c: HeadlessClient,
	nav: NavQuery | null,
	abort?: () => boolean,
	walkMs = ERRAND_WALK_MS
): Promise<StorageView> {
	const open = storage( c );
	if ( open?.phase === "open" && !open.guild ) return open;
	const { npc } = await goToNpc( c, nav, { name: "warehouse" }, walkMs, abort );
	if ( !((c.gameplay?.targetCapabilities ?? 0) & CAPABILITY_STORAGE) ) {
		throw new Error( `${npc.name} keeps no storage.` );
	}
	const notices = noticeMark( c );
	c.command( { kind: "storage-open", gid: npc.gid } );
	await c.sleepUntil(
		() => storage( c )?.phase === "open" || noticeMark( c ) > notices,
		OPEN_WAIT_MS
	);
	const s = storage( c );
	if ( s?.phase !== "open" ) {
		const why = lastNotice( c, notices );
		throw new Error( `The storage did not open${why ? `: ${why}` : ""}.` );
	}
	return s;
}

// One storage move, then the server's answer. Undefined when it happened.
export async function storageMove(
	c: HeadlessClient,
	move: { type: number; source: number; destination: number; quantity: number; gold: number; },
	changed: () => boolean
): Promise<string | undefined> {
	await c.sleepUntil( () => !c.gameplay?.inventoryPending, 3000 );
	const errorBefore = c.gameplay?.error, notices = noticeMark( c );
	c.command( { kind: "storage-move", move } );
	await c.sleepUntil(
		() => !c.gameplay?.inventoryPending && (changed() || c.gameplay?.error !== errorBefore),
		MOVE_WAIT_MS
	);
	if ( changed() ) return undefined;
	return lastNotice( c, notices ) || (c.gameplay?.error !== errorBefore ? String( c.gameplay?.error ) : "no answer");
}

/*
================
depositItem

Put a whole bag stack into the first free storage slot. Undefined when
stored, else why not.
================
*/
export async function depositItem( c: HeadlessClient, item: InventoryItem ): Promise<string | undefined> {
	const s = storage( c );
	if ( s?.phase !== "open" ) return "the storage is not open";
	const used = new Set( s.items.map( i => i.slot ) );
	let destination = 0;
	while ( destination < s.capacity && used.has( destination ) ) destination++;
	if ( destination >= s.capacity ) return "the storage is full";
	return storageMove(
		c,
		{ type: MOVE_DEPOSIT, source: item.slot, destination, quantity: 0, gold: 0 },
		() => !(c.gameplay?.inventory ?? []).some( i => i.slot === item.slot && i.refObjId === item.refObjId )
	);
}
