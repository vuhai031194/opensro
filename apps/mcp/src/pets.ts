/*
===========================================================================

pets.ts - the pick-up pet: what the bag holds and what the pet does

A grab pet (COS band 4) loots for its owner. The server never loots on
its own: the client simulation this MCP hosts runs the pickup loop every
step (cos-pickup.ts) for a pet whose command mode has the pickup bit, so
the MCP only summons the pet and turns pickup on; a new pet starts with
pickup off (mode 7). Grab pets do not hunger and are never attacked; the
upkeep is the rental, renewed with a pet extension item.

Summoner items are TypeID 3/2/1/x (x 2 = grab pet, 1 = attack pet); they
are not used up and carry the pet's record (summon.state: 1 never
summoned, 2 out, 3 put away, 4 dead).

===========================================================================
*/
import type { CosRecord, InventoryItem } from "@/engine/contracts/gameplay";

export const PICKUP_BAND = 4;
export const ATTACK_BAND = 3;

// Command mode bits (cos-behavior; the server takes changes within 0xC7).
export const MODE_GOLD = 0x01;
export const MODE_EQUIPMENT = 0x02;
export const MODE_OTHER = 0x04;
export const MODE_OWNERLESS = 0x40;
export const MODE_PICKUP = 0x80;
const MODE_MASK = 0xc7;

export const SUMMON_STATE = { never: 1, out: 2, away: 3, dead: 4 } as const;

/*
================
summonerKind

"pickup" / "attack" for a pet summoner (3/2/1/x), undefined otherwise.
================
*/
export function summonerKind( item: Pick<InventoryItem, "typeFlags"> ): "pickup" | "attack" | undefined {
	if ( (item.typeFlags & 0x7fe) !== 0xcc ) return undefined;
	const x = item.typeFlags >>> 11;
	return x === 2 ? "pickup" : x === 1 ? "attack" : undefined;
}

export function isPetExtension( codename: string | undefined ): boolean {
	return !!codename && /^ITEM_COS_P_EXTENSION/.test( codename );
}

/*
================
usableSummoner

Why a summoner cannot bring its pet out, or undefined when it can.
================
*/
export function summonerRefusal( item: Pick<InventoryItem, "summon"> ): string | undefined {
	const s = item.summon;
	if ( !s ) return undefined;
	if ( s.state === SUMMON_STATE.out ) return "the pet is already out";
	if ( s.state === SUMMON_STATE.dead ) return "the pet is dead";
	if ( s.state !== SUMMON_STATE.never && s.remainingSeconds !== undefined && s.remainingSeconds <= 0 ) {
		return "the pet's time has run out (renew it with a pet extension)";
	}
	return undefined;
}

export interface PickupChoice {
	readonly gold: boolean;
	readonly equipment: boolean;
	readonly other: boolean;
	readonly ownerless: boolean;
}

/*
================
pickupMode

The command mode for a pickup choice: auto pickup on or off, and which
drops it takes. Bits outside 0xC7 keep the pet's current value.
================
*/
export function pickupMode( current: number, on: boolean, choice: PickupChoice ): number {
	const bits = (on ? MODE_PICKUP : 0) | (choice.ownerless ? MODE_OWNERLESS : 0) |
		(choice.gold ? MODE_GOLD : 0) | (choice.equipment ? MODE_EQUIPMENT : 0) | (choice.other ? MODE_OTHER : 0);
	return (current & ~MODE_MASK) | bits;
}

export function pickupOn( mode: number | undefined ): boolean {
	return ((mode ?? 0) & MODE_PICKUP) !== 0;
}

/*
================
petBagFill

Items held and the bag's capacity (a grab pet's status word carries it).
================
*/
export function petBagFill( pet: Pick<CosRecord, "inventory" | "status"> ): { used: number; size: number; } {
	return { used: pet.inventory?.length ?? 0, size: pet.status > 0 && pet.status < 256 ? pet.status : 0 };
}

export function formatRemaining( seconds: number | undefined ): string {
	if ( seconds === undefined ) return "unknown";
	if ( seconds <= 0 ) return "expired";
	const d = Math.floor( seconds / 86400 ),
		h = Math.floor( (seconds % 86400) / 3600 ),
		m = Math.floor( (seconds % 3600) / 60 );
	return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
