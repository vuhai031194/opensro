/*
===========================================================================

runtime-control.ts - which skills a hunt casts at its target

The attack rotation, and the slow, freeze and stun skills kept for
self-defence: a skill that only holds its target deals no damage, so a
hunt that cycles it trains slower (owner, 2026-11-29). The rotation and
the buffs leave these out (names.ts controlSkillKind); against a strong
opponent that is striking the character they are cast to hold it off.

===========================================================================
*/
import { equippedWeaponKind } from "@/engine/foundation/gameplay/press-admission";
import type { SkillMetadata } from "@/engine/foundation/gameplay/skill-catalog";
import type { TrackedEntity } from "./client";
import { skillGearFits } from "./gear";
import { type ControlKind, controlSkillKind } from "./names";
import type { HuntState } from "./runtime-shared";
import type { HuntPlan, Runtime } from "./runtime";

const ANY_WEAPON = 0xff;
const SHIELD_SOCKET = 7;
// Strong: one of these ranks, or this many levels above the character.
export const STRONG_LEVELS = 5;
export const STRONG_RANKS: ReadonlySet<string> = new Set( [
	"champion",
	"giant",
	"elite",
	"strong elite",
	"party giant",
	"unique",
	"titan"
] );
// A target already frozen (bit 0), frostbitten (bit 1) or stunned (bit 14)
// needs no second cast (client abnormal bits, buff-board.ts abnormalIcon).
const HELD_BITS = 0x4003;
// The effect takes a moment to show, and may not take hold at all: the same
// target is not held again sooner than this.
const CONTROL_AGAIN_MS = 8000;
// The strongest hold first.
const CONTROL_ORDER: Record<ControlKind, number> = { freeze: 0, stun: 1, slow: 2 };

/*
================
wornGearCasts

Whether the worn weapon, and the item pairs the row asks for (a shield),
can cast the skill: the rule the client's own basic-attack pick uses.
================
*/
export function wornGearCasts(
	row: SkillMetadata | undefined,
	inventory: Parameters<typeof skillGearFits>[1]
): boolean {
	const kinds = row?.admit?.weaponKinds;
	const weaponFits = !kinds || kinds[0] === ANY_WEAPON && kinds[1] === ANY_WEAPON ||
		kinds.includes( equippedWeaponKind( inventory ) );
	return weaponFits && skillGearFits( row, inventory );
}

/*
================
attackSkills

The hunt's rotation: the plan's own list, or, when it names none, every
learned attack skill (an active, trainable skill cast at a target), the
highest level first. Reflexes are the runtime's (owner, 2026-11-27): a
hunt does not fall back to bare normal attacks while the character knows
better. Rebuilt only when the learned skills or the gear change.
================
*/
export function attackSkills( this: Runtime, plan: HuntPlan ): readonly number[] {
	const g = this.client.gameplay;
	const learned = g?.skills ?? [];
	const weapon = equippedWeaponKind( g?.inventory ?? [] );
	const shield = g?.inventory?.find( i => i.slot === SHIELD_SOCKET )?.typeFlags ?? 0;
	const key = `${weapon}|${shield}|${plan.skills.join( "," )}|${learned.join( "," )}`;
	if ( key === this.autoRotationKey ) return this.autoRotation;
	const catalog = g?.skillCatalog ?? [];
	// Only skills the worn weapon can cast, by the rule the client's own
	// basic-attack pick uses (weapon kinds against the primary weapon):
	// a new Heuksal still holding the starter sword had every spear skill
	// refused and died (playtest, 2026-11-27). With none left the hunt
	// fights with normal attacks.
	// An attack is cast at a target; a buff or an imbue named among the
	// skills belongs in the plan's buffs (a second imbue is refused).
	const fits = ( id: number ) => {
		const row = catalog.find( s => s.id === id );
		if ( row && (!row.targetRequired || row.targetSelf) ) return false;
		return wornGearCasts( row, g?.inventory ?? [] );
	};
	const known = new Set( learned );
	const named = plan.skills.length ?
		plan.skills :
		catalog
			.filter( s =>
				known.has( s.id ) && s.trainable && !s.passive && s.targetRequired && !s.targetSelf &&
				!s.groundTarget
			)
			.sort( ( a, b ) => b.level - a.level )
			.map( s => s.id );
	// Each line once, at the level learned.
	// Slow and freeze skills wait for self-defence (controlTick).
	const wanted = [ ...new Set( named.map( id => this.currentSkill( id ) ) ) ]
		.filter( id => !controlSkillKind( id ) );
	this.autoRotation = wanted.filter( fits );
	const dropped = wanted.filter( id => !fits( id ) );
	if ( dropped.length && plan.skills.length ) {
		this.client.note(
			"hunt",
			`Skipping skills that are not attacks the worn weapon can use (buffs and imbues go in buffs): ${
				dropped.join( ", " )
			}${this.autoRotation.length ? "" : " (fighting with normal attacks)"}`
		);
	}
	this.autoRotationKey = key;
	return this.autoRotation;
}

/*
================
controlSkills

The learned control skills the worn gear can cast, at the level learned,
the strongest hold first.
================
*/
export function controlSkills( this: Runtime ): number[] {
	const g = this.client.gameplay, catalog = g?.skillCatalog ?? [];
	const learned = new Set( g?.skills ?? [] );
	const rows = catalog.filter( s =>
		learned.has( s.id ) && s.trainable && !s.passive && controlSkillKind( s.id ) &&
		wornGearCasts( s, g?.inventory ?? [] )
	).sort( ( a, b ) =>
		CONTROL_ORDER[controlSkillKind( a.id )!] - CONTROL_ORDER[controlSkillKind( b.id )!] || b.level - a.level
	);
	return [ ...new Set( rows.map( s => this.currentSkill( s.id ) ) ) ];
}

/*
================
strongGap

This many levels above the character is strong: STRONG_LEVELS, or one past
what the gear farms (farm.ts), so a full Sun set does not flee its own
targets.
================
*/
export function strongGap( this: Runtime, level: number ): number {
	return Math.max( STRONG_LEVELS, this.farmWindowNow( level ).above + 1 );
}

/*
================
controlTick

Self-defence in a fight: a strong target striking the character is held,
unless a hold is on it already. A skill that takes no target is cast around
the character. True when it pressed.
================
*/
export function controlTick(
	this: Runtime,
	h: HuntState,
	target: TrackedEntity,
	level: number,
	now: number
): boolean {
	const strong = !!target.rank && STRONG_RANKS.has( target.rank ) ||
		(target.level ?? 0) >= level + this.strongGap( level );
	if ( !strong || !this.attackers().has( target.gid ) ) return false;
	if ( h.held && h.held.gid === target.gid && now - h.held.at < CONTROL_AGAIN_MS ) return false;
	const status = this.client.gameplay?.vitals?.find( v => v.gid === target.gid )?.abnormal ?? 0;
	if ( status & HELD_BITS ) return false;
	const id = this.readySkill( this.controlSkills() );
	if ( id === undefined ) return false;
	const row = this.client.gameplay?.skillCatalog?.find( s => s.id === id );
	this.pressSkill( id, row?.targetRequired && !row.targetSelf ? target.gid : undefined );
	h.held = { gid: target.gid, at: now };
	h.lastCastAt = h.lastAttackAt = now;
	return true;
}
