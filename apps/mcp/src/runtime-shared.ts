/*
===========================================================================

runtime-shared.ts - what the runtime's modules have in common

Constants, types and small functions that more than one of the runtime's
modules (runtime.ts and runtime-*.ts) read.

===========================================================================
*/
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { equippedWeaponKind } from "@/engine/foundation/gameplay/press-admission";
import { type WorldPoint } from "./geo";
import { AMMO_CODENAMES } from "./loot";
import { experienceToLevel } from "./names";
import type { HuntPlan, Goal, Runtime } from "./runtime";

export const TICK_MS = 300;
export const PICKUP_TRIES = 2;
export const TRIP_TIMEOUT_MS = 240000;
export const LEAVE_TOWN_DEFAULT = { npc: "Herbalist", item: "hp-potion", quantity: 20 } as const;
// A trip buys about this many minutes of potions at the measured burn.
export const SUPPLY_TRIP_MINUTES = 10;
export const SUPPLY_TRIP_MAX = 100;
export const SUPPLY_TRIP_ROUNDS = 3;
// Weapons that shoot (their kind, TID4): what they load, and how to buy
// more. The secondary socket holds the stack (equiproster.go gives a new
// bow 250 starter arrows there); arrows bought or looted land in the bag
// and are not loaded on their own (playtest, 2026-11-27: a bow hunt fired
// 30 refused shots with 340 arrows in the bag).
// The Item Mall sells a 10,000-arrow quiver (and the same for bolts) for 8
// silk, the same ammunition kind (TID 3/3/4/1 and 3/3/4/2): loaded like
// arrows, and bought in the field instead of a walk (owner, 2026-11-27).
export const AMMUNITION: Readonly<
	Record<number, { readonly codename: RegExp; readonly item: string; readonly mall: string; }>
> = {
	6: { codename: AMMO_CODENAMES[6], item: "arrow", mall: "ITEM_MALL_QUIVER" },
	12: { codename: AMMO_CODENAMES[12], item: "bolt", mall: "ITEM_MALL_BOLT" }
};
export const AMMO_SLOT = 7;
// The default HP potion line (Runtime.potion) rises to HIGH_HP_LINE from
// HIGH_HP_LEVEL: a level-50 hybrid in light armour fell to 13% between two
// drinks against a group (playtest, 2026-11-30). Another line, the
// player's, is kept as set.
const DEFAULT_HP_LINE = 50;
const HIGH_HP_LEVEL = 45;
const HIGH_HP_LINE = 65;

export function hpLine( set: number, level: number ): number {
	return set === DEFAULT_HP_LINE && level >= HIGH_HP_LEVEL ? HIGH_HP_LINE : set;
}
// The last normal kills the hunt's casts a kill are told from (huntRates).
const RATE_KILLS = 20;

/*
================
huntRates

The hunt's pace for the status: minutes, kills, EXP a minute (and the share
of the level it is), and the casts each of the last normal kills took. A
full-INT farm is tuned by them: one cast a kill farms fastest (owner,
2026-11-30).
================
*/
export function huntRates( rt: Runtime, h: HuntState, minutes: number ): string {
	const c = rt.client, kills = `${minutes.toFixed( 1 )} min, ${c.kills - h.killsAtStart} kills`;
	const exp = c.expGained - h.expAtStart, level = c.gameplay?.progression?.level;
	const need = level ? experienceToLevel( level ) : undefined;
	const rate = minutes >= 1 ?
		`, ${Math.round( exp / minutes )} EXP/min${
			need ? ` (${(exp / minutes / need * 100).toFixed( 1 )}% of the level)` : ""
		}` :
		"";
	const recent = (c.normalKills ?? []).slice( -RATE_KILLS ).filter( k => k.hits > 0 );
	if ( !recent.length ) return `${kills}${rate}`;
	const casts = recent.reduce( ( sum, k ) => sum + k.hits, 0 ) / recent.length;
	const once = recent.filter( k => k.hits <= 1 ).length;
	return `${kills}${rate}, ${casts.toFixed( 1 )} casts a kill (${once} of the last ${recent.length} in one)`;
}
// Fewer loaded than this, with a bigger stack in the bag: topped up before it
// runs out (runtime-supplies.ts reloadTick). An archer ran down to 11 with
// 3,450 in the bag, its shots stopped, and the hunt read the field as walled
// and stopped (playtest, 2026-11-30).
export const AMMO_LOW = 100;

/*
================
shootingDry

A bow or crossbow worn with fewer than AMMO_LOW loaded: its missed shots
say nothing about the ground (leaveDeadGround).
================
*/
export function shootingDry( inventory: readonly InventoryItem[] ): boolean {
	if ( !AMMUNITION[equippedWeaponKind( inventory )] ) return false;
	return (inventory.find( i => i.slot === AMMO_SLOT )?.quantity ?? 0) < AMMO_LOW;
}
// Automatic supply trips (rules, reflexes) keep this share of the gold for
// teleports and repairs; an explicit sro_shop_buy spends as asked.
export const SUPPLY_KEEP_GOLD = 0.25;
// The Cold force's Snow Shield lines: they pay damage taken with MP.
export const SNOW_SHIELD = /^SKILL_CH_COLD_SHIELD_/;
// The task that walks a hunt to its area (startHunt).
export const WALK_TASK = "walk to the hunting area";
// A hunt stopped for a walk the model asked for (context.ts pauseHunt).
export const WALKED_REASON = /^asked to walk/;

export interface HuntState {
	readonly plan: HuntPlan;
	readonly startedAt: number;
	readonly killsAtStart: number;
	readonly expAtStart: number;
	// HP potions when the hunt began: a trip that could buy no more than
	// this (a thin purse) is not walked again until some are used.
	readonly potionsAtStart: number;
	// Resting for HP with no potions and no gold (supplyTick), and the HP
	// when the rest began: a drop means something attacks.
	resting: boolean;
	restHp: number;
	target: number;
	targetSince: number;
	lastAttackAt: number;
	lastCastAt: number;
	lastBuffAt: number;
	readonly skipped: Set<number>;
	// Attackers already told ("Attacked by X"), once each.
	readonly defending: Set<number>;
	// The last target a control skill was cast at (runtime-control.ts).
	held?: { readonly gid: number; readonly at: number; };
	// The target a stall already stepped up to (stallTick).
	steppedTo?: number;
	// A step toward the target still walking: presses wait (runtime-stall.ts).
	stepHold?: { readonly until: number; started: boolean; };
	// The strong monster being kited (runtime-escape.ts), the rounds each
	// one has had with its HP then, and when each monster last struck.
	kite?: Kite;
	kites?: Map<number, { readonly rounds: number; readonly hp: number | undefined; }>;
	struck?: Map<number, number>;
	// When a kite last held the character (runtime-escape.ts).
	kitedAt?: number;
	// When HP fell low and has stayed so (runtime-escape.ts swarmed).
	lowSince?: number;
	readonly pickupTries: Map<number, number>;
	picking: number;
	pickingSince: number;
	lootUntil: number;
	idleSince: number;
	patrolIndex: number;
	patrolling: boolean;
	patrolBest: number;
	patrolBestAt: number;
	// A fight on the way (startDefence): the plan it hands back to once
	// nothing is left to fight. Such a hunt is never saved as the plan,
	// never patrolled and never widened.
	readonly returnTo: HuntPlan | null;
	// The search radius now (widenTick): the plan's, or wider while the
	// area is thin. The window being measured, its time with no target,
	// the last tick, and the last change of reach.
	reach: number;
	windowAt: number;
	windowIdleMs: number;
	lastTickAt: number;
	reachAt: number;
	// Told once that even the widest search finds too little (thinArea).
	thinTold: boolean;
	// The farm-spot sample under way (spotTick): the counters at its start.
	spotFrom: FarmCounters;
	// Patrol frozen (patrolFrozen): where the character last stood still
	// from, since when, and the last patrol tick.
	patrolAt: WorldPoint | null;
	patrolStillSince: number;
	patrolSeenAt: number;
	// The fight's last sign of progress (stallTick).
	stall: Stall | null;
}

// A kite under way: getting clear of one monster.
export interface Kite {
	// Begun against a crowd: every attacker counts as the chase.
	swarm?: boolean;
	readonly gid: number;
	readonly since: number;
	// Left for good: only getting clear of it counts.
	readonly leaving: boolean;
	// The last cast or dash, and the last dash or walk order.
	actAt: number;
	orderAt: number;
	// Where the character stood at the last order, and the orders that
	// moved it nowhere.
	from: WorldPoint;
	turned: number;
}

// Where the hunter stood and the target's HP when either last changed.
export interface Stall {
	readonly gid: number;
	readonly hp: number | undefined;
	// The hits on it counted then (client.ts hitsOn).
	readonly hits: number;
	readonly at: WorldPoint;
	readonly since: number;
	retried: boolean;
}

// The client's running counts a farm-spot sample is the difference of.
export interface FarmCounters {
	readonly at: number;
	readonly kills: number;
	readonly exp: number;
	readonly levelSum: number;
	readonly levelKills: number;
}

// One farm-spot sample's part of the area rate (noteAreaRate).
export interface AreaSample {
	readonly minutes: number;
	readonly exp: number;
}

/*
================
workingPlan

The plan a hunt works for: a fight on the way's own plan is only the
moment's, the one it hands back to is what a hold, an errand or a death
comes back to.
================
*/
export function workingPlan( h: HuntState ): HuntPlan {
	return h.returnTo ?? h.plan;
}

// ============================================================================
// helpers

export function describeGoal( goal: Goal ): string {
	if ( goal.kind === "level" ) return `reach level ${goal.target}`;
	if ( goal.kind === "kills" ) return `kill ${goal.target} monsters`;
	return `earn ${goal.target} gold`;
}

export function formatDuration( seconds: number ): string {
	const m = Math.floor( seconds / 60 ), s = seconds % 60;
	return m ? `${m} min ${s} s` : `${s} s`;
}
