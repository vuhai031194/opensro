/*
===========================================================================

gear.ts - which item is better, judged with the client's own rules

Wearability is the client's equipment overlay (item-equipment-overlay.ts:
level, mastery, gender, race, armour class mix); the numbers are the
client's tooltip stats (item-tooltip-stats.ts: grade, plus and blue
attack-rate/parry bonuses included); the socket is the client's
double-click table (item-activation.ts). This file only reads those rows
and weighs them for a build.

===========================================================================
*/
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { equipmentSocket } from "@/engine/foundation/gameplay/item-activation";
import { equipmentRefusal, type PressAdmit, WRONG_WEAPON } from "@/engine/foundation/gameplay/press-admission";
import { itemTooltipStats } from "@/engine/foundation/ui/item-tooltip-stats";

export type StatStyleLike = "str" | "int" | "hybrid";

export const SOCKET_NAMES = [
	"head",
	"chest",
	"shoulders",
	"hands",
	"legs",
	"feet",
	"weapon",
	"shield/ammo",
	"job suit",
	"earring",
	"necklace",
	"ring",
	"ring 2"
] as const;

// Weapon TID4 kinds (item-tooltip.ts weaponTypeSymbol).
export const WEAPON_KINDS: Record<number, string> = {
	2: "sword",
	3: "blade",
	4: "spear",
	5: "glaive",
	6: "bow",
	7: "one-handed sword",
	8: "two-handed sword",
	9: "axe",
	10: "dark staff",
	11: "two-handed staff",
	12: "crossbow",
	13: "dagger",
	14: "harp",
	15: "one-handed staff"
};

// Weapons held in both hands (weaponKind): nothing goes in the shield
// socket beside them, where the bow and the crossbow keep their arrows and
// bolts (playtest, 2026-11-27: a bow user kept swapping its arrows for a
// shield, its bow came off, and every skill was refused). The server
// decides by itemdata column 93 (twoHanded, enterworld/itemrefs.go;
// action/equipment_pair.go puts the weapon back in the bag when a shield
// comes in). On the shard's itemdata it is set for every weapon of these
// TypeID4 kinds and no other: the dagger (13) and the fortress siege
// weapon (16) included. The client's CIFEquipment_SetEquipSlotItem
// (596190) blocks slot 7 under the same kinds less the bow and crossbow,
// whose ammunition sits there.
// The equipment sockets (0..12); the bag starts after them.
const WORN_SOCKETS = 13;
// A reqi pair of kind 4 names the shield socket (press-admission.ts reqiCase).
const REQI_SHIELD = 4;
export const TWO_HANDED_KINDS: ReadonlySet<number> = new Set( [ 4, 5, 6, 8, 9, 11, 12, 13, 14, 16 ] );

// The weapon kinds each build fights with (guide.ts BUILDS).
export const BUILD_WEAPONS: Record<string, readonly number[]> = {
	bicheon: [ 2, 3 ],
	pacheon: [ 6 ],
	heuksal: [ 4, 5 ],
	nuker: [ 4, 5 ],
	warrior: [ 7, 8, 9 ],
	cleric: [ 11, 15 ]
};

export function weaponKind( item: Pick<InventoryItem, "typeFlags"> ): number | undefined {
	const f = item.typeFlags;
	return equipmentSocket( f ) === 6 ? (f >>> 11) & 31 : undefined;
}

export function degreeOf( item: Pick<InventoryItem, "tooltip"> ): number | undefined {
	const itemClass = item.tooltip?.fields?.itemClass;
	return itemClass ? Math.floor( (itemClass - 1) / 3 ) + 1 : undefined;
}

/*
================
readStats

The tooltip's stat rows as numbers by symbol: a range "a ~ b" reads as
its middle. Undefined when the item carries no tooltip fields.
================
*/
export function readStats( item: InventoryItem ): Record<string, number> | undefined {
	let rows;
	try {
		rows = itemTooltipStats( item, k => k );
	} catch {
		return undefined;
	}
	if ( !rows.length ) return undefined;
	const out: Record<string, number> = {};
	for ( const row of rows ) {
		const m = /^([A-Z_]+)\s+([-\d.]+)(?:\s*~\s*([-\d.]+))?/.exec( row.value );
		if ( !m ) continue;
		const lo = Number( m[2] ), hi = m[3] !== undefined ? Number( m[3] ) : lo;
		if ( Number.isFinite( lo ) && Number.isFinite( hi ) ) out[m[1]] = (lo + hi) / 2;
	}
	return out;
}

/*
================
gearScore

One number to compare two items for the same socket: the attack the
build fights with for a weapon, defence for armour, defence and block for
a shield, absorption for jewellery.
================
*/
export function gearScore( item: InventoryItem, style: StatStyleLike ): number | undefined {
	const s = readStats( item );
	if ( !s ) return undefined;
	const socket = equipmentSocket( item.typeFlags );
	if ( socket === 6 ) {
		const pa = s.PARAM_PA ?? 0, ma = s.PARAM_MA ?? 0;
		return style === "str" ? pa : style === "int" ? ma : (pa + ma) / 2;
	}
	if ( socket === 7 ) return (s.PARAM_PD ?? 0) + (s.PARAM_MD ?? 0) + (s.PARAM_BLOCKING ?? 0);
	if ( socket !== null && socket <= 5 ) return (s.PARAM_PD ?? 0) + (s.PARAM_MD ?? 0) + (s.PARAM_ER ?? 0) / 10;
	if ( socket !== null && socket >= 9 ) return (s.PARAM_PR ?? 0) + (s.PARAM_MR ?? 0);
	return undefined;
}

export interface Upgrade {
	readonly item: InventoryItem;
	readonly socket: number;
	readonly score: number;
	readonly worn?: InventoryItem;
	readonly wornScore?: number;
	readonly gain: number;
}

/*
================
shieldFits

Whether a shield belongs in socket 7: beside the worn weapon when there is
one, else beside any of the build's weapon kinds. Unknown both ways: yes.
================
*/
export function shieldFits( wornKind: number | undefined, buildKinds: readonly number[] | undefined ): boolean {
	if ( wornKind !== undefined ) return !TWO_HANDED_KINDS.has( wornKind );
	if ( buildKinds?.length ) return buildKinds.some( k => !TWO_HANDED_KINDS.has( k ) );
	return true;
}

/*
================
skillGearFits

Whether the worn gear lets a skill row be cast, by the client's own gate
(press-admission.ts equipmentRefusal): the weapon kinds, or the row's
item pairs, such as the Fire Shield line's shield (playtest, 2026-11-27:
a bow user's Fire Shield - Phoenix was refused every buff round, "You
wear equipment which prohibits you from using the selected skill"). Only
the wrong-equipment answer counts: a broken weapon is the repair's
business. A row without admission inputs fits.
================
*/
export function skillGearFits(
	row: { readonly admit?: PressAdmit; } | undefined,
	inventory: readonly InventoryItem[]
): boolean {
	if ( !row?.admit ) return true;
	return equipmentRefusal( row.admit, inventory.filter( i => i.slot < WORN_SOCKETS ) ) !== WRONG_WEAPON;
}

/*
================
needsShield

A row whose item pairs ask for a shield (a reqi kind-4 pair,
press-admission.ts reqiCase "secondary").
================
*/
export function needsShield( row: { readonly admit?: PressAdmit; } ): boolean {
	return row.admit?.reqi?.pairs.some( ( [kind] ) => kind === REQI_SHIELD ) === true;
}

/*
================
findUpgrades

Candidates that beat what the socket holds (or fill an empty socket),
best gain first, one per socket. wearable answers the client's overlay;
weapons keep to the build's kinds, or to the worn weapon's kind; a shield
only beside a one-handed weapon (shieldFits).
================
*/
export function findUpgrades(
	worn: readonly InventoryItem[],
	candidates: readonly InventoryItem[],
	style: StatStyleLike,
	wearable: ( item: InventoryItem ) => boolean,
	weaponKinds: readonly number[] | undefined
): Upgrade[] {
	const bySocket = new Map( worn.filter( i => i.slot < 13 ).map( i => [ i.slot, i ] ) );
	const wornWeaponKind = bySocket.get( 6 ) ? weaponKind( bySocket.get( 6 )! ) : undefined;
	const kinds = weaponKinds?.length ? weaponKinds : wornWeaponKind !== undefined ? [ wornWeaponKind ] : undefined;
	const shields = shieldFits( wornWeaponKind, weaponKinds );
	const best = new Map<number, Upgrade>();
	for ( const item of candidates ) {
		let socket = equipmentSocket( item.typeFlags );
		if ( socket === null || socket === 8 ) continue;
		// Ammunition rides in the shield socket but is not compared.
		if ( socket === 7 && ((item.typeFlags >>> 5) & 3) === 3 ) continue;
		if ( socket === 7 && !shields ) continue;
		if ( socket === 6 && kinds && !kinds.includes( weaponKind( item )! ) ) continue;
		if ( !wearable( item ) ) continue;
		const score = gearScore( item, style );
		if ( score === undefined ) continue;
		// A ring is weighed against the weaker of the two rings.
		if ( socket === 11 ) {
			const a = bySocket.get( 11 ), b = bySocket.get( 12 );
			if ( a && !b ) socket = 12;
			else if ( a && b && (gearScore( b, style ) ?? 0) < (gearScore( a, style ) ?? 0) ) socket = 12;
		}
		const held = bySocket.get( socket );
		const heldScore = held ? gearScore( held, style ) ?? 0 : undefined;
		const gain = score - (heldScore ?? 0);
		if ( gain <= 0 ) continue;
		const prior = best.get( socket );
		if ( !prior || gain > prior.gain ) {
			best.set( socket, { item, socket, score, worn: held, wornScore: heldScore, gain } );
		}
	}
	return [ ...best.values() ].sort( ( a, b ) => b.gain - a.gain );
}
