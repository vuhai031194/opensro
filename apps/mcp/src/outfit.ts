/*
===========================================================================

outfit.ts - the character's gear in play: wear, sell, buy, unload the pet

Wear what beats the worn gear, from the bag or the pick-up pet's bag;
sell gear that is neither worn nor worth keeping; buy a shop's upgrades
the purse allows; bring the potions, arrows and scrolls the pet picked
up into the bag, where the supply logic counts them. Every judgement is
the client's own: its wear rules (item-equipment-overlay), its tooltip
numbers and the build's weapon kinds (gear.ts findUpgrades). sro_equip
and sro_guide topic=gear use the same helpers (tools-gear.ts); the hunt
runs them by itself (runtime.ts outfitTick and its town errands).

The owner's report this answers (2026-11-27): a level-10 archer still
wore its starter bow with a better one in the bag, the pet's bag full of
wearable gear, and 100k gold unspent.

===========================================================================
*/
import type { CosRecord, InventoryItem } from "@/engine/contracts/gameplay";
import { equipmentSocket, itemActivation } from "@/engine/foundation/gameplay/item-activation";
import { equippedWeaponKind } from "@/engine/foundation/gameplay/press-admission";
import { itemEquipmentOverlay } from "@/engine/foundation/ui/item-equipment-overlay";
import { BAG_FIRST_SLOT, buy, freeBagSlots, POTION_KINDS, sell } from "./actions";
import type { HeadlessClient } from "./client";
import {
	BUILD_WEAPONS,
	degreeOf,
	findUpgrades,
	gearScore,
	shieldFits,
	type StatStyleLike,
	type Upgrade,
	WEAPON_KINDS,
	weaponKind
} from "./gear";
import type { SavedBuild } from "./guide";
import { codenameForRef, masteryName, nameForCodename, nameForRef, priceForCodename, text } from "./names";
import { AMMO_CODENAMES, type LootContext, lootJunk, storeInWarehouse } from "./loot";
import { ownPets } from "./pets";
import { depositItem } from "./storage";
import { parseRefusal } from "./refusals";

const MOVE_WAIT_MS = 5000;
const SALE_WAIT_MS = 5000;
// Rounds of "wear the best upgrade, look again": one per socket at most.
const WEAR_ROUNDS = 13;
// Body armour classes (typeFlags bits 7-10): clothes 1/9, light 2/10, heavy 3/11.
const BODY_CLASSES: ReadonlySet<number> = new Set( [ 1, 2, 3, 9, 10, 11 ] );
// The order a shop's upgrades are bought in (owner, 2026-11-27): the weapon,
// then chest and legs, then the rest of the armour, the shield, jewellery.
const BUY_ORDER = [ 6, 1, 4, 0, 2, 3, 5, 7, 9, 10, 11, 12 ];
// What the pet's bag hands over to the character's bag: recovery potions
// and cures, arrows and bolts, every scroll (return, damage, resurrection,
// speed). Moved only while the bag keeps PET_UNLOAD_FREE slots for drops.
const PET_SUPPLIES = /(_CURE_|ITEM_ETC_AMMO_(ARROW|BOLT)|ITEM_MALL_(QUIVER|BOLT)|SCROLL)/;
const PET_UNLOAD_FREE = 2;
// Refusals that no level or gold changes (refusals.ts: 0x16 the other
// gender, 0x2f the other race): the item's row is never bought or worn
// again in this process, which plays one character (noteRefusal).
const FOR_GOOD_REFUSALS: ReadonlySet<number> = new Set( [ 0x16, 0x2f ] );
// Body armour classes by their low bits (1 clothes, 2 light, 3 heavy), as
// loot.ts names them.
const ARMOUR_NAMES: Readonly<Record<number, string>> = { 1: "clothes", 2: "light", 3: "heavy" };
const CLOTHES_CLASS = 1;
const WEAPON_SOCKET = 6;
const refusedForGood = new Set<number>();

// ============================================================================
// reading items

export function itemLabel( item: InventoryItem ): string {
	const name = item.codename ? nameForCodename( item.codename ) : nameForRef( item.refObjId, item.name ?? "" );
	const degree = degreeOf( item );
	const kind = weaponKind( item );
	return `${name}${item.plus ? ` +${item.plus}` : ""}${degree ? ` (D${degree}` : ""}${
		kind !== undefined && WEAPON_KINDS[kind] ? `${degree ? ", " : " ("}${WEAPON_KINDS[kind]}` : ""
	}${degree || kind !== undefined ? ")" : ""}`;
}

export function canWear( c: HeadlessClient ): ( item: InventoryItem ) => boolean {
	const g = c.gameplay;
	const progression = g?.progression ?? { masteries: [] };
	const identity = { country: g?.guide?.country, sex: g?.localSex };
	return item => itemEquipmentOverlay( item, progression, identity, g?.inventory ?? [] ) !== "icon_disable";
}

/*
================
wearNeeds

What an item asks that the character lacks, read from the item's own
requirement rows the way the client greys its icon (item-equipment-
overlay): the game's refusal names no level or mastery (playtest,
2026-11-27: a D2 spear at level 7). Empty when nothing is known.
================
*/
export function wearNeeds( c: HeadlessClient, item: InventoryItem ): string[] {
	const f = item.tooltip?.fields as Record<string, number | undefined> | undefined;
	if ( !f ) return [];
	const p = c.gameplay?.progression;
	const needs: string[] = [];
	for ( let i = 1; i <= 4; i++ ) {
		const type = f[`reqLevelType${i}`] ?? 0, required = f[`requiredLevel${i === 1 ? "" : i}`] ?? 0;
		if ( !type || !required ) continue;
		if ( type === 1 ) {
			if ( p?.level !== undefined && p.level < required ) needs.push( `level ${required} (now ${p.level})` );
		} else if ( type > 10 ) {
			// A mastery the character never trained does not count (native rule).
			const have = p?.masteries.find( m => m.id === type )?.level;
			if ( have !== undefined && have < required ) {
				needs.push( `${masteryName( type )} mastery ${required} (now ${have})` );
			}
		}
	}
	const str = p?.stats?.strength, int = p?.stats?.intellect;
	if ( str !== undefined && (f.reqStr ?? 0) > str ) needs.push( `${f.reqStr} STR (now ${str})` );
	if ( int !== undefined && (f.reqInt ?? 0) > int ) needs.push( `${f.reqInt} INT (now ${int})` );
	return needs;
}

function lastRefusal( c: HeadlessClient, before: number ): string {
	const notices = c.gameplay?.notices ?? [];
	const fresh = notices.slice( before ).map( n => {
		const r = n as unknown as Record<string, unknown>;
		const key = typeof r.key === "string" ? r.key : "";
		return (typeof r.text === "string" && r.text) || (key && (text( key ) ?? key)) || "";
	} ).filter( Boolean );
	return fresh.at( -1 ) ?? (c.gameplay?.error ? String( c.gameplay.error ) : "");
}

/*
================
moveAndWait

One inventory move, then wait for the server's answer: the pending flag
clears and the item has left its slot, or a refusal arrives. Undefined
when the move was done, else the reason.
================
*/
export async function moveAndWait(
	c: HeadlessClient,
	source: number,
	destination?: number
): Promise<string | undefined> {
	const g = c.gameplay;
	if ( !g ) return "The inventory is not known yet.";
	if ( g.inventoryPending ) return "Another item move is still pending; try again in a moment.";
	const command = destination !== undefined ?
		{ kind: "inventory-move" as const, source, destination, quantity: 0, activation: true } :
		itemActivation( source, g.inventory ?? [], g.inventorySlotCount, g.inventoryPending );
	if ( !command || command.kind !== "inventory-move" ) {
		return source < BAG_FIRST_SLOT ? "No free bag slot to take it off into." : "That item is not equipment.";
	}
	const before = g.inventory?.find( i => i.slot === source );
	const notices = g.notices?.length ?? 0;
	const errorBefore = g.error;
	c.command( command );
	await c.sleepUntil( () => {
		const now = c.gameplay;
		if ( !now || now.inventoryPending ) return false;
		const there = now.inventory?.find( i => i.slot === source );
		return there?.refObjId !== before?.refObjId || (now.notices?.length ?? 0) > notices ||
			now.error !== errorBefore;
	}, MOVE_WAIT_MS );
	const after = c.gameplay?.inventory?.find( i => i.slot === command.destination );
	if ( after?.refObjId === before?.refObjId ) return undefined;
	return lastRefusal( c, notices ) || "The game did not move the item.";
}

export function buildStyle( build: SavedBuild | undefined ): StatStyleLike {
	return build?.stats ?? "str";
}

// ============================================================================
// judging

function bodyClass( item: InventoryItem ): number | undefined {
	const socket = equipmentSocket( item.typeFlags );
	const cls = (item.typeFlags >>> 7) & 15;
	return socket !== null && socket <= 5 && BODY_CLASSES.has( cls ) ? cls : undefined;
}

/*
================
wornClass

The armour class most of the worn body pieces share; undefined with none
worn.
================
*/
function wornClass( worn: readonly InventoryItem[] ): number | undefined {
	const counts = new Map<number, number>();
	for ( const item of worn ) {
		const cls = bodyClass( item );
		if ( cls !== undefined ) counts.set( cls, (counts.get( cls ) ?? 0) + 1 );
	}
	return [ ...counts.entries() ].sort( ( a, b ) => b[1] - a[1] )[0]?.[0];
}

/*
================
fitsBody

Whether a piece can ever go on this character: its codename's gender, and
the game's one mixing rule - clothes never beside light or heavy armour.
Light and heavy mix freely and the stronger piece wins (owner, 2026-11-27:
a light-armour bow kept its level-1 hat, coat and trousers while better
heavy ones sat in the bag). Another gender's piece fits nothing, so it is
sold instead of being kept as a later upgrade.
================
*/
export function fitsBody( worn: readonly InventoryItem[], sex: string | undefined, item: InventoryItem ): boolean {
	const gender = /^ITEM_(?:CH|EU)_([MW])_/.exec( item.codename ?? "" )?.[1];
	if ( gender && sex && gender !== sex ) return false;
	const own = bodyClass( item );
	if ( own === undefined ) return true;
	const kinds = worn.map( bodyClass ).filter( ( c ): c is number => c !== undefined ).map( c => c & 7 );
	if ( !kinds.length ) return true;
	return (own & 7) === CLOTHES_CLASS ? kinds.every( k => k === CLOTHES_CLASS ) : !kinds.includes( CLOTHES_CLASS );
}

function bodySex( c: HeadlessClient ): string | undefined {
	const sex = c.gameplay?.localSex;
	return sex === 1 ? "M" : sex === 0 ? "W" : undefined;
}

export interface Judge {
	readonly worn: InventoryItem[];
	readonly style: StatStyleLike;
	readonly kinds: readonly number[] | undefined;
	// The client's wear rules and what fits the body (fitsBody).
	readonly wearable: ( item: InventoryItem ) => boolean;
	// What fits the body alone: what could be worn later counts as kept.
	readonly fits: ( item: InventoryItem ) => boolean;
}

export function judge( c: HeadlessClient, build: SavedBuild | undefined ): Judge {
	const worn = (c.gameplay?.inventory ?? []).filter( i => i.slot < BAG_FIRST_SLOT );
	const sex = bodySex( c );
	const fits = ( item: InventoryItem ) => fitsBody( worn, sex, item );
	const rules = canWear( c );
	return {
		worn,
		style: buildStyle( build ),
		kinds: build ? BUILD_WEAPONS[build.key] : undefined,
		wearable: item => fits( item ) && rules( item ) && !refusedForGood.has( item.refObjId ),
		fits
	};
}

/*
================
noteRefusal

A wear or a purchase of refObjId refused: one refused for the character
itself (FOR_GOOD_REFUSALS) is never bought or worn again (judge).
================
*/
function noteRefusal( refObjId: number, text: string | undefined ) {
	const r = text ? parseRefusal( text ) : undefined;
	if ( r?.family === "inventory" && FOR_GOOD_REFUSALS.has( r.code ) ) refusedForGood.add( refObjId );
}

/*
================
lootContext

What loot.ts judges a drop by, read from the character now: the worn
weapon's ammunition, the potions held, the race, gender and armour class,
and the build's weapons (the worn weapon's kind without a build).
================
*/
export function lootContext( c: HeadlessClient, build: SavedBuild | undefined ): LootContext {
	const g = c.gameplay, inventory = g?.inventory ?? [];
	const j = judge( c, build );
	const wornWeapon = inventory.find( i => i.slot === WEAPON_SOCKET );
	const wornKind = wornWeapon ? weaponKind( wornWeapon ) : undefined;
	const weapons = j.kinds?.length ? j.kinds : wornKind !== undefined ? [ wornKind ] : undefined;
	const cls = wornClass( j.worn );
	const country = g?.guide?.country;
	return {
		ammo: AMMO_CODENAMES[equippedWeaponKind( inventory )],
		race: country === 0 ? "CH" : country === 1 ? "EU" : undefined,
		sex: bodySex( c ),
		armour: cls === undefined ? undefined : ARMOUR_NAMES[cls & 7],
		weapons,
		shield: shieldFits( wornKind, j.kinds ),
		level: g?.progression?.level ?? 1
	};
}

export interface Candidate {
	readonly upgrade: Upgrade;
	// Set when the item sits in this pick-up pet's bag.
	readonly pet?: CosRecord;
}

/*
================
upgradesNow

What beats the worn gear in the bag and, with pets, in the pick-up pets'
bags: best gain first, one per socket. skip leaves out items already
tried ("pet gid or 0:slot:refObjId").
================
*/
export function upgradesNow(
	c: HeadlessClient,
	build: SavedBuild | undefined,
	pets: boolean,
	skip: ReadonlySet<string> = new Set()
): Candidate[] {
	const j = judge( c, build );
	const from = new Map<InventoryItem, CosRecord | undefined>();
	for ( const item of c.gameplay?.inventory ?? [] ) {
		if ( item.slot >= BAG_FIRST_SLOT && !skip.has( `0:${item.slot}:${item.refObjId}` ) ) {
			from.set( item, undefined );
		}
	}
	if ( pets ) {
		for ( const pet of ownPets( c ) ) {
			for ( const item of pet.inventory ?? [] ) {
				if ( !skip.has( `${pet.gid}:${item.slot}:${item.refObjId}` ) ) from.set( item, pet );
			}
		}
	}
	return findUpgrades( j.worn, [ ...from.keys() ], j.style, j.wearable, j.kinds ).map( upgrade => ({
		upgrade,
		pet: from.get( upgrade.item )
	}) );
}

export function candidateKey( x: Candidate ): string {
	return `${x.pet?.gid ?? 0}:${x.upgrade.item.slot}:${x.upgrade.item.refObjId}`;
}

/*
================
sellable

Gear worth nothing to this character: equipment (no ammunition, no job
suit) that is plain (no blue option, not rare, not plussed, not a mall
or rented row), that the shop pays for, and that would not beat the worn
piece even once the character can wear it. Everything else stays: quest
items, elixirs, stones, potions, scrolls, arrows, pet items. clearOut (a
full bag's town trip, owner 2026-11-27: "đầy thùng đồ thì về thành bán
đồ") sells blue-option gear too: only rare, plussed, mall and rented
pieces and upgrades stay.
================
*/
function sellable( j: Judge, item: InventoryItem, clearOut = false ): boolean {
	const socket = equipmentSocket( item.typeFlags );
	if ( socket === null || socket === 8 ) return false;
	if ( socket === 7 && ((item.typeFlags >>> 5) & 3) === 3 ) return false;
	if ( (item.magic.length && !clearOut) || item.plus > 0 || item.rentExpiresUnixMs !== undefined ) return false;
	const codename = item.codename ?? codenameForRef( item.refObjId ) ?? "";
	if ( !codename || /_RARE|_MALL_|_EVENT/.test( codename ) ) return false;
	if ( !(priceForCodename( codename ) ?? 0) ) return false;
	if ( gearScore( item, j.style ) === undefined ) return false;
	return !findUpgrades( j.worn, [ item ], j.style, j.fits, j.kinds ).length;
}

export interface Junk {
	readonly item: InventoryItem;
	readonly pet?: CosRecord;
}

/*
================
junkNow

What the shop may have: the bag's junk (sellable, otherJunk) and, with
pets, the pick-up pets' bags'. clearOut as in sellable.
================
*/
export function junkNow( c: HeadlessClient, build: SavedBuild | undefined, pets: boolean, clearOut = false ): Junk[] {
	const j = judge( c, build ), ctx = lootContext( c, build );
	const out: Junk[] = (c.gameplay?.inventory ?? [])
		.filter( item => item.slot >= BAG_FIRST_SLOT && (sellable( j, item, clearOut ) || otherJunk( item, ctx )) )
		.map( item => ({ item }) );
	if ( pets ) {
		for ( const pet of ownPets( c ) ) {
			for ( const item of pet.inventory ?? [] ) {
				if ( sellable( j, item, clearOut ) || otherJunk( item, ctx ) ) out.push( { item, pet } );
			}
		}
	}
	return out;
}

/*
================
otherJunk

Junk that is not gear (loot.ts lootJunk): ammunition for another weapon
and alchemy materials; with clearOut (a full bag's trip) also the
materials; the alchemy goes to storage (storeNow). Herbs and cures are
kept (owner, 2026-11-27: herbs are on the pickup list); anything the shop
pays nothing for is kept.
================
*/
function otherJunk( item: InventoryItem, ctx: LootContext ): boolean {
	// Ammunition rides in the shield socket's slot but is no gear.
	const socket = equipmentSocket( item.typeFlags );
	if ( socket !== null && !(socket === 7 && ((item.typeFlags >>> 5) & 3) === 3) ) return false;
	const codename = item.codename ?? codenameForRef( item.refObjId ) ?? "";
	if ( !codename || !(priceForCodename( codename ) ?? 0) ) return false;
	return !!lootJunk( codename, ctx );
}

/*
================
storable

What a full bag's trip puts in the account storage: the alchemy
(storeInWarehouse), and rare or plussed gear that is no upgrade.
================
*/
function storable( j: Judge, item: InventoryItem ): boolean {
	const codename = item.codename ?? codenameForRef( item.refObjId ) ?? "";
	if ( storeInWarehouse( codename ) ) return true;
	const socket = equipmentSocket( item.typeFlags );
	if ( socket === null || socket === 8 || (socket === 7 && ((item.typeFlags >>> 5) & 3) === 3) ) return false;
	if ( item.rentExpiresUnixMs !== undefined || (!item.plus && !/_RARE/.test( codename )) ) return false;
	return !findUpgrades( j.worn, [ item ], j.style, j.fits, j.kinds ).length;
}

/*
================
storeNow

The bag's storable items and the pick-up pets'.
================
*/
export function storeNow( c: HeadlessClient, build: SavedBuild | undefined ): Junk[] {
	const j = judge( c, build );
	const out: Junk[] = (c.gameplay?.inventory ?? [])
		.filter( item => item.slot >= BAG_FIRST_SLOT && storable( j, item ) )
		.map( item => ({ item }) );
	for ( const pet of ownPets( c ) ) {
		for ( const item of pet.inventory ?? [] ) {
			if ( storable( j, item ) ) out.push( { item, pet } );
		}
	}
	return out;
}

/*
================
storeAway

At the open storage: every storeNow item, a pet's moved into the bag first.
Stops at the first refusal (a full storage). The count stored and the
refusal.
================
*/
export async function storeAway(
	c: HeadlessClient,
	build: SavedBuild | undefined,
	stop: () => boolean = () => false
): Promise<{ count: number; refused?: string; }> {
	let count = 0;
	// Pet items that would not move into the bag: not tried again.
	const stuck = new Set<string>();
	while ( !stop() ) {
		const next = storeNow( c, build ).find( x => !stuck.has( `${x.pet?.gid ?? 0}:${x.item.slot}` ) );
		if ( !next ) break;
		let item = next.item;
		if ( next.pet ) {
			const slot = await takeFromPet( c, next.pet, item );
			const landed = c.gameplay?.inventory?.find( i => i.slot === slot );
			if ( !landed ) {
				stuck.add( `${next.pet.gid}:${item.slot}` );
				continue;
			}
			item = landed;
		}
		const refused = await depositItem( c, item );
		if ( refused ) return { count, refused };
		count++;
	}
	return { count };
}

// ============================================================================
// acting

/*
================
takeFromPet

Move one item from a pet's bag into the character's bag (the client's
pet-to-inventory transfer, a quick move). The bag slot it landed in, or
undefined when the move was refused or not answered.
================
*/
export async function takeFromPet(
	c: HeadlessClient,
	pet: CosRecord,
	item: InventoryItem
): Promise<number | undefined> {
	if ( !(freeBagSlots( c ) ?? 0) || c.gameplay?.inventoryPending ) return undefined;
	const bagBefore = new Map( (c.gameplay?.inventory ?? []).map( i => [ i.slot, i ] ) );
	const inPet = () =>
		ownPets( c ).find( p => p.gid === pet.gid )?.inventory?.find( i =>
			i.slot === item.slot && i.refObjId === item.refObjId
		);
	const notices = c.gameplay?.notices?.length ?? 0;
	c.command( { kind: "cos-transfer", gid: pet.gid, toCos: false, source: item.slot } );
	await c.sleepUntil(
		() => !c.gameplay?.inventoryPending && (!inPet() || (c.gameplay?.notices?.length ?? 0) > notices),
		MOVE_WAIT_MS
	);
	if ( inPet() ) return undefined;
	const landed = (c.gameplay?.inventory ?? []).find( i => {
		const was = bagBefore.get( i.slot );
		return i.slot >= BAG_FIRST_SLOT && i.refObjId === item.refObjId && (!was || was.quantity < i.quantity);
	} );
	return landed?.slot;
}

/*
================
wearUpgrades

Wear every upgrade there is, the biggest gain first, looking again after
each (a weapon changes what the rest is weighed against). A pet's item
is first taken into the bag. failed collects what the game refused, for
the caller to leave alone. The notes, one per item worn.
================
*/
export async function wearUpgrades(
	c: HeadlessClient,
	build: SavedBuild | undefined,
	pets: boolean,
	failed: Set<string>,
	stop: () => boolean = () => false
): Promise<string[]> {
	const notes: string[] = [];
	for ( let round = 0; round < WEAR_ROUNDS && !stop(); round++ ) {
		const next = upgradesNow( c, build, pets, failed )[0];
		if ( !next ) break;
		const u = next.upgrade, key = candidateKey( next );
		// Another move still pending (a pickup, a potion) is no refusal: try
		// again at the next check rather than give the item up.
		if ( !await c.sleepUntil( () => !c.gameplay?.inventoryPending, MOVE_WAIT_MS ) ) break;
		let slot: number | undefined = u.item.slot;
		if ( next.pet ) {
			slot = await takeFromPet( c, next.pet, u.item );
			if ( slot === undefined ) {
				failed.add( key );
				notes.push( `Could not take ${itemLabel( u.item )} from the pet bag (is the bag full?)` );
				continue;
			}
		}
		const refused = await moveAndWait( c, slot, u.socket === 12 ? 12 : undefined );
		if ( refused ) {
			noteRefusal( u.item.refObjId, refused );
			failed.add( key );
			failed.add( `0:${slot}:${u.item.refObjId}` );
			const needs = wearNeeds( c, u.item );
			notes.push(
				`Could not wear ${itemLabel( u.item )}: ${refused}${
					needs.length ? ` (needs ${needs.join( ", " )})` : ""
				}`
			);
			continue;
		}
		const instead = u.worn ? ` instead of ${itemLabel( u.worn )}` : "";
		notes.push(
			`${
				next.pet ?
					`Took ${itemLabel( u.item )} from the pet bag and equipped it` :
					`Equipped ${itemLabel( u.item )}`
			}${instead} (+${u.gain.toFixed( 1 )} score)`
		);
	}
	return notes;
}

/*
================
petSupplies

The potions, arrows and scrolls in the pick-up pets' bags.
================
*/
export function petSupplies(
	c: HeadlessClient,
	build?: SavedBuild
): { pet: CosRecord; item: InventoryItem; }[] {
	const potion = ( codename: string ) => Object.values( POTION_KINDS ).some( p => p.test( codename ) );
	// Only what the character uses (loot.ts): no bolts beside a bow, no
	// herbs while a mall potion bag drinks for it (owner, 2026-11-27: the
	// bag filled with what the pet handed over).
	const ctx = lootContext( c, build );
	return ownPets( c ).flatMap( pet =>
		(pet.inventory ?? [])
			.filter( item => {
				const codename = item.codename ?? codenameForRef( item.refObjId ) ?? "";
				return (potion( codename ) || PET_SUPPLIES.test( codename )) && !lootJunk( codename, ctx );
			} )
			.map( item => ({ pet, item }) )
	);
}

/*
================
unloadPet

petSupplies into the character's bag while it keeps PET_UNLOAD_FREE
slots free. The notes.
================
*/
export async function unloadPet(
	c: HeadlessClient,
	stop: () => boolean = () => false,
	build?: SavedBuild
): Promise<string[]> {
	const notes: string[] = [];
	for ( const { pet, item } of petSupplies( c, build ) ) {
		if ( stop() || (freeBagSlots( c ) ?? 0) <= PET_UNLOAD_FREE ) break;
		if ( await takeFromPet( c, pet, item ) === undefined ) break;
		notes.push( `Took ${item.quantity} x ${itemLabel( item )} from the pet bag` );
	}
	return notes;
}

/*
================
sellJunk

At the open shop: sell junkNow's items, the pets' straight from their
bags (the shop's pet sale). The count and the gold earned. clearOut as in
sellable.
================
*/
export async function sellJunk(
	c: HeadlessClient,
	build: SavedBuild | undefined,
	pets: boolean,
	clearOut = false
): Promise<{ count: number; gold: number; }> {
	let count = 0, gold = 0;
	for ( const junk of junkNow( c, build, pets, clearOut ) ) {
		if ( !c.gameplay?.shop ) break;
		try {
			if ( junk.pet ) {
				if ( !await c.sleepUntil( () => !c.gameplay?.inventoryPending, MOVE_WAIT_MS ) ) break;
				const before = Number( c.gameplay?.progression?.gold ?? 0 );
				c.command( {
					kind: "cos-shop-sell",
					gid: junk.pet.gid,
					slot: junk.item.slot,
					quantity: junk.item.quantity
				} );
				const paid = await c.sleepUntil(
					() => Number( c.gameplay?.progression?.gold ?? 0 ) !== before || !!c.gameplay?.shop?.error,
					SALE_WAIT_MS
				);
				const still = ownPets( c ).find( p => p.gid === junk.pet!.gid )?.inventory?.some( i =>
					i.slot === junk.item.slot && i.refObjId === junk.item.refObjId
				);
				if ( !paid || c.gameplay?.shop?.error || still ) break;
				gold += Number( c.gameplay?.progression?.gold ?? 0 ) - before;
			} else {
				gold += (await sell( c, junk.item.slot, junk.item.quantity )).earned;
			}
			count++;
		} catch {
			break;
		}
	}
	return { count, gold };
}

/*
================
buyUpgrades

At the open shop: buy what beats the worn gear and the character can wear
now, weapon first (BUY_ORDER), each within the gold above keepGold; wear
it at once. The notes, one per item bought.
================
*/
export async function buyUpgrades(
	c: HeadlessClient,
	build: SavedBuild | undefined,
	keepGold: number,
	stop: () => boolean = () => false
): Promise<string[]> {
	const notes: string[] = [];
	const tried = new Set<number>();
	for ( let round = 0; round < BUY_ORDER.length && !stop(); round++ ) {
		const shop = c.gameplay?.shop;
		if ( !shop?.offers.length ) break;
		const budget = Number( c.gameplay?.progression?.gold ?? 0 ) - keepGold;
		const goods = shop.offers
			.filter( o => !tried.has( o.refObjId ) && Number( o.price ) > 0 && Number( o.price ) <= budget )
			.flatMap( o => (o.items ?? []).slice( 0, 1 ).map( item => ({ o, item }) ) );
		const j = judge( c, build );
		const ups = findUpgrades( j.worn, goods.map( x => x.item ), j.style, j.wearable, j.kinds );
		const pick = BUY_ORDER.map( socket => ups.find( u => u.socket === socket ) ).find( u => !!u );
		if ( !pick ) break;
		const offer = goods.find( x => x.item === pick.item )!.o;
		tried.add( offer.refObjId );
		const slotsBefore = new Set( (c.gameplay?.inventory ?? []).map( i => i.slot ) );
		let spent = 0;
		try {
			const bought = await buy( c, { tab: offer.tab, slot: offer.slot }, 1, keepGold );
			if ( !bought.bought ) continue;
			spent = bought.spent;
		} catch ( error ) {
			noteRefusal( offer.refObjId, error instanceof Error ? error.message : String( error ) );
			continue;
		}
		const landed = (c.gameplay?.inventory ?? []).find( i =>
			i.slot >= BAG_FIRST_SLOT && !slotsBefore.has( i.slot ) && i.refObjId === offer.refObjId
		);
		const refused = landed ?
			await moveAndWait( c, landed.slot, pick.socket === 12 ? 12 : undefined ) :
			"not in the bag";
		notes.push(
			refused ?
				`Bought ${itemLabel( pick.item )} for ${spent} gold, but could not wear it: ${refused}` :
				`Bought and equipped ${itemLabel( pick.item )} for ${spent} gold${
					pick.worn ? ` instead of ${itemLabel( pick.worn )}` : ""
				} (+${pick.gain.toFixed( 1 )} score)`
		);
	}
	return notes;
}
