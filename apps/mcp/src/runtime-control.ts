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
import { potionCount, potionSlot } from "./actions";
import type { TrackedEntity } from "./client";
import { distance, type WorldPoint } from "./geo";
import { skillGearFits } from "./gear";
import { WEAPON_MASTERIES } from "./builds";
import { savedBuild } from "./growth";
import { type ControlKind, controlSkillKind } from "./names";
import { chasedNear, struckLately } from "./runtime-escape";
import type { HuntState } from "./runtime-shared";
import type { HuntPlan, Runtime } from "./runtime";

// How long a knocked-down-only skill waits (runtime-combat.ts CHANGE_BENCH_MS).
const KNOCKDOWN_BENCH_MS = 30 * 60000;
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
// The bow (weapon kind 6) and its own skill lines (attackSkills).
const BOW_KIND = 6;
const BOW_LINE = /^SKILL_CH_BOW_/;
// Heals, cures and resurrections cast at a target are no attacks: a Force
// hunt cast its resurrection at monsters, refused each time (playtest,
// 2026-11-30). The self heal is the heal reflex's (runtime-heal.ts).
export const SUPPORT_LINE = /_(SELFHEAL|HEAL|CURE|CUREAREA|RESURRECTION)_/;
// A learned self heal answers HP under SELF_HEAL_PCT, before the potions:
// a Force character fell to 10% on potions alone, its heal never cast
// (playtest, 2026-11-30).
const SELF_HEAL_LINE = /_SELFHEAL_/;
const SELF_HEAL_PCT = 60;
// A full-INT character, and a hybrid from REST_HYBRID_LEVEL, takes no new
// target under REST_FROM_PCT HP: it rests to REST_TO_PCT first (the
// potions drink meanwhile), REST_MOST_MS at most, and fights back whatever
// strikes it. Every build rests so before a hunt's first kill under
// REST_START_PCT: a level-51 hybrid started a hunt at 65% and died to its
// first monster in 43 seconds (playtest, 2026-11-30).
const REST_FROM_PCT = 50;
const REST_START_PCT = 70;
const REST_HYBRID_LEVEL = 50;
const REST_TO_PCT = 75;
// A fight on the way walks on only with this much HP (runtime-field.ts
// patrolTick); the hunts that wait for it now.
export const WALK_ON_PCT = 70;
export const walkOnHeld = new WeakSet<HuntState>();
const REST_MOST_MS = 60000;
const restingSince = new WeakMap<Runtime, number>();
// While resting with at least this many HP potions held, they are drunk up
// to REST_TO_PCT (restingLine): a rest waited 45 s on regeneration with
// 3,000 potions in the bag (playtest, 2026-11-30).
const REST_DRINK_HELD = 50;

/*
================
restingLine

The HP line potions are drunk to while the character rests between
targets, or after a fight on the way before it walks on; 0 when it does
neither or holds few potions. At 51% HP, over the potion rule's 50%, an
archer waited 100 s for 70% with 4,600 potions in the bag (play, 2026-12-03).
================
*/
export function restingLine( rt: Runtime ): number {
	const h = rt.hunt;
	const line = restingSince.has( rt ) ? REST_TO_PCT : h && !h.target && walkOnHeld.has( h ) ? WALK_ON_PCT : 0;
	return line && potionCount( rt.client, "hp" ) >= REST_DRINK_HELD ? line : 0;
}

/*
================
restBeforeNext

True while a full-INT character, with no target, rests for HP before the
next one. One took a new target at 25% HP on arrival and died in a second
(playtest, 2026-11-30; owner: INT dies easily, survival first).
================
*/
export function restBeforeNext( rt: Runtime, h: HuntState, now: number ): boolean {
	const me = rt.client.localVitals();
	const pct = me?.maxHp ? ((me.hp ?? me.maxHp) / me.maxHp) * 100 : 100;
	const since = restingSince.get( rt );
	const stats = savedBuild( rt.deps.store, rt.deps.character )?.stats;
	const level = rt.client.gameplay?.progression?.level ?? 0;
	const fresh = rt.client.kills === h.killsAtStart;
	const careful = stats === "int" || stats === "hybrid" && level >= REST_HYBRID_LEVEL;
	const from = fresh ? REST_START_PCT : careful ? REST_FROM_PCT : 0;
	const resting = since !== undefined ? pct < REST_TO_PCT && now - since < REST_MOST_MS : pct < from;
	// A monster that struck lately still near, even one left or walled: a
	// blade sat down at 58% with the giant it had left behind it, and died
	// 11 s later (playtest, 2026-11-30).
	if ( !resting || h.target || rt.underAttack() || chasedNear( rt, struckLately( rt, now ) ) ) {
		restingSince.delete( rt );
		return false;
	}
	if ( since === undefined ) {
		restingSince.set( rt, now );
		rt.client.note( "hunt", `HP at ${Math.round( pct )}%: resting to ${REST_TO_PCT}% before the next target` );
	}
	return true;
}

// A skill the client lists as learned but the server refused as not
// learned (a level raised a moment ago) waits FRESH_HOLD_MS, and is benched
// only on the FRESH_TRIES-th refusal in a row.
const FRESH_HOLD_MS = 3000;
const FRESH_TRIES = 3;
const freshRefusals = new WeakMap<Runtime, Map<number, number>>();

/*
================
holdFreshSkill

True when a "not learned" refusal only means the server has not caught up
with a level just learned: the skill is held a moment instead of benched.
Benched until the learned skills changed, a new level of the best attack
stayed out of the rotation, since the client already counted it learned
(playtest, 2026-11-30).
================
*/
export function holdFreshSkill( rt: Runtime, id: number, now: number ): boolean {
	const counts = freshRefusals.get( rt ) ?? new Map<number, number>();
	freshRefusals.set( rt, counts );
	const tries = (counts.get( id ) ?? 0) + 1;
	if ( !rt.client.gameplay?.skills?.includes( id ) || tries >= FRESH_TRIES ) {
		counts.delete( id );
		return false;
	}
	counts.set( id, tries );
	rt.pressHeldUntil.set( id, Math.max( rt.pressHeldUntil.get( id ) ?? 0, now + FRESH_HOLD_MS ) );
	return true;
}

/*
================
selfHealTick

Cast the strongest learned self heal that is ready when HP is low. True
when it pressed.
================
*/
export function selfHealTick( rt: Runtime ): boolean {
	const c = rt.client, me = c.localVitals();
	if ( !me?.maxHp || me.hp === undefined || me.hp * 100 >= me.maxHp * SELF_HEAL_PCT ) return false;
	const g = c.gameplay, learned = new Set( g?.skills ?? [] );
	const heals = (g?.skillCatalog ?? [])
		.filter( s => learned.has( s.id ) && !s.passive && SELF_HEAL_LINE.test( s.name ) )
		.sort( ( a, b ) => b.level - a.level )
		.map( s => rt.currentSkill( s.id ) );
	if ( !heals.length ) return false;
	const ready = rt.readySkill( [ ...new Set( heals ) ] );
	if ( ready === undefined ) return false;
	rt.pressSkill( ready );
	// Said now and then, so a run shows the heal worked or not.
	const now = Date.now();
	if ( now - (healSaidAt.get( rt ) ?? 0) >= HEAL_NOTE_GAP_MS ) {
		healSaidAt.set( rt, now );
		rt.client.note( "hunt", `Self heal at ${Math.round( me.hp * 100 / me.maxHp )}% HP` );
	}
	return true;
}

const HEAL_NOTE_GAP_MS = 30000;
const healSaidAt = new WeakMap<Runtime, number>();

/*
================
drinkForMp

A cast refused for want of MP: an MP drink at once, whatever the
auto-potion's line. A skill fighter stood refused with 3,000 MP potions in
the bag, its line at 30% (playtest, 2026-11-30). True when it drank.
================
*/
export function drinkForMp( rt: Runtime ): boolean {
	const slot = potionSlot( rt.client, "mp", false, s => rt.coolingItem( s ) );
	return slot !== undefined && rt.useItem( slot, false );
}

/*
================
knockdownRefused

A skill that wants a knocked-down target (reqc bit 0; its press admission
is server-only, skilladmit.go) refuses a standing one with 0x3006. Taken
for a lost target, it dropped target after target and left fields: a
quarter of a sword build's events (playtest, 2026-11-30). The client sees
no knockdown, so such a skill waits until the learned skills change. True
when the refusal was that.
================
*/
export function knockdownRefused(
	rt: Runtime,
	row: SkillMetadata | undefined,
	key: string,
	name: string,
	now: number
): boolean {
	if ( !row?.admit?.serverOnly ) return false;
	rt.benchAction(
		key,
		name,
		"it needs a knocked-down target",
		now + KNOCKDOWN_BENCH_MS,
		"skills",
		"the learned skills change"
	);
	return true;
}

/*
================
stallSeen

What a stalled hunter saw of its target, so the cause can be told apart:
an HP the client never learnt, a target out of reach, or no press at all
(sro-62, 2026-12-01: a sword build stalled on a third of its targets, on
a few species).
================
*/
export function stallSeen( h: HuntState, target: TrackedEntity, here: WorldPoint, now: number ): string {
	const away = target.pos ? `${Math.round( distance( here, target.pos ) )} units away` : "position unknown";
	const pressed = Math.max( h.lastCastAt ?? 0, h.lastAttackAt ?? 0 );
	const hp = target.hp === undefined ?
		"HP unknown" :
		target.maxHp ?
		`HP ${Math.round( (target.hp / target.maxHp) * 100 )}%` :
		`HP ${target.hp}`;
	return `${hp}, ${away}, last press ${pressed ? `${Math.round( (now - pressed) / 1000 )} s ago` : "never"}`;
}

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
	// A STR build attacks with its weapon's skills only; its force masteries
	// serve their buffs: an element's nuke does little on STR stats (owner,
	// 2026-12-01: "Đã chơi str thì chơi full skill của weapon, ko nên dùng các
	// skill của Force để tấn công, chỉ dùng các skill buff thôi").
	const str = savedBuild( this.deps.store, this.deps.character )?.stats === "str";
	const key = `${weapon}|${shield}|${str}|${plan.skills.join( "," )}|${learned.join( "," )}`;
	if ( key === this.autoRotationKey ) return this.autoRotation;
	const catalog = g?.skillCatalog ?? [];
	const forceAttack = ( id: number ) =>
		str && !!catalog.find( s => s.id === id )?.masteries?.some( m => !WEAPON_MASTERIES.has( m.ID ) );
	// Only skills the worn weapon can cast, by the rule the client's own
	// basic-attack pick uses (weapon kinds against the primary weapon):
	// a new Heuksal still holding the starter sword had every spear skill
	// refused and died (playtest, 2026-11-27). With none left the hunt
	// fights with normal attacks.
	// An attack is cast at a target; a buff or an imbue named among the
	// skills belongs in the plan's buffs (a second imbue is refused).
	const fits = ( id: number ) => {
		const row = catalog.find( s => s.id === id );
		if ( row && (!row.targetRequired || row.targetSelf || SUPPORT_LINE.test( row.name )) ) return false;
		return wornGearCasts( row, g?.inventory ?? [] );
	};
	const known = new Set( learned );
	// A bow's own lines first, the strongest first, then the rest: they cast
	// in about half the time of an element's nuke, with no long cooldown, and
	// the imbue rides every arrow. Measured on a level-79 INT archer: 1.95M
	// EXP a minute against 1.57M with the highest-level-first order (sro-94,
	// 2026-11-30).
	const bowFirst = ( s: { name: string; } ) => Number( weapon === BOW_KIND && BOW_LINE.test( s.name ) );
	const named = plan.skills.length ?
		plan.skills :
		catalog
			.filter( s =>
				known.has( s.id ) && s.trainable && !s.passive && s.targetRequired && !s.targetSelf &&
				!s.groundTarget && !SUPPORT_LINE.test( s.name )
			)
			.sort( ( a, b ) => bowFirst( b ) - bowFirst( a ) || b.level - a.level )
			.map( s => s.id );
	// Each line once, at the level learned.
	// Slow and freeze skills wait for self-defence (controlTick).
	const lines = [ ...new Set( named.map( id => this.currentSkill( id ) ) ) ].filter( id => !controlSkillKind( id ) );
	const wanted = lines.filter( id => !forceAttack( id ) ), forced = lines.filter( forceAttack );
	if ( forced.length && plan.skills.length ) {
		this.client.note(
			"hunt",
			`A STR build attacks with its weapon's skills: ${forced.length} force skill(s) kept for their buffs only`
		);
	}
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
