/*
===========================================================================

runtime-combat.ts - the hunt's fighting: targets, skills, loot, refusals, walls, attackers

Part of the runtime (runtime.ts), split by responsibility: each function
runs with the Runtime as its this, and the class binds it by name, so the
runtime's state stays in one place.

===========================================================================
*/
import { PLAIN_WINDOW } from "./farm";
import { nearestPlace, noteDrink, recallToTown } from "./actions";
import type { GroundPickQuery } from "@/engine/contracts/navigation";
import { equippedWeaponKind } from "@/engine/foundation/gameplay/press-admission";
import { skillCooldown } from "@/engine/foundation/gameplay/skill-cooldowns";
import { BERSERK_FULL, type TrackedEntity } from "./client";
import { distance, fromWorld, type WorldPoint } from "./geo";
import { leaveDeadGround } from "./runtime-field";
import { deadlySpecies } from "./runtime-escape";
import { dismountSoon } from "./mount";
import { MODE_EQUIPMENT, ownPets, pickupOn, petLoots } from "./pets";
import { lineTo, walkTo } from "./nav";
import { nameForCodename, nameForSkill } from "./names";
import { GENERIC_BENCH_MS, type Refusal, refusalMeaning, REFUSALS_TO_BENCH } from "./refusals";
import { pickupFilter, pickupWanted } from "./loot";
import { drinkForMp, holdFreshSkill, restBeforeNext } from "./runtime-control";
import { selfHealTick, STRONG_LEVELS, STRONG_RANKS } from "./runtime-control";
import { type HuntState, PICKUP_TRIES, shootingDry, TRIP_TIMEOUT_MS, workingPlan } from "./runtime-shared";
import type { Runtime } from "./runtime";

const CAST_GAP_MS = 900;
const BUFF_GAP_MS = 2500;
const REATTACK_MS = 4000;
// A pickup walks to the item first; give it this long before retrying.
const PICKUP_WAIT_MS = 5000;
// Rare gear on the ground the pet's mode leaves is said once per drop
// (leftForPet); the drops told are remembered up to LEFT_TOLD_MAX.
const RARE_GEAR_DROP = /^ITEM_(CH|EU)_.*_RARE/;
const LEFT_TOLD_MAX = 200;
// Drops land a moment after the kill: look for them before the next fight.
const DROP_SETTLE_MS = 1500;
const IMBUE_SKILL = /_GIGONGTA_/;
const TARGET_TIMEOUT_MS = 45000;
// A fight with no step taken (STALL_MOVED) and no HP off the target: after
// STALL_RETRY_MS, a little over one attack's swing, the hunter steps up to
// it for a clear shot, once per target, and attacks again; a target already
// stepped to, or still unhurt after STALL_GIVE_UP_MS, is left (stallTick).
const STALL_RETRY_MS = 2500;
const STALL_GIVE_UP_MS = 7000;
const STALL_MOVED = 1;
// Another player this close to a monster is taken to be fighting it.
const CONTESTED_RADIUS = 6;
// A target this close to a ranked monster the plan does not fight counts
// as this much farther away, so a clear target nearby is taken first.
const SHUNNED_RANK_RADIUS = 15;
const SHUNNED_RANK_PENALTY = 1000;
// Self-defence in a hunt: an attacker this near comes first. One far too
// strong (a giant or unique, or STRONG_LEVELS above) at under
// ESCAPE_HP_PCT is escaped instead: Berserk for speed, a return scroll,
// else the walk to town.
const SELF_DEFENCE_RADIUS = 25;
const BERSERK_CROWD = 3;
const BERSERK_CROWD_RADIUS = 15;
const BERSERK_GAP_MS = 3000;
// A skill the server refuses this often in a row rests this long: casting
// it every second only fills the log (playtest, 2026-11-27: a second imbue
// refused about 30 times a minute). The hunt fights on with the others.
const SKILL_REFUSALS_TO_REST = 2;
const SKILL_REST_MS = 60000;
// "Cast rejected: 5" is the server's cooldown refusal (0x3005): the skill is
// fine, only early, so it does not count towards a rest.
const COOLDOWN_REFUSAL = 5;
// Cast refusals answered for what they are (refusals.ts CAST_REFUSALS;
// owner, 2026-11-27: the AI repeated refused actions hundreds of times).
// Not learned, or refused for the worn gear: the skill waits until the
// learned skills or the weapon and shield change (at most
// CHANGE_BENCH_MS). A same or stronger effect on: until the effects
// change (at most OVERLAP_BENCH_MS). No ammunition: reload at once
// (reloadTick, AMMO_SHORT_MS) while the skill waits AMMO_BENCH_MS. A
// broken weapon: a repair errand, at most every REPAIR_GAP_MS. A wrong
// target: take another. The refusals of a passing state only rest it.
const NOT_LEARNED_REFUSAL = 3;
const NO_MP_REFUSAL = 4;
const WRONG_TARGET_REFUSAL = 6;
const OVERLAP_REFUSAL = 12;
const WRONG_GEAR_REFUSAL = 13;
const NO_AMMO_REFUSAL = 14;
const BROKEN_WEAPON_REFUSAL = 15;
const PASSING_CAST_REFUSALS: ReadonlySet<number> = new Set( [ 4, 7, 9, 19 ] );
const CHANGE_BENCH_MS = 30 * 60000;
// The server's refusal of an item used again before its cooldown ended.
const ITEM_COOLING_REFUSAL = 0x5b;
const OVERLAP_BENCH_MS = 10 * 60000;
const AMMO_BENCH_MS = 20000;
// An item's refusal comes this soon after its use ("Inventory rejected:
// 5" with the 0x300C of its skill).
const ITEM_REFUSAL_WINDOW_MS = 3000;
const ITEM_EFFECT_ON_REFUSAL = 5;
const BLOCKED_STEP_AFTER = 2;
const BLOCKED_SKIP_AFTER = 4;
// A target left for a wall is not fought back either for this long: a
// monster striking from behind a wall drew the self-defence back to it
// after every skip, two minutes of refused casts and no kill (playtest,
// 2026-11-27, North-Tiger Mt.).
const WALLED_ATTACKER_MS = 30000;
// Walls between the hunter and its targets (route service clip and route,
// owner's report 2026-11-27: a bow at the Qin-Shi tomb entrance picked
// monsters across ledges, one after another). The nearest LINE_CANDIDATES
// get a line check, fresh for LINE_FRESH_MS or until the hunter moves
// LINE_MOVED; a walled one counts its walk around, and one whose walk is
// over LINE_DETOUR_MAX times the straight distance, or has none, is left.
// WALLED_SKIPS left within WALLED_WINDOW_MS say the area is walled.
const LINE_CANDIDATES = 5;
const LINE_FRESH_MS = 5000;
const LINE_MOVED = 10;
const LINE_DETOUR_MAX = 3;
const WALLED_SKIPS = 3;
const WALLED_WINDOW_MS = 60000;
// This many within WALLED_MOVE_MS leave the area: the shots kept hitting
// walls while the hunt only said so (play, 2026-11-29).
const WALLED_MOVE_SKIPS = 8;
const WALLED_MOVE_MS = 3 * 60000;
// A pressed skill is not pressed again for its cooldown (at most this long)
// unless the server refuses it: the client drops its cooldown stand-in
// while the press waits behind an attack, and the second press drew
// "Cast rejected: 5" until the skill rested (playtest, 2026-11-27).
const PRESS_HOLD_MAX_MS = 10000;
const COOLDOWN_REFUSAL_HOLD_MS = 1500;

// ============================================================================
// hunt tick

/*
================
huntTick

Pick, buff, fight, loot, stay on the leash. One decision per tick.
================
*/
export function huntTick( this: Runtime, h: HuntState ) {
	const c = this.client, now = Date.now();
	const here = c.localPosition();
	if ( !here ) return;
	// A rider cannot fight: off the mount first (mount.ts). A self heal
	// comes before anything else at low HP (runtime-control.ts).
	if ( dismountSoon( c ) || selfHealTick( this ) || restBeforeNext( this, h, now ) ) return;
	const level = c.gameplay?.progression?.level;
	const all = c.tracked();
	// Out of a fight that is being lost comes before every errand, whoever
	// the current target is: a giant engaged at full HP was never fled
	// (review, 2026-11-29).
	if ( this.threatTick( h, all, here, level ?? 1, now ) ) return;
	if ( this.supplyTick( h, now ) || this.reloadTick( now ) ) return;
	this.syncQuickslots( h.plan );
	if ( !h.target ) this.petTick();
	if ( h.plan.stopAtLevel && level && level >= h.plan.stopAtLevel ) {
		return this.stopHunt( `reached level ${level}` );
	}
	if ( h.plan.maxMinutes && now - h.startedAt > h.plan.maxMinutes * 60000 ) return this.stopHunt( "time limit" );

	let target = all.find( e => e.gid === h.target );
	if ( h.target && (!target || target.hp === 0) ) {
		h.target = 0;
		target = undefined;
		h.lootUntil = now + DROP_SETTLE_MS;
	}
	if ( target && now - h.targetSince > TARGET_TIMEOUT_MS ) {
		// Unreachable or contested: give it up and remember not to retry.
		h.skipped.add( target.gid );
		h.target = 0;
		target = undefined;
	}
	this.spotTick( h, now );
	if ( this.widenTick( h, now, level ?? 1 ) ) return;
	// Self-defence first: a monster hitting the character (or its pet)
	// is fought before anything the hunt chose, whatever the area,
	// level or rank filters say (owner, 2026-11-27: a bow kept shooting
	// far monsters while one beat on it).
	const attacker = this.nearestAttacker( all, here.point );
	if ( attacker && attacker.gid !== h.target && !(target && this.attackers().has( target.gid )) ) {
		if ( !h.defending.has( attacker.gid ) ) {
			h.defending.add( attacker.gid );
			c.note( "hunt", `Attacked by ${attacker.name}: fighting back` );
		}
		h.target = attacker.gid;
		h.targetSince = now;
		h.idleSince = 0;
		h.patrolling = false;
		target = attacker;
		c.command( { kind: "select", gid: attacker.gid } );
		c.command( { kind: "attack", gid: attacker.gid } );
		h.lastAttackAt = now;
		return;
	}

	if ( !target ) {
		this.buildTick( now );
		this.outfitTick( now );
		if ( this.wardrobeTick( h, now ) ) return;
		this.speedTick( now );
		if ( this.wearTick( now ) ) return;
		if ( this.bagTick( h, now ) ) return;
		this.questTick( h, now );
		this.areaTick( h, now, level ?? 1 );
	}
	if ( !target && h.plan.loot && this.lootTick( h, all, here.point, now ) ) return;

	if ( !target ) {
		if ( this.fireShieldTick( h, now ) ) return;
		if ( this.buffTick( h, now ) ) return;
		this.checkLines( all, here.point, h );
		const next = this.pickTarget( all, here.point, h, level ?? 1 );
		if ( !next ) {
			this.patrolTick( h, here.point, here.height, now );
			return;
		}
		h.idleSince = 0;
		h.patrolling = false;
		h.target = next.gid;
		h.targetSince = now;
		c.command( { kind: "select", gid: next.gid } );
		c.command( { kind: "attack", gid: next.gid } );
		h.lastAttackAt = now;
		return;
	}

	if ( this.stallTick( h, target, here.point, now ) ) return;
	this.berserkTick( target, all );
	if ( this.imbueTick( h ) ) return;
	if ( now - h.lastCastAt > CAST_GAP_MS ) {
		if ( this.controlTick( h, target, level ?? 1, now ) ) return;
		const skill = this.readySkill( this.attackSkills( h.plan ) );
		if ( skill !== undefined ) {
			this.pressSkill( skill, target.gid );
			h.lastCastAt = now;
			h.lastAttackAt = now;
			return;
		}
	}
	if ( now - h.lastAttackAt > REATTACK_MS ) {
		c.command( { kind: "attack", gid: target.gid } );
		h.lastAttackAt = now;
	}
}

/*
================
stallTick

The hunter neither moves nor hurts its target: something is wrong (owner,
2026-11-28: standing still without attacking must be seen and handled at
once; the hunt waited TARGET_TIMEOUT_MS on a target no shot reached).
Mostly the shot is blocked with no word from the server: 39 stalls of 7 s
in half an hour (play, 2026-11-29), so the hunter now closes in first, then
leaves the target and notes it as stuck. True when it stepped or left.
================
*/
export function stallTick(
	this: Runtime,
	h: HuntState,
	target: TrackedEntity,
	here: WorldPoint,
	now: number
): boolean {
	const s = h.stall;
	if ( !s || s.gid !== target.gid || s.hp !== target.hp || distance( here, s.at ) > STALL_MOVED ) {
		h.stall = { gid: target.gid, hp: target.hp, at: here, since: now, retried: false };
		return false;
	}
	const still = now - s.since;
	// Closed in on it once already and still no hurt: waiting longer is waste.
	const stepped = h.steppedTo === target.gid;
	if ( still >= STALL_GIVE_UP_MS || stepped && still >= STALL_RETRY_MS ) {
		h.skipped.add( target.gid );
		this.walledUntil.set( target.gid, now + WALLED_ATTACKER_MS );
		h.target = 0;
		h.stall = null;
		this.client.note(
			"stuck",
			`No damage on ${target.name} for ${
				Math.round( still / 1000 )
			} s while standing still: taking another target`
		);
		// Shots missed for want of arrows say nothing about the ground.
		if ( !shootingDry( this.client.gameplay?.inventory ?? [] ) ) leaveDeadGround( this, h, here, now );
		return true;
	}
	if ( !s.retried && still >= STALL_RETRY_MS ) {
		h.stall = { gid: target.gid, hp: target.hp, at: here, since: now, retried: true };
		h.steppedTo = target.gid;
		// The next stall counts from the step; the attack follows when the
		// walker stands again (huntTick).
		h.lastAttackAt = 0;
		void this.stepAround( h, target );
		return true;
	}
	return false;
}

/*
================
buffTick

Keep the plan's buffs up between fights: a buff skill not among the
active buff slots is cast on the character.
================
*/
export function buffTick( this: Runtime, h: HuntState, now: number ): boolean {
	const buffs = this.usableBuffs( h.plan );
	if ( !buffs.length || now - h.lastBuffAt < BUFF_GAP_MS ) return false;
	const active = new Set(
		(this.client.gameplay?.buffSlots ?? []).filter( s => s.state === "active" ).map( s => s.effect.skill )
	);
	// The speed skill waits while another speed effect runs (a scroll's):
	// the server refuses it as already in use.
	const speed = this.speedSkill(), fast = this.speedRunning();
	const missing = buffs.filter( id => !active.has( id ) && !(id === speed && fast) );
	const ready = this.readySkill( missing );
	if ( ready === undefined ) return false;
	this.pressSkill( ready );
	h.lastBuffAt = now;
	return true;
}

/*
================
imbueTick

An imbue lasts seconds (Fire's runs 5 and is ready again in 5), so it is
pressed again whenever it lapses, in a fight too: it carries much of an INT
archer's damage (play, 2026-11-28). True when it pressed.
================
*/
export function imbueTick( this: Runtime, h: HuntState ): boolean {
	const catalog = this.client.gameplay?.skillCatalog ?? [];
	const active = new Set(
		(this.client.gameplay?.buffSlots ?? []).filter( s => s.state === "active" ).map( s => s.effect.skill )
	);
	const lapsed = this.usableBuffs( h.plan ).filter( id =>
		!active.has( id ) && IMBUE_SKILL.test( catalog.find( s => s.id === id )?.name ?? "" )
	);
	const ready = this.readySkill( lapsed );
	if ( ready === undefined ) return false;
	this.pressSkill( ready );
	return true;
}

/*
================
lootTick

True while looting holds the character: a pickup on its way, or drops
still settling after a kill. A pickup is done when the item is gone;
one that does not finish in PICKUP_WAIT_MS is retried, then skipped.
================
*/
export function lootTick( this: Runtime, h: HuntState, all: TrackedEntity[], here: WorldPoint, now: number ): boolean {
	if ( h.picking ) {
		if ( !all.some( e => e.gid === h.picking ) ) {
			h.picking = 0;
		} else if ( now - h.pickingSince < PICKUP_WAIT_MS ) {
			return true;
		} else {
			h.picking = 0;
		}
	}
	const item = this.nearestLoot( all, here, h );
	if ( item ) {
		this.client.command( { kind: "pickup", gid: item.gid } );
		h.pickupTries.set( item.gid, (h.pickupTries.get( item.gid ) ?? 0) + 1 );
		h.picking = item.gid;
		h.pickingSince = now;
		return true;
	}
	return now < h.lootUntil;
}

/*
================
pickTarget

The nearest monster in the area the plan allows: name filters, level
and rank limits, and not one another player is already fighting
(someone standing on it, or wounded before we touched it).
================
*/
export function pickTarget(
	this: Runtime,
	all: TrackedEntity[],
	here: WorldPoint,
	h: HuntState,
	level: number
): TrackedEntity | undefined {
	const want = h.plan.targets.map( t => t.toLowerCase() ), avoid = h.plan.avoid.map( t => t.toLowerCase() );
	const players = h.plan.avoidContested ? all.filter( e => e.kind === "player" ) : [];
	// Ranked monsters the plan does not fight: a plain monster beside one
	// pulls it in, so such targets come last (playtest, 2026-11-27: a
	// level-1 character died to the champion next to its target).
	const shunned = all.filter( e =>
		e.kind === "monster" && e.hp !== 0 && !!e.rank && !h.plan.ranks.includes( e.rank )
	);
	let best: TrackedEntity | undefined, bestDistance = Infinity;
	// The Sun set takes stronger monsters than the plan's ceiling (farm.ts).
	const window = this.farmWindowNow( level );
	// A full-INT build farms nothing above itself (int-farm.ts); a fight on
	// the way still answers whatever strikes.
	const above = window.capped && !h.returnTo ?
		Math.min( 0, h.plan.maxLevelAbove ) :
		window.above > PLAIN_WINDOW.above ?
		Math.max( window.above, h.plan.maxLevelAbove ) :
		h.plan.maxLevelAbove;
	// A fight on the way answers whoever strikes and no one else: fighting
	// all that stood near, in a field that respawns, never got a walk there
	// (playtest, 2026-11-30).
	const striking = h.returnTo ? this.attackers() : undefined, deadly = deadlySpecies( this );
	for ( const e of all ) {
		if ( e.kind !== "monster" || e.hp === 0 || h.skipped.has( e.gid ) ) continue;
		if ( striking && !striking.has( e.gid ) && !h.defending.has( e.gid ) ) continue;
		// Left for a wall a moment ago, by this hunt or the one before.
		if ( (this.walledUntil.get( e.gid ) ?? 0) > Date.now() ) continue;
		if ( distance( e.pos, h.plan.center ) > h.reach ) continue;
		if ( e.level !== undefined && e.level > level + above ) continue;
		if ( e.rank && (!h.plan.ranks.includes( e.rank ) || deadly.has( e.raw.refObjId )) ) continue;
		const label = e.search;
		if ( want.length && !want.some( w => label.includes( w ) ) ) continue;
		if ( avoid.some( a => label.includes( a ) ) ) continue;
		if ( h.plan.avoidContested ) {
			if ( players.some( p => distance( p.pos, e.pos ) <= CONTESTED_RADIUS ) ) continue;
			if ( e.hp !== undefined && e.maxHp && e.hp < e.maxHp ) continue;
		}
		const crowded = shunned.some( r => distance( r.pos, e.pos ) <= SHUNNED_RANK_RADIUS );
		// A walled target counts its walk around, or is left when the
		// walk is far longer than the line or there is none.
		const straight = distance( e.pos, here ), line = this.lines.get( e.gid );
		let reach = straight;
		if ( line && !line.clear ) {
			if ( line.route === undefined || line.route > LINE_DETOUR_MAX * Math.max( straight, 1 ) ) continue;
			reach = line.route;
		}
		const d = reach + (crowded ? SHUNNED_RANK_PENALTY : 0);
		if ( d < bestDistance ) {
			best = e;
			bestDistance = d;
		}
	}
	return best;
}

/*
================
nearestLoot

The nearest drop worth picking by hand. While a pick-up pet is out
with its pickup on, none: the pet loots what its mode and its item list
name and the rest stays where it fell (owner, 2026-11-27: the character
chased drops beside its rabbit); gear worth a look that the pet's mode
skips is noted once instead (leftForPet). Without one, only the owner's
pickup list (loot.ts pickupWanted: gold, gear, herbs, elixirs, the worn
bow's ammunition, a quest's own drop).
================
*/
export function nearestLoot(
	this: Runtime,
	all: TrackedEntity[],
	here: WorldPoint,
	h: HuntState
): TrackedEntity | undefined {
	const c = this.client;
	if ( ownPets( c ).some( p => pickupOn( p.commandMode ) ) ) {
		this.leftForPet( all, here, h );
		return undefined;
	}
	const filter = pickupFilter( equippedWeaponKind( c.gameplay?.inventory ?? [] ) );
	let best: TrackedEntity | undefined, bestDistance = Infinity;
	for ( const e of all ) {
		if ( !e.raw.groundItem ) continue;
		if ( (h.pickupTries.get( e.gid ) ?? 0) >= PICKUP_TRIES ) continue;
		if ( !pickupWanted( e.raw.groundItem.typeFlags, filter ) ) continue;
		const d = distance( e.pos, here );
		if ( d <= h.plan.lootRadius && d < bestDistance ) {
			best = e;
			bestDistance = d;
		}
	}
	return best;
}

/*
================
leftForPet

A rare piece of gear on the ground that the pet's mode leaves (gear off,
pets.ts DEFAULT_PICKUP): said once per drop with the call that picks
it, so the model or the owner decides. The character does not go.
================
*/
export function leftForPet( this: Runtime, all: TrackedEntity[], here: WorldPoint, h: HuntState ) {
	if ( petLoots( this.client.gameplay?.cosRecords ) & MODE_EQUIPMENT ) return;
	for ( const e of all ) {
		const codename = e.codename ?? "";
		if ( !e.raw.groundItem || !RARE_GEAR_DROP.test( codename ) || this.leftTold.has( e.gid ) ) continue;
		if ( distance( e.pos, here ) > h.plan.lootRadius ) continue;
		this.leftTold.add( e.gid );
		if ( this.leftTold.size > LEFT_TOLD_MAX ) this.leftTold.delete( this.leftTold.values().next().value! );
		this.client.note(
			"loot",
			`A rare ${
				nameForCodename( codename )
			} lies on the ground; the pet does not pick gear: sro_pickup gid=${e.gid} takes it`
		);
	}
}

/*
================
readySkill

The first listed skill that is learned, off cooldown and affordable.
================
*/
/*
================
skillRefused

The server refused the last cast: after SKILL_REFUSALS_TO_REST in a row
that skill rests for SKILL_REST_MS (readySkill skips it).
================
*/
export function skillRefused( this: Runtime, now: number, code: number ) {
	const id = this.lastCastSkill;
	// A cast refused as the character dies says nothing of the skill: one
	// benched the main attack "until the learned skills change" (playtest,
	// 2026-11-30).
	if ( !id || this.client.isDead() || this.client.localVitals()?.hp === 0 ) return;
	if ( code === COOLDOWN_REFUSAL ) {
		this.pressHeldUntil.set(
			id,
			Math.max( this.pressHeldUntil.get( id ) ?? 0, now + COOLDOWN_REFUSAL_HOLD_MS )
		);
		return;
	}
	// Refused for another reason: the press started no cooldown.
	this.pressHeldUntil.delete( id );
	if ( code === NO_MP_REFUSAL && drinkForMp( this ) ) return;
	const row = this.client.gameplay?.skillCatalog?.find( s => s.id === id );
	const key = `skill:${id}`, name = `skill ${nameForSkill( row?.name ) || id}`;
	const meaning = code >= 0 ? refusalMeaning( { family: "cast", code } ) : "";
	// Refusals that say what must change first: the skill waits for it.
	switch ( code ) {
		case NOT_LEARNED_REFUSAL:
			if ( holdFreshSkill( this, id, now ) ) return;
			return this.benchAction(
				key,
				name,
				meaning,
				now + CHANGE_BENCH_MS,
				"skills",
				"the learned skills change"
			);
		case OVERLAP_REFUSAL:
			return this.benchAction( key, name, meaning, now + OVERLAP_BENCH_MS, "buffs", "the effects on change" );
		case WRONG_GEAR_REFUSAL:
			return this.benchAction(
				key,
				name,
				meaning,
				now + CHANGE_BENCH_MS,
				"gear",
				"the weapon or shield changes"
			);
		case NO_AMMO_REFUSAL:
			// Reload at once (reloadTick); the skill waits a moment.
			this.ammoShortAt = now;
			this.bench.put( key, now + AMMO_BENCH_MS );
			return;
		case BROKEN_WEAPON_REFUSAL:
			return this.weaponBroken( now );
		case WRONG_TARGET_REFUSAL:
			return this.targetLost();
	}
	const count = (this.skillRefusals.get( id ) ?? 0) + 1;
	this.skillRefusals.set( id, count );
	// A refusal of a passing state (MP, HP, range, a stun) only rests it.
	if ( code >= 0 && !PASSING_CAST_REFUSALS.has( code ) ) {
		const streak = this.ledger.count( key, `cast:${code}`, now );
		if ( streak >= REFUSALS_TO_BENCH ) return this.genericBench( key, name, meaning, streak, now );
	}
	if ( count < SKILL_REFUSALS_TO_REST ) return;
	this.skillRefusals.delete( id );
	this.skillRestUntil.set( id, now + SKILL_REST_MS );
	this.client.note(
		"hunt",
		`${name[0].toUpperCase()}${name.slice( 1 )} keeps being refused${
			meaning ? ` (${meaning})` : ""
		}: resting it for ${SKILL_REST_MS / 1000} s`
	);
}

/*
================
answerRefusal

One refusal from the server, answered for what it is. An item's skill
is refused as a cast (action/skillitemuse.go: 0x300C with the item-use
failure), so a refusal right after an item use, newer than the last
press, is the item's. Shops and pickups answer their own (actions.ts,
the pickup check in tick). True when it was a skill's or an item's.
================
*/
export function answerRefusal( this: Runtime, r: Refusal, now: number ): boolean {
	const use = this.lastItemUse;
	if ( use && now - use.at <= ITEM_REFUSAL_WINDOW_MS && use.at >= this.lastCastAt ) {
		if ( r.family === "inventory" || r.code === OVERLAP_REFUSAL ) {
			this.itemRefused( use.codename, r, now );
			return true;
		}
	}
	if ( r.family !== "cast" ) return false;
	this.skillRefused( now, r.code );
	return true;
}

/*
================
itemRefused

An item the runtime used was refused: one whose effect is already on
waits until the effects change; one still cooling down is only early and
never counts (three such refusals benched an HP grain for 10 minutes beside
a giant: playtest, 2026-11-29); anything else refused again and again is
benched (genericBench). Items are asked through useItem, which
reads the bench.
================
*/
export function itemRefused( this: Runtime, codename: string, r: Refusal, now: number ) {
	const key = `item:${codename}`, name = nameForCodename( codename ) ?? codename;
	if (
		(r.family === "cast" && r.code === OVERLAP_REFUSAL) ||
		(r.family === "inventory" && r.code === ITEM_EFFECT_ON_REFUSAL)
	) {
		const meaning = refusalMeaning( { family: "cast", code: OVERLAP_REFUSAL } );
		return this.benchAction( key, name, meaning, now + OVERLAP_BENCH_MS, "buffs", "the effects on change" );
	}
	if ( r.family === "inventory" && r.code === ITEM_COOLING_REFUSAL ) return;
	const streak = this.ledger.count( key, `${r.family}:${r.code}`, now );
	if ( streak >= REFUSALS_TO_BENCH ) this.genericBench( key, name, refusalMeaning( r ), streak, now );
}

/*
================
benchAction

Leave an action alone until condition's fingerprint changes (or until
the time), saying so once per action and cause.
================
*/
export function benchAction(
	this: Runtime,
	key: string,
	name: string,
	meaning: string,
	until: number,
	condition: string,
	change: string
) {
	this.bench.put( key, until, { name: condition, fingerprint: this.fingerprint( condition ) } );
	const told = `${key}:${condition}`;
	if ( this.benchTold.has( told ) ) return;
	this.benchTold.add( told );
	this.client.note( "hunt", `Refused (${meaning}): leaving ${name} alone until ${change}` );
}

/*
================
genericBench

REFUSALS_TO_BENCH refusals in a row with one code and no answer of its
own: GENERIC_BENCH_MS on the bench, and one alert for the model and
the owner.
================
*/
export function genericBench( this: Runtime, key: string, name: string, meaning: string, streak: number, now: number ) {
	this.bench.put( key, now + GENERIC_BENCH_MS );
	this.ledger.clear( key );
	this.client.note(
		"alert",
		`Refused ${streak}× (${meaning}): stopped ${name} for ${GENERIC_BENCH_MS / 60000} min`
	);
}

/*
================
useItem

Use a bag item for the runtime, unless a refusal benched it
(itemRefused). Potions pass benchable false: the bench never keeps
one from a character in danger. True when the use was sent.
================
*/
export function useItem( this: Runtime, slot: number, benchable = true ): boolean {
	const item = (this.client.gameplay?.inventory ?? []).find( i => i.slot === slot );
	const codename = item?.codename ?? "";
	if ( benchable && codename && this.bench.benched( `item:${codename}`, Date.now(), this.fingerprint ) ) {
		return false;
	}
	this.client.command( { kind: "item-use", slot } );
	noteDrink( this.client, codename );
	if ( codename ) this.lastItemUse = { codename, at: Date.now() };
	return true;
}

/*
================
targetLost

The server cannot find the hunt's target ("Cannot find target", or a
cast refused for the target): leave it and take another.
================
*/
export function targetLost( this: Runtime ) {
	const h = this.hunt;
	if ( !h?.target ) return;
	h.skipped.add( h.target );
	h.target = 0;
}

/*
================
lineBlocked

The server refused an attack on the hunt's target because something
stands in the line: step up to the target, then give it up for
another.
================
*/
export function lineBlocked( this: Runtime ) {
	const h = this.hunt, c = this.client;
	if ( !h?.target ) return;
	if ( this.blockedTarget !== h.target ) {
		this.blockedTarget = h.target;
		this.blockedCount = 0;
	}
	this.blockedCount++;
	// The refused press started no cooldown: it may go again.
	this.pressHeldUntil.delete( this.lastCastSkill );
	const target = c.tracked().find( e => e.gid === h.target ), here = c.localPosition();
	if ( !target || !here || this.blockedCount >= BLOCKED_SKIP_AFTER ) {
		this.wallSkipped( h, h.target, target?.name );
		return;
	}
	if ( this.blockedCount >= BLOCKED_STEP_AFTER ) void this.stepAround( h, target );
}

/*
================
stepAround

A target behind something: walk the route service's way around (its
first corner), not a straight click into the wall; leave it at once when
there is no way or the way is far longer than the line.
================
*/
export async function stepAround( this: Runtime, h: HuntState, target: TrackedEntity ) {
	const c = this.client, here = c.localPosition();
	if ( !here ) return;
	const line = await lineTo( c, this.deps.nav, target.pos ).catch( () => undefined );
	if ( this.hunt !== h || h.target !== target.gid ) return;
	const straight = distance( here.point, target.pos );
	if (
		line && !line.clear &&
		(!line.corner || (line.route ?? Infinity) > LINE_DETOUR_MAX * Math.max( straight, 1 ))
	) {
		this.wallSkipped( h, target.gid, target.name );
		return;
	}
	const to = line && !line.clear && line.corner ? line.corner : target.pos;
	c.command( { kind: "move", destination: fromWorld( to.x, to.y, here.height ) } );
}

/*
================
wallSkipped

Leave a target for a wall; WALLED_SKIPS of them within WALLED_WINDOW_MS
say the hunting area itself is walled.
================
*/
export function wallSkipped( this: Runtime, h: HuntState, gid: number, name?: string ) {
	const now = Date.now();
	h.skipped.add( gid );
	if ( h.target === gid ) h.target = 0;
	for ( const [walled, until] of this.walledUntil ) if ( until <= now ) this.walledUntil.delete( walled );
	this.walledUntil.set( gid, now + WALLED_ATTACKER_MS );
	this.client.note( "hunt", `Something blocks the line to ${name ?? "the target"}: taking another target` );
	this.wallSkips = [ ...this.wallSkips.filter( t => now - t < WALLED_MOVE_MS ), now ];
	if ( this.wallSkips.length >= WALLED_MOVE_SKIPS && !h.plan.stay && !h.plan.targets.length && !this.unsticking ) {
		this.wallSkips = [];
		this.client.note( "hunt", "The shots keep hitting walls here: leaving the area" );
		void this.leaveStuckArea( h );
		return;
	}
	if ( this.wallSkips.filter( t => now - t < WALLED_WINDOW_MS ).length >= WALLED_SKIPS && !this.warnedWalled ) {
		this.warnedWalled = true;
		this.client.note(
			"hunt",
			"Many targets here stand behind walls: move the hunt centre to open ground (sro_guide topic=hunt)"
		);
	}
}

/*
================
checkLines

Start line checks for the nearest LINE_CANDIDATES monsters in the area
whose verdict is missing or stale; pickTarget reads the verdicts.
================
*/
export function checkLines( this: Runtime, all: readonly TrackedEntity[], here: WorldPoint, h: HuntState ) {
	if ( !this.deps.nav?.available() ) return;
	const now = Date.now();
	const near = all
		.filter( e =>
			e.kind === "monster" && e.hp !== 0 && !h.skipped.has( e.gid ) &&
			distance( e.pos, h.plan.center ) <= h.reach
		)
		.sort( ( a, b ) => distance( a.pos, here ) - distance( b.pos, here ) )
		.slice( 0, LINE_CANDIDATES );
	for ( const e of near ) {
		const known = this.lines.get( e.gid );
		if ( known && now - known.at < LINE_FRESH_MS && distance( known.from, here ) < LINE_MOVED ) continue;
		if ( this.lineChecks.has( e.gid ) ) continue;
		this.lineChecks.add( e.gid );
		void lineTo( this.client, this.deps.nav, e.pos )
			.then( line => {
				if ( line ) this.lines.set( e.gid, { ...line, at: Date.now(), from: here } );
			} )
			.catch( () => undefined )
			.finally( () => this.lineChecks.delete( e.gid ) );
	}
}

/*
================
attackers

The gids whose casts now in flight strike the character or one of its
pets (gameplay.casts: caster, target and the results' targets).
================
*/
export function attackers( this: Runtime ): Set<number> {
	const g = this.client.gameplay, me = this.client.localGid();
	const pets = new Set( (g?.cosRecords ?? []).map( r => r.gid ) );
	const mine = ( gid: number ) => gid === me || pets.has( gid );
	const out = new Set<number>();
	for ( const cast of g?.casts ?? [] ) {
		if ( !cast.caster || mine( cast.caster ) ) continue;
		if ( mine( cast.target ) || (cast.results ?? []).some( r => mine( r.target ) ) ) out.add( cast.caster );
	}
	return out;
}

/*
================
nearestAttacker

The nearest live monster striking the character or its pet, within
SELF_DEFENCE_RADIUS, and not one just left for a wall
(WALLED_ATTACKER_MS).
================
*/
export function nearestAttacker(
	this: Runtime,
	all: readonly TrackedEntity[],
	here: WorldPoint
): TrackedEntity | undefined {
	const striking = this.attackers();
	if ( !striking.size ) return undefined;
	const now = Date.now();
	let best: TrackedEntity | undefined, bestDistance = Infinity;
	for ( const e of all ) {
		if ( e.kind !== "monster" || e.hp === 0 || !striking.has( e.gid ) ) continue;
		if ( (this.walledUntil.get( e.gid ) ?? 0) > now ) continue;
		const d = distance( e.pos, here );
		if ( d <= SELF_DEFENCE_RADIUS && d < bestDistance ) {
			best = e;
			bestDistance = d;
		}
	}
	return best;
}

/*
================
fireBerserk

Fire a full Berserk gauge, saying why; false when it is not full (or
was just fired, or the character is dead).
================
*/
export function fireBerserk( this: Runtime, why: string ): boolean {
	const c = this.client, now = Date.now();
	if ( c.berserkGauge() < BERSERK_FULL || now - this.berserkAt < BERSERK_GAP_MS || c.isDead() ) return false;
	c.command( { kind: "berserk" } );
	this.berserkAt = now;
	c.note( "hunt", `Berserk: ${why}` );
	return true;
}

/*
================
berserkTick

In a fight with a full gauge: fire into a crowd around the target, or
at a ranked target.
================
*/
export function berserkTick( this: Runtime, target: TrackedEntity, all: readonly TrackedEntity[] ) {
	this.damageScroll( target );
	if ( this.client.berserkGauge() < BERSERK_FULL ) return;
	const crowd =
		all.filter( e => e.kind === "monster" && e.hp !== 0 && distance( e.pos, target.pos ) <= BERSERK_CROWD_RADIUS )
			.length;
	if ( crowd >= BERSERK_CROWD ) {
		this.fireBerserk( `${crowd} monsters around ${target.name}` );
	} else if ( target.rank && STRONG_RANKS.has( target.rank ) ) {
		this.fireBerserk( `${target.rank} ${target.name}` );
	}
}

/*
================
pressSkill

Cast a skill (at gid, at a pick ray's ground point, or on oneself) and
hold it for its cooldown, so a press still waiting behind an attack is not
sent twice.
================
*/
export function pressSkill( this: Runtime, id: number, gid?: number, query?: GroundPickQuery ) {
	this.client.command( {
		kind: "skill",
		skillId: id,
		...(gid === undefined ? {} : { gid }),
		...(query ? { query } : {})
	} );
	this.lastCastSkill = id;
	this.lastCastAt = Date.now();
	const cooldown = this.client.gameplay?.skillCatalog?.find( s => s.id === id )?.cooldownMs ?? 0;
	if ( cooldown > 0 ) this.pressHeldUntil.set( id, Date.now() + Math.min( cooldown, PRESS_HOLD_MAX_MS ) );
}

/*
================
currentSkill

The learned level of a skill's line: a plan made with Spear Pierce
level 1 (41) casts level 2 (701) once it is learned. Without this the
hunt went on pressing the old level, which the server answered
"unknown skill", or fell back to normal attacks (playtest, 2026-11-27).
================
*/
export function currentSkill( this: Runtime, id: number ): number {
	const g = this.client.gameplay;
	const catalog = g?.skillCatalog ?? [];
	const row = catalog.find( s => s.id === id );
	if ( !row?.group ) return id;
	const learned = new Set( g?.skills ?? [] );
	let best = learned.has( id ) ? row : undefined;
	for ( const s of catalog ) {
		if ( s.group === row.group && learned.has( s.id ) && (!best || s.level > best.level) ) best = s;
	}
	return best?.id ?? id;
}

export function readySkill( this: Runtime, rotation: readonly number[] ): number | undefined {
	const g = this.client.gameplay;
	if ( !g ) return undefined;
	const learned = new Set( g.skills ?? [] );
	const now = this.client.simTimeMs;
	const mp = this.client.localVitals()?.mp ?? Infinity, wallNow = Date.now();
	for ( const id of rotation ) {
		const meta = g.skillCatalog?.find( s => s.id === id );
		if (
			!learned.has( id ) || skillCooldown( g.skillCooldowns ?? [], id, meta?.cooldownGroup ?? 0, now ) ||
			(this.skillRestUntil.get( id ) ?? 0) > wallNow ||
			(this.pressHeldUntil.get( id ) ?? 0) > wallNow ||
			this.bench.benched( `skill:${id}`, wallNow, this.fingerprint )
		) continue;
		if ( meta?.mp !== undefined && meta.mp > mp ) continue;
		return id;
	}
	return undefined;
}
