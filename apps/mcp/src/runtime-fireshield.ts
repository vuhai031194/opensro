/*
===========================================================================

runtime-fireshield.ts - raising the Fire Shield with a borrowed shield

The Fire Shield line asks for a shield to cast, and the server keeps it
running after the shield is taken off (action/equipmentreqi.go exempts it
by name). With a two-handed weapon the runtime, between fights, puts a
shield on, casts, and takes the weapon back (owner, 2026-11-29). The
server moves the weapon to the bag and brings the arrows back by itself
(equipment_pair.go). A sword or blade with a shield casts it as any buff.

===========================================================================
*/
import { equippedWeaponKind } from "@/engine/foundation/gameplay/press-admission";
import { TWO_HANDED_KINDS } from "./gear";
import { distance } from "./geo";
import { nameForCodename } from "./names";
import { freeBagSlots, standDown } from "./actions";
import { moveAndWait, spareShield } from "./outfit";
import type { Runtime } from "./runtime";
import type { HuntState } from "./runtime-shared";

const FIRE_SHIELD = /^SKILL_CH_FIRE_SHIELD_/;
const WEAPON_SOCKET = 6;
const SHIELD_SOCKET = 7;
// A failed raise is not tried again sooner, nor is "no shield" said again.
const RAISE_GAP_MS = 60000;
const NO_SHIELD_GAP_MS = 30 * 60000;
// How long the buff may take to show, and the tries to take the weapon back
// (a move can be refused while the cast still holds the character).
const RAISE_WAIT_MS = 5000;
const RESTORE_TRIES = 5;
const SHIELD_TRIES = 3;
const RESTORE_PAUSE_MS = 1000;
// When the swap is safe (safeToSwap).
const SWAP_HP_PCT = 85;
const CALM_AFTER_KITE_MS = 15000;
const HEAVY_NEAR = 40;
const HEAVY_RANKS: ReadonlySet<string> = new Set( [ "giant", "party giant", "unique", "titan" ] );

// The weapon a swap took off: its item, and what the bag held before.
export interface ShieldSwap {
	readonly refObjId: number;
	readonly name: string;
	readonly held: ReadonlySet<string>;
	triedAt: number;
}

/*
================
fireShieldUp
================
*/
function fireShieldUp( rt: Runtime ): boolean {
	const g = rt.client.gameplay;
	return (g?.buffSlots ?? []).some( s =>
		s.state === "active" &&
		FIRE_SHIELD.test( g?.skillCatalog?.find( row => row.id === s.effect.skill )?.name ?? "" )
	);
}

/*
================
safeToSwap

The swap takes some seven seconds in which the character neither fights nor
gets away: not hurt, not just out of a kite, and with no giant or worse
near. Begun the second a giant was got clear of, at 38 percent HP, it was a
death (playtest, 2026-11-30).
================
*/
function safeToSwap( rt: Runtime, h: HuntState, now: number ): boolean {
	if ( h.kitedAt !== undefined && now - h.kitedAt < CALM_AFTER_KITE_MS ) return false;
	const me = rt.client.localVitals();
	if ( me?.maxHp && me.hp !== undefined && me.hp * 100 < me.maxHp * SWAP_HP_PCT ) return false;
	const here = rt.client.localPosition()?.point;
	return !here ||
		!rt.client.tracked().some( e =>
			e.hp !== 0 && !!e.rank && HEAVY_RANKS.has( e.rank ) && distance( here, e.pos ) <= HEAVY_NEAR
		);
}

/*
================
borrowedFireShield

The wanted Fire Shield that the worn two-handed weapon keeps from being
cast; undefined with none learned or wanted, or with a one-handed weapon.
================
*/
export function borrowedFireShield( this: Runtime, wanted: readonly number[] ): number | undefined {
	const g = this.client.gameplay;
	if ( !TWO_HANDED_KINDS.has( equippedWeaponKind( g?.inventory ?? [] ) ) ) return undefined;
	return wanted.find( id => FIRE_SHIELD.test( g?.skillCatalog?.find( s => s.id === id )?.name ?? "" ) );
}

/*
================
fireShieldTick

Between fights, with the Fire Shield down and ready: start the swap, when it
is safe to (safeToSwap). True when it took the character.
================
*/
export function fireShieldTick( this: Runtime, h: HuntState, now: number ): boolean {
	if ( now - this.shieldTriedAt < RAISE_GAP_MS || fireShieldUp( this ) ) return false;
	const wanted = h.plan.buffs.length ? h.plan.buffs.map( b => this.currentSkill( b ) ) : this.autoBuffs( h.plan );
	const skill = this.borrowedFireShield( wanted );
	if ( skill === undefined || this.readySkill( [ skill ] ) === undefined ) return false;
	const here = this.client.localPosition();
	if ( here && this.nearestAttacker( this.client.tracked(), here.point ) ) return false;
	if ( !safeToSwap( this, h, now ) ) return false;
	const shield = spareShield( this.client );
	if ( !shield ) {
		if ( now - this.noShieldAt > NO_SHIELD_GAP_MS ) {
			this.noShieldAt = now;
			this.client.note(
				"hunt",
				"Fire Shield needs a shield in the bag to be raised: buy a cheap Chinese shield (it is then kept)"
			);
		}
		return false;
	}
	if ( (freeBagSlots( this.client ) ?? 0) < 1 ) return false;
	this.shieldTriedAt = now;
	return this.runTask( "raise the Fire Shield", () => this.raiseFireShield( shield.slot, skill ) );
}

/*
================
raiseFireShield

Shield on, cast, weapon back. The swap is remembered until the weapon is
worn again, so an interruption is repaired later (weaponBackTick).
================
*/
export async function raiseFireShield( this: Runtime, shieldSlot: number, skill: number ): Promise<string> {
	const c = this.client, inventory = c.gameplay?.inventory ?? [];
	const weapon = inventory.find( i => i.slot === WEAPON_SOCKET );
	if ( !weapon ) return "No weapon worn: the Fire Shield was left.";
	this.shieldSwap = {
		refObjId: weapon.refObjId,
		name: nameForCodename( weapon.codename ),
		held: new Set( inventory.map( i => `${i.slot}:${i.refObjId}` ) ),
		triedAt: Date.now()
	};
	// A move asked for in the middle of an attack went nowhere, with no word
	// why (play, 2026-11-29): stop first, and ask again.
	await standDown( c );
	let refused = await moveAndWait( c, shieldSlot, SHIELD_SOCKET );
	for ( let i = 1; refused && i < SHIELD_TRIES; i++ ) {
		await c.sleepUntil( () => false, RESTORE_PAUSE_MS );
		refused = await moveAndWait( c, shieldSlot, SHIELD_SOCKET );
	}
	if ( refused ) {
		const back = await this.takeWeaponBack();
		return `The shield could not be put on (${refused}). ${back}`;
	}
	this.pressSkill( skill );
	const up = await c.sleepUntil( () => fireShieldUp( this ), RAISE_WAIT_MS );
	const back = await this.takeWeaponBack();
	return `${up ? "Raised the Fire Shield." : "The Fire Shield did not come up."} ${back}`;
}

/*
================
takeWeaponBack

Wear the swapped-off weapon again. The words for the task's report.
================
*/
export async function takeWeaponBack( this: Runtime ): Promise<string> {
	const c = this.client, swap = this.shieldSwap;
	if ( !swap ) return "";
	swap.triedAt = Date.now();
	let refused = "it is not in the bag";
	for ( let i = 0; i < RESTORE_TRIES; i++ ) {
		const inventory = c.gameplay?.inventory ?? [];
		if ( inventory.some( item => item.slot === WEAPON_SOCKET && item.refObjId === swap.refObjId ) ) {
			this.shieldSwap = null;
			return `${swap.name} is worn again.`;
		}
		// The one that came off first: the same kind may lie in the bag too.
		const same = inventory.filter( item => item.slot > SHIELD_SOCKET && item.refObjId === swap.refObjId );
		const item = same.find( s => !swap.held.has( `${s.slot}:${s.refObjId}` ) ) ?? same[0];
		if ( item ) refused = await moveAndWait( c, item.slot, WEAPON_SOCKET ) ?? "";
		await c.sleepUntil( () => false, RESTORE_PAUSE_MS );
	}
	c.note( "hunt", `Could not wear ${swap.name} again (${refused}): trying later, or equip it with sro_equip` );
	return `${swap.name} is not worn yet.`;
}

/*
================
weaponBackTick

A swap an interruption left open (a death, a cancelled task) is finished.
True when it took the character.
================
*/
export function weaponBackTick( this: Runtime, now: number ): boolean {
	const swap = this.shieldSwap;
	if ( !swap ) return false;
	if ( this.client.gameplay?.inventory?.some( i => i.slot === WEAPON_SOCKET && i.refObjId === swap.refObjId ) ) {
		this.shieldSwap = null;
		return false;
	}
	if ( now - swap.triedAt < RESTORE_PAUSE_MS * RESTORE_TRIES ) return false;
	swap.triedAt = now;
	return this.runTask( "take the weapon back", () => this.takeWeaponBack() );
}
