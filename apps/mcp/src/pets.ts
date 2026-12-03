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
import type { HeadlessClient } from "./client";
import { nameForCodename, nameForRef } from "./names";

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
petLoots

What a summoned pick-up pet picks up for the character: the gold,
equipment and other bits of every pet out with its pickup on (0 with
none). The hunt leaves those drops to the pet (runtime nearestLoot).
================
*/
export function petLoots( cos: readonly Pick<CosRecord, "band" | "commandMode">[] | undefined ): number {
	let bits = 0;
	for ( const pet of cos ?? [] ) {
		if ( pet.band !== PICKUP_BAND || !pickupOn( pet.commandMode ) ) continue;
		bits |= (pet.commandMode ?? 0) & (MODE_GOLD | MODE_EQUIPMENT | MODE_OTHER);
	}
	return bits;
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

// ============================================================================
// the pick-up pet in play (sro_pet, and the runtime's petTick)

export const SUMMON_WAIT_MS = 8000;
// The server refuses a summon for 20 s after the last hit given or taken
// (server action/battlestate.go, battleStateMs) and the refusal leaves no
// state the client keeps, so a summon right after a hunt is tried again
// across that window: 3 tries of 8 s, 6 s apart, stay under a tool's 50 s.
const SUMMON_ATTEMPTS = 3;
const SUMMON_RETRY_MS = 6000;
const MODE_WAIT_MS = 4000;
// What the pet takes: its mode admits gold, gear and other items, and the
// runtime's item list (loot.ts pickupFilter) narrows the other items.
const PICKUP_TEXT =
	"gold, gear, herbs, elixirs, monster scraps to sell and the worn bow's or crossbow's ammunition, nothing else; a full bag goes to town to sell what the build does not use (sro_pet action=pickup equipment=false leaves gear on the ground)";
export const PICKUP_SHORT = "gold, gear, herbs, elixirs, scraps and the worn bow's ammunition";
// A pick-up pet can be summoned from this character level.
export const PET_SUMMON_LEVEL = 5;
// What the pet picks unless told otherwise: everything (owner, 2026-11-27,
// later the same day: "Pet đang chỉ nhặt vàng ko nhặt đồ. Khi đầy thùng đồ
// thì về thành bán đồ và sửa đồ"). Gear sells for gold: a full bag sends
// the hunt to town to sell what the build does not use and repair
// (runtime bagTick). An earlier default left gear on the ground, and the
// pet brought little but gold. sro_pet equipment=false still leaves it.
export const DEFAULT_PICKUP: PickupChoice = { gold: true, equipment: true, other: true, ownerless: true };

/*
================
ownPets / summoners

The pick-up pets out, and the bag's pick-up pet summon items.
================
*/
export function ownPets( c: HeadlessClient ): CosRecord[] {
	return (c.gameplay?.cosRecords ?? []).filter( r => r.band === PICKUP_BAND );
}

export function summoners( c: HeadlessClient ): InventoryItem[] {
	return (c.gameplay?.inventory ?? []).filter( i => summonerKind( i ) === "pickup" );
}

function itemName( item: InventoryItem ): string {
	return item.codename ? nameForCodename( item.codename ) : nameForRef( item.refObjId );
}

/*
================
setPickup

Order the pet's pickup mode; true once the pet reports it.
================
*/
export async function setPickup(
	c: HeadlessClient,
	pet: CosRecord,
	on: boolean,
	choice: PickupChoice
): Promise<boolean> {
	const mode = pickupMode( pet.commandMode ?? 0, on, choice );
	if ( mode === (pet.commandMode ?? 0) ) return true;
	c.command( { kind: "cos-behavior", gid: pet.gid, mode } );
	return c.sleepUntil( () => ownPets( c ).find( p => p.gid === pet.gid )?.commandMode === mode, MODE_WAIT_MS );
}

/*
================
summonPickupPet

Bring a pick-up pet out (or take the one out) and turn its pickup on
(DEFAULT_PICKUP). ok false with the reason when it cannot.
================
*/
export async function summonPickupPet( c: HeadlessClient ): Promise<{ ok: boolean; text: string; }> {
	const out = ownPets( c )[0];
	if ( out ) {
		const done = await setPickup( c, out, true, DEFAULT_PICKUP );
		return done ?
			{ ok: true, text: `The pet is already out; pickup is on (${PICKUP_TEXT}).` } :
			{ ok: false, text: "The pet is out but did not take the pickup order." };
	}
	const items = summoners( c );
	if ( !items.length ) {
		return {
			ok: false,
			text:
				"No pick-up pet summon item. Buy one in the Item Mall (sro_mall action=pets), then sro_pet action=summon."
		};
	}
	const level = c.gameplay?.progression?.level ?? 0;
	if ( level && level < PET_SUMMON_LEVEL ) {
		return { ok: false, text: `A pet can be summoned from level ${PET_SUMMON_LEVEL}.` };
	}
	const reasons: string[] = [];
	const item = items.find( i => {
		const why = summonerRefusal( i );
		if ( why ) reasons.push( `${itemName( i )}: ${why}` );
		return !why;
	} );
	if ( !item ) return { ok: false, text: `No summon item can bring a pet out: ${reasons.join( "; " )}.` };
	// The error field keeps the last refusal of anything (a loot pickup, a move):
	// only one that changed after this use belongs to the summon.
	const errorBefore = c.gameplay?.error;
	for ( let attempt = 0; attempt < SUMMON_ATTEMPTS && !ownPets( c ).length; attempt++ ) {
		if ( attempt ) await c.sleepUntil( () => ownPets( c ).length > 0, SUMMON_RETRY_MS );
		if ( ownPets( c ).length ) break;
		c.command( { kind: "item-use", slot: item.slot } );
		await c.sleepUntil( () => ownPets( c ).length > 0, SUMMON_WAIT_MS );
	}
	if ( !ownPets( c ).length ) {
		const error = c.gameplay?.error;
		return {
			ok: false,
			text: `The pet did not come out${
				error && error !== errorBefore ? `: ${String( error )}` : ""
			}. The game refuses a summon for 20 s after the last hit, and while sitting or casting: move away from monsters and try again.`
		};
	}
	const picking = await setPickup( c, ownPets( c )[0], true, DEFAULT_PICKUP );
	return {
		ok: true,
		text: picking ?
			`Pet out, pickup on (${PICKUP_TEXT}).` :
			"Pet out, but pickup did not switch on yet: try sro_pet action=pickup."
	};
}
