/*
===========================================================================

attack-pet.ts - the pet that fights beside the character

Owner, 2026-12-03: "đề xuất mua thêm cả thú cưng để đi đánh cùng cho vui". A
growth pet (COS band 3: wolf, fox, bear, crow, penguin, kangaroo) costs 99
silk, starts at level 1 and grows on its owner's kills. Seven are sold with
the same reference stats, so each character takes one by its name.

What the server does, and so what is done here:

  - It fights only what its owner orders it onto (0x70C5 tag 2): each new
    target of the hunt is an order.
  - Its summon item is a switch, the pet out or put away, and is refused for
    20 s after the last hit given or taken. The pet is called in a quiet
    moment, never twice.
  - It hungers, 10,000 to nothing in eight hours out (a level-up fills it),
    fights at half strength under 30% and starves at 0. Food is 10% each,
    sold by the Stable-Keeper, as are its HP potions and the Grass of Life
    that brings a dead one back.
  - A poison on it ticks on after the fight, down to 1 HP and never further: a
    fox of 13,208 HP came to the next field with 1 and died of the first hit
    (play, 2026-12-04). It has its own pills, its owner's do nothing for it.
  - A monster it fights is not the character's attacker: a walk is not
    stopped for it (runtime-combat.ts attackers), and a wounded one of its
    own is no other player's (pickTarget).

A player who puts the pet away (sro_pet action=dismiss pet=attack) keeps it
away: the choice is the character's record "pet".

===========================================================================
*/
import type { CosRecord, InventoryItem } from "@/engine/contracts/gameplay";
import { BAG_FIRST_SLOT, buy, closeNpc, goToNpc, openShop } from "./actions";
import type { HeadlessClient } from "./client";
import { buyMallItem, openMall } from "./mall";
import { codenameForRef, nameForRef, petMaxHp } from "./names";
import { ATTACK_BAND, PET_SUMMON_LEVEL, SUMMON_STATE, summonerKind, summonerRefusal, SUMMON_WAIT_MS } from "./pets";
import type { HuntState } from "./runtime-shared";
import type { Runtime } from "./runtime";

const KINDS = [
	"ITEM_COS_P_FLUTE_SILK",
	"ITEM_COS_P_FLUTE_WHITE",
	"ITEM_COS_P_FOX_SCROLL",
	"ITEM_COS_P_BEAR_SCROLL",
	"ITEM_COS_P_RAVEN_SCROLL",
	"ITEM_COS_P_PENGUIN_SCROLL",
	"ITEM_COS_P_KANGAROO_SCROLL"
];
const FOOD = /^ITEM_COS_P_HGP_POTION/;
const REVIVAL = /^ITEM_COS_P_REVIVAL/;
const PET_HP = /^ITEM_ETC_COS_HP_POTION/;
const PET_CURE = /^ITEM_COS_P_CURE_ALL_/;
// The effects its pills end, by abnormal bit: freeze, frostbite, burn, shock,
// poison and zombie (server abnormal/roll.go).
const CURABLE = 0x3f;
// A pill takes about a minute off a poison; a monster that puts it back on each
// time is not given one with every bite.
const CURE_GAP_MS = 6000;
const ILL_TOLD_MS = 5 * 60000;
const STABLE = "Stable-Keeper";
// Silk left for what levels the character faster.
const MIN_SILK = 1000;
// The server's battle state (battlestate.go): no summon this long after a hit.
const QUIET_MS = 21000;
const SUMMON_RETRY_MS = 30000;
// The last arrow lands after its cast: a summon refused for it is asked again at
// once, the hunt still holding. One refused by a second waited four minutes more
// (play, 2026-12-04).
const REFUSED_AGAIN_MS = 3000;
// A hunt that never is quiet stops for new targets until the pet can be called
// (holdForPet), PAUSE_MOST_MS at most. A pause that brought no pet costs what it
// took: the next comes after PAUSE_SHARE times that, so one struck in its first
// second is tried again soon. At a fixed four minutes the pet lay dead for 17
// (play, 2026-12-04).
const PAUSE_MOST_MS = 35000;
const PAUSE_LEAST_MS = 20000;
const PAUSE_SHARE = 8;
const PAUSE_TOLD_MS = 60000;
const BUY_RETRY_MS = 60 * 60000;
const REVIVE_WAIT_MS = 4000;
// It is ordered onto monsters up to this many levels over it. A new one is
// level 1 and grows on every kill of its owner, fighting or not: sent at a
// level 20 monster it died on the spot (live, 2026-12-03). Grown, it has three
// to five times its owner's HP.
const FIGHTS_ABOVE = 3;
// Further than this under its owner it is called only at the field, where the
// first kills raise it: called in town, one died on the walk among level 46
// monsters, unseen (play, 2026-12-03).
const YOUNG_UNDER = 10;
// An order is repeated this often until the pet has it, ORDERS_MOST times a target.
const ORDER_GAP_MS = 900;
const ORDERS_MOST = 3;
// Satiety of 10,000: fed under HUNGRY, well over the 3,000 of half strength.
const HUNGRY = 4000;
const CARE_HP_PCT = 50;
const CARE_GAP_MS = 2500;
// What a visit to the stable brings the stock up to, and the share of the gold it may take.
const KEEP = { revival: 2, food: 4, cure: 50, hp: 20 } as const;
// With this much gold more Grass of Life: on a hard field the pet lay dead ten
// minutes, the next errand far off (play, 2026-12-03).
const RICH = 1000000;
const REVIVAL_RICH = 5;
// And the largest kits: 20 lasted 13 minutes and the fox died four times in the
// hour. It drinks up to 84 an hour and a bow lasts near two hours between
// repairs (play, 2026-12-04): under HP_RICH_LEAST, bought up to HP_RICH.
const HP_RICH = 200;
const HP_RICH_LEAST = 160;
// And pills after what it took since the last visit, by stacks: a burn of the
// Antlerope lasts 140 s at up to 866 HP every 2 s, a pill takes 51 s off it (68
// points, server abnormal/roll.go), so 50 were gone in half an hour and a pill
// saves more HP than ten kits (play, 2026-12-04).
const CURE_STACK = 50;
const CURE_RICH = 200;
const CURE_FIRST = 100;
const CURE_SPARE = 1.5;
// A pet that died DIES_OFTEN times within the hour: more still, and bought again
// before the last is used. It died six times in half an hour and then lay dead
// 13 minutes, the Grass of Life gone (play, 2026-12-03).
const REVIVAL_OFTEN = 10;
const DIES_OFTEN = 3;
const DEATHS_MS = 60 * 60000;
const GOLD_SHARE = 0.3;
const PRICES = { revival: 25000, food: 1000, cure: 81, hp: 400 } as const;
const PRICE_HP_RICH = 720;

interface PetState {
	busy: boolean;
	summonAt: number;
	buyAt: number;
	careAt: number;
	// When a pill was last given, and when its illness was last told.
	cureAt: number;
	illToldAt: number;
	// Pills given since the stable was last visited.
	pills: number;
	order: { target: number; at: number; times: number; };
	// The slot of the summon item whose pet is out, to tell its death; -1 with none.
	outSlot: number;
	// When it died, the last DEATHS_MS.
	deaths: number[];
	// The pause for a summon: when it began, 0 with none, when the next may, and
	// when one was last told.
	pausedAt: number;
	pauseAt: number;
	pauseToldAt: number;
}

const states = new WeakMap<Runtime, PetState>();

function stateOf( rt: Runtime ): PetState {
	let s = states.get( rt );
	if ( !s ) {
		s = {
			busy: false,
			summonAt: 0,
			buyAt: 0,
			careAt: 0,
			cureAt: 0,
			illToldAt: -Infinity,
			pills: 0,
			order: { target: 0, at: 0, times: 0 },
			outSlot: -1,
			deaths: [],
			pausedAt: 0,
			pauseAt: 0,
			pauseToldAt: -Infinity
		};
		states.set( rt, s );
	}
	return s;
}

/*
================
attackPet / attackSummoners

The attack pet out and alive, and the bag's summon items of one.
================
*/
export function attackPet( c: HeadlessClient ): CosRecord | undefined {
	return (c.gameplay?.cosRecords ?? []).find( r => r.band === ATTACK_BAND && !r.dead && r.hp > 0 );
}

export function attackSummoners( c: HeadlessClient ): InventoryItem[] {
	return (c.gameplay?.inventory ?? []).filter( i => i.slot >= BAG_FIRST_SLOT && summonerKind( i ) === "attack" );
}

const held = ( c: HeadlessClient, what: RegExp ) =>
	(c.gameplay?.inventory ?? []).filter( i =>
		i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && what.test( i.codename ?? "" )
	);
const count = ( c: HeadlessClient, what: RegExp ) => held( c, what ).reduce( ( n, i ) => n + i.quantity, 0 );

// The level of the pet a summon item holds, its reference row's: COS_P_FOX_021.
export function heldPetLevel( item: Pick<InventoryItem, "summon"> ): number {
	return Number( /^COS_P_.*_(\d{3})$/.exec( codenameForRef( item.summon?.refObjId ?? 0 ) ?? "" )?.[1] ?? 1 );
}

// The player put the pet away for good.
export function petWanted( rt: Runtime ): boolean {
	return rt.deps.store?.loadRecord<{ attack?: boolean; }>( "pet", rt.deps.character )?.attack !== false;
}

export function setPetWanted( rt: Runtime, attack: boolean ) {
	rt.deps.store?.saveRecord( "pet", rt.deps.character, { attack } );
}

/*
================
kindsFor

The summon items to ask the mall for, a different first one by the name.
================
*/
export function kindsFor( character: string ): string[] {
	const start = [ ...character ].reduce( ( sum, letter ) => sum + letter.charCodeAt( 0 ), 0 ) % KINDS.length;
	return [ ...KINDS.slice( start ), ...KINDS.slice( 0, start ) ];
}

/*
================
summonAttackPet

Bring the pet out, reviving it first when it died and the bag can. The one
use of the switch; ok false with the reason when it did not come.
================
*/
export async function summonAttackPet( c: HeadlessClient ): Promise<{ ok: boolean; text: string; }> {
	if ( attackPet( c ) ) return { ok: true, text: "The attack pet is already out." };
	const items = attackSummoners( c );
	if ( !items.length ) return { ok: false, text: "No attack pet. Buy one in the Item Mall (sro_mall action=pets)." };
	if ( (c.gameplay?.progression?.level ?? 0) < PET_SUMMON_LEVEL ) {
		return { ok: false, text: `A pet can be summoned from level ${PET_SUMMON_LEVEL}.` };
	}
	const at = ( slot: number ) => (c.gameplay?.inventory ?? []).find( i => i.slot === slot );
	const dead = items.find( i => i.summon?.state === SUMMON_STATE.dead ), grass = held( c, REVIVAL )[0];
	if ( dead && grass && !items.some( i => !summonerRefusal( i ) ) ) {
		c.command( { kind: "item-use", slot: grass.slot, revivalSlot: dead.slot } );
		await c.sleepUntil( () => at( dead.slot )?.summon?.state !== SUMMON_STATE.dead, REVIVE_WAIT_MS );
	}
	const item = attackSummoners( c ).find( i => !summonerRefusal( i ) );
	if ( !item ) {
		return {
			ok: false,
			text: "The attack pet is dead: the Stable-Keeper sells the Grass of Life that revives it."
		};
	}
	const seq = c.lastEventSeq(), refused = () => c.eventsSince( seq ).some( e => e.kind === "refused" );
	c.command( { kind: "item-use", slot: item.slot } );
	await c.sleepUntil( () => !!attackPet( c ) || refused(), SUMMON_WAIT_MS );
	return attackPet( c ) ?
		{ ok: true, text: `${nameForRef( attackPet( c )!.refObjId )} is out and fights what you fight.` } :
		{ ok: false, text: "The attack pet did not come out: the game refuses a summon for 20 s after the last hit." };
}

// The last hit given or taken: no summon for QUIET_MS after it.
const lastFight = ( rt: Runtime ) => Math.max( rt.hitAt, rt.hunt?.lastAttackAt ?? 0, rt.hunt?.lastCastAt ?? 0 );

/*
================
callable

A pet in the bag that can be brought out here: alive, or dead with a Grass of
Life beside it; a young one only at the field.
================
*/
function callable( rt: Runtime, atField: boolean ): boolean {
	const c = rt.client, level = c.gameplay?.progression?.level ?? 0;
	return attackSummoners( c ).some( i =>
		(atField || heldPetLevel( i ) >= level - YOUNG_UNDER) &&
		(i.summon?.state === SUMMON_STATE.dead ? count( c, REVIVAL ) > 0 : !summonerRefusal( i ))
	);
}

/*
================
endPause

The pause is over without the pet: why is told, and the next is put off by
what this one took.
================
*/
function endPause( rt: Runtime, s: PetState, now: number, why: string ) {
	const took = now - s.pausedAt, wait = Math.max( PAUSE_LEAST_MS, took * PAUSE_SHARE );
	// Its beginning was told, so its end is.
	if ( s.pauseToldAt === s.pausedAt ) {
		rt.client.note(
			"hunt",
			`The attack pet could not be called (${why} after ${Math.round( took / 1000 )} s): tried again in ${
				Math.round( wait / 1000 )
			} s`
		);
	}
	s.pausedAt = 0;
	s.pauseAt = now + wait;
}

/*
================
holdForPet

At the field with a pet to call and no target: true while the hunt takes no
new one for it. Called and attacking in one breath, the summon was refused
each time ("not while in a fight", live, 2026-12-03). Just fought, the hunt
waits out QUIET_MS and goes on when struck.
================
*/
export function holdForPet( rt: Runtime, now: number ): boolean {
	const s = stateOf( rt );
	if ( s.busy ) return true;
	if ( attackPet( rt.client ) || !petWanted( rt ) || !callable( rt, true ) ) {
		s.pausedAt = 0;
		return false;
	}
	if ( rt.attackers().size || s.pausedAt && rt.hitAt > s.pausedAt ) {
		if ( s.pausedAt ) endPause( rt, s, now, "struck" );
		return false;
	}
	if ( s.pausedAt && now - s.pausedAt >= PAUSE_MOST_MS ) {
		endPause( rt, s, now, "refused by the game" );
		// Quiet as it is, it would hold the hunt again at once.
		s.summonAt = s.pauseAt;
		return false;
	}
	if ( !s.pausedAt ) {
		const quiet = now - lastFight( rt ) >= QUIET_MS;
		if ( now < s.summonAt || !quiet && now < s.pauseAt ) return false;
		s.pausedAt = now;
		if ( !quiet && now - s.pauseToldAt >= PAUSE_TOLD_MS ) {
			s.pauseToldAt = now;
			rt.client.note( "hunt", "A moment without fighting, to call the attack pet" );
		}
	}
	if ( now - lastFight( rt ) >= QUIET_MS ) void readyAttackPet( rt, true, now );
	return true;
}

/*
================
readyAttackPet

In a quiet moment with no attack pet out: buy one when none is held and the
silk is there, and bring it out, a young one only at the field. Quiet on
every refusal, tried again later.
================
*/
export async function readyAttackPet( rt: Runtime, atField: boolean, now = Date.now() ): Promise<void> {
	const c = rt.client, s = stateOf( rt );
	if (
		s.busy || rt.petSummoning || attackPet( c ) || c.isDead() || !c.inWorld() || rt.held() || now < s.summonAt ||
		now - lastFight( rt ) < QUIET_MS || (c.gameplay?.progression?.level ?? 0) < PET_SUMMON_LEVEL || !petWanted( rt )
	) return;
	const able = callable( rt, atField );
	const buying = !attackSummoners( c ).length && rt.mallUsable() && now >= s.buyAt;
	if ( !able && !buying ) return;
	s.busy = true;
	s.summonAt = now + SUMMON_RETRY_MS;
	try {
		if ( buying ) {
			s.buyAt = now + BUY_RETRY_MS;
			const m = await openMall( c );
			if ( m.silk + m.earnedSilk < MIN_SILK ) return;
			c.note( "task", `An attack pet to fight along: ${await buyMallItem( c, kindsFor( rt.deps.character ) )}` );
			await c.sleepUntil( () => attackSummoners( c ).length > 0, SUMMON_WAIT_MS );
			if ( !callable( rt, atField ) ) {
				s.summonAt = 0;
				return;
			}
		}
		const done = await summonAttackPet( c );
		if ( done.ok ) c.note( "hunt", `Attack pet: ${done.text}` );
		else if ( s.pausedAt ) s.summonAt = now + REFUSED_AGAIN_MS;
	} catch {
		// No silk, no offer, a full bag: asked again at BUY_RETRY_MS.
	} finally {
		s.busy = false;
	}
}

/*
================
orderAttackPet

Send the pet at the hunt's target, once it is one the hunt fights.
================
*/
export function orderAttackPet( rt: Runtime, h: HuntState, now: number ) {
	const pet = attackPet( rt.client ), order = stateOf( rt ).order;
	if ( !pet || !h.target || pet.assistTarget === h.target ) return;
	const foe = rt.client.tracked().find( e => e.gid === h.target );
	if ( !foe || (foe.level ?? 0) > (pet.level ?? 1) + FIGHTS_ABOVE ) return;
	if ( order.target !== h.target ) Object.assign( order, { target: h.target, at: 0, times: 0 } );
	if ( order.times >= ORDERS_MOST || now - order.at < ORDER_GAP_MS ) return;
	order.at = now;
	order.times++;
	rt.client.command( { kind: "cos-pet-attack", gid: h.target, pet: pet.gid } );
}

/*
================
careForAttackPet

A pill against an effect on it, food when it is hungry and an HP potion when it
is hurt, from the bag; on an errand's way too. Its
death is told: the pet was gone for minutes and no one knew (play, 2026-12-03).
================
*/
export function careForAttackPet( rt: Runtime, now: number ) {
	const c = rt.client, pet = attackPet( c ), s = stateOf( rt );
	const items = attackSummoners( c );
	if ( pet ) s.outSlot = items.find( i => i.summon?.state === SUMMON_STATE.out )?.slot ?? s.outSlot;
	else if ( s.outSlot >= 0 ) {
		// Put away, it is no death, whatever other pet lies dead in the bag.
		const state = items.find( i => i.slot === s.outSlot )?.summon?.state;
		// The item still reads as out a moment after the pet is gone.
		if ( state !== SUMMON_STATE.out ) s.outSlot = -1;
		if ( state === SUMMON_STATE.dead ) {
			s.deaths = [ ...s.deaths.filter( t => now - t < DEATHS_MS ), now ];
			c.note(
				"hunt",
				`The attack pet died: ${
					count( c, REVIVAL ) ?
						"revived in the next quiet moment" :
						"the next town errand buys a Grass of Life at the Stable-Keeper"
				}`
			);
		}
	}
	if ( !pet || now - s.careAt < CARE_GAP_MS || c.gameplay?.inventoryPending ) return;
	const most = petMaxHp( pet.refObjId );
	const ill = ((c.gameplay?.vitals?.find( v => v.gid === pet.gid )?.abnormal ?? 0) & CURABLE) !== 0;
	// The strongest pill first: none is wasted at 81 gold.
	const pill = ill && now - s.cureAt >= CURE_GAP_MS ?
		held( c, PET_CURE ).sort( ( a, b ) => b.codename!.localeCompare( a.codename! ) )[0] :
		undefined;
	if ( pill ) {
		s.cureAt = now;
		s.pills++;
	}
	// Told each time it is ill anew: a pet at 1 HP told no one why (play, 2026-12-04).
	if ( ill && now - s.illToldAt > ILL_TOLD_MS && (pill || !held( c, PET_CURE ).length) ) {
		s.illToldAt = now;
		c.note(
			"hunt",
			pill ?
				"The attack pet has a poison or the like on it: giving it a pill" :
				"The attack pet has a poison or the like on it and the bag holds no pill for it: the next town errand buys some"
		);
	}
	const item = pill ?? (pet.satiety !== undefined && pet.satiety < HUNGRY ?
		held( c, FOOD )[0] :
		most && pet.hp * 100 < most * CARE_HP_PCT ?
		held( c, PET_HP )[0] :
		undefined);
	if ( !item ) return;
	s.careAt = now;
	c.command( { kind: "item-use", slot: item.slot, companionGid: pet.gid } );
}

/*
================
petFights

Whether a monster is the attack pet's own fight: the one it was ordered
onto, or one whose cast strikes it.
================
*/
export function petFights( c: HeadlessClient ): ReadonlySet<number> {
	const pets = new Set( (c.gameplay?.cosRecords ?? []).filter( r => r.band === ATTACK_BAND ).map( r => r.gid ) );
	const fights = new Set<number>();
	if ( !pets.size ) return fights;
	for ( const r of c.gameplay?.cosRecords ?? [] ) if ( r.assistTarget ) fights.add( r.assistTarget );
	for ( const cast of c.gameplay?.casts ?? [] ) if ( pets.has( cast.target ) ) fights.add( cast.caster );
	return fights;
}

/*
================
stableNeeds

What a visit to the Stable-Keeper would buy now: nothing while the pet lives,
eats and the bag holds a Grass of Life (half the stock of them, for one that
died deaths >= DIES_OFTEN times lately), a pill and, with the gold for them,
HP_RICH_LEAST kits and half the pills its last hunt asks for, else everything up
to KEEP the gold share pays. Pills are bought before the first poison: a fox fell
from 24,357 HP to 1 in two minutes with none (play, 2026-12-04). pills is how many
it was given since the last visit.
================
*/
export function stableNeeds( c: HeadlessClient, deaths = 0, pills = 0 ): { name: string; quantity: number; }[] {
	const summoners = attackSummoners( c ), pet = attackPet( c );
	if ( !summoners.length ) return [];
	const has = {
		revival: count( c, REVIVAL ),
		food: count( c, FOOD ),
		cure: count( c, PET_CURE ),
		hp: count( c, PET_HP )
	};
	const hungry = (pet?.satiety ?? HUNGRY) < HUNGRY && !has.food;
	const gold = Number( c.gameplay?.progression?.gold ?? 0 ), rich = gold >= RICH;
	const often = rich && deaths >= DIES_OFTEN;
	const cure = !rich ?
		KEEP.cure :
		has.cure ?
		Math.max( KEEP.cure, Math.min( CURE_RICH, Math.ceil( pills * CURE_SPARE / CURE_STACK ) * CURE_STACK ) ) :
		// Run out of them, it would have taken more; none yet, the field is unknown.
		pills ?
		CURE_RICH :
		CURE_FIRST;
	const keep = {
		...KEEP,
		...(rich ? { revival: often ? REVIVAL_OFTEN : REVIVAL_RICH, hp: HP_RICH, cure } : {})
	};
	const prices = { ...PRICES, ...(rich ? { hp: PRICE_HP_RICH } : {}) };
	const kits = !rich || has.hp >= HP_RICH_LEAST;
	if (
		has.revival >= (often ? REVIVAL_OFTEN / 2 : 1) && !hungry && has.cure && kits &&
		(cure === KEEP.cure || has.cure >= cure / 2)
	) {
		return [];
	}
	let purse = gold * GOLD_SHARE;
	const needs: { name: string; quantity: number; }[] = [];
	for (
		const [what, name] of [
			[ "revival", "item_cos_p_revival" ],
			[ "food", "item_cos_p_hgp_potion_01" ],
			[ "cure", "item_cos_p_cure_all_02" ],
			[ "hp", rich ? "item_etc_cos_hp_potion_03" : "item_etc_cos_hp_potion_02" ]
		] as const
	) {
		const quantity = Math.min( keep[what] - has[what], Math.floor( purse / prices[what] ) );
		if ( quantity <= 0 ) continue;
		purse -= quantity * prices[what];
		needs.push( { name, quantity } );
	}
	return needs;
}

/*
================
stableVisit

Part of a town errand: the Stable-Keeper for what the pet needs. Never fails
the errand: a refusal is a note.
================
*/
export async function stableVisit( rt: Runtime, timeoutMs: number ): Promise<string[]> {
	const now = Date.now(), s = stateOf( rt ), deaths = s.deaths.filter( t => now - t < DEATHS_MS ).length;
	const c = rt.client, needs = stableNeeds( c, deaths, s.pills ), notes: string[] = [];
	if ( !needs.length || !petWanted( rt ) ) return notes;
	try {
		await goToNpc( c, rt.deps.nav, { name: STABLE }, timeoutMs, () => rt.taskAborted );
		await openShop( c );
		for ( const need of needs ) {
			const done = await buy( c, { name: need.name }, need.quantity );
			notes.push( `Bought ${done.bought} x ${done.name} for the pet.` );
		}
		s.pills = 0;
	} catch ( error ) {
		notes.push( `Nothing more for the pet: ${error instanceof Error ? error.message : String( error )}` );
	} finally {
		closeNpc( c );
	}
	return notes;
}

/*
================
attackPetLine

The pet in a line, for the status and sro_pet; undefined with none.
================
*/
export function attackPetLine( c: HeadlessClient ): string | undefined {
	const pet = attackPet( c );
	if ( pet ) {
		const most = petMaxHp( pet.refObjId );
		return `Attack pet: ${pet.name || nameForRef( pet.refObjId )}${
			pet.level ? ` Lv ${pet.level}` : ""
		}, HP ${pet.hp}${most ? `/${most}` : ""}, fed ${Math.round( (pet.satiety ?? 0) / 100 )}%${
			pet.assistTarget ? ", fighting" : ""
		}`;
	}
	const item = attackSummoners( c )[0];
	if ( !item ) return undefined;
	const state = item.summon?.state ?? SUMMON_STATE.never;
	return `Attack pet: ${nameForRef( item.refObjId )}, ${
		state === SUMMON_STATE.dead ? "dead (the Grass of Life revives it)" : "not out"
	}`;
}
