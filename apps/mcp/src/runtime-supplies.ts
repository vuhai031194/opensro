/*
===========================================================================

runtime-supplies.ts - potions, ammunition, the Item Mall, premium and speed

Part of the runtime (runtime.ts), split by responsibility: each function
runs with the Runtime as its this, and the class binds it by name, so the
runtime's state stays in one place.

===========================================================================
*/
import { inTown, potionBagCount, potionCount, restock, BAG_FIRST_SLOT, POTION_BAG } from "./actions";
import { pillTrip } from "./runtime-cure";
import { equippedWeaponKind } from "@/engine/foundation/gameplay/press-admission";
import { type TrackedEntity } from "./client";
import { distance } from "./geo";
import { premiumReverses, REVERSE_SCROLL } from "./reverse";
import { POTION_BAG_SIZES } from "./surplus";
import { buyMallItem, openMall } from "./mall";
import { codenameForRef, nameForCodename, priceForCodename } from "./names";
import {
	TRIP_TIMEOUT_MS,
	LEAVE_TOWN_DEFAULT,
	SUPPLY_TRIP_MINUTES,
	SUPPLY_TRIP_MAX,
	SUPPLY_TRIP_ROUNDS,
	AMMUNITION,
	AMMO_LOW,
	AMMO_SLOT,
	SUPPLY_KEEP_GOLD
} from "./runtime-shared";
import { curePillCount } from "./runtime-cure";
import { scrollRunning } from "./runtime-scrolls";
import { cooperating, midFight, shopsClosed } from "./shop-gate";
import { tally } from "./tally";
import type { HuntState } from "./runtime-shared";
import type { Runtime } from "./runtime";

// Leaving for a hunt with fewer HP potions than this, the character
// first buys some at the Herbalist: a player stocks up before leaving
// town, not after walking out (the playbook's restock rule, when it has
// one, says what and how many).
const LEAVE_TOWN_MIN_POTIONS = 5;
// Universal pills: a stock of 200-300 is normal (owner, 2026-11-29), topped
// up to PILL_STOCK on a town visit that finds fewer than PILL_MIN.
const PILL_MIN = 150;
// From this level a character stocks pills before it ever meets an effect:
// new ones learned of them mid-field with none, and one died of it
// (playtest, 2026-11-30).
const PILL_FROM_LEVEL = 8;
const PILL_STOCK = 250;
// Out of HP potions below this share of HP, a hunt goes for more instead
// of fighting on (playtest, 2026-11-27: a hunt fought on at 28% with none
// and died to a level-1 monster). A playbook restock rule decides instead.
const NO_POTION_RETREAT_PCT = 40;
// Supplies: a hunt goes for more HP potions while it still holds a
// minute of them (at least SUPPLY_LEAVE_MIN), between fights, or at once
// below SUPPLY_LEAVE_NOW_PCT of HP. Leaving at 0 to 3 killed characters on
// the walk to town, four times in one session (playtest, 2026-11-27).
const SUPPLY_LEAVE_MIN = 2;
const SUPPLY_LEAVE_MINUTES = 1.5;
// A trip is walked only for a batch: buying 1 to 4 potions a trip sent a
// level-2 character to town five times in 17 minutes (playtest,
// 2026-11-27). Short of that the hunt goes on, resting when none are left.
const SUPPLY_TRIP_MIN_BATCH = 10;
// Out of potions with a purse that buys no trip: below this burn the hunt
// goes on and rests between fights (a level-1 area); above it the area
// needs potions, and the hunt stops for the model instead of fighting to
// a death (playtest, 2026-11-27: a level-3 nuker died that way).
const BROKE_HUNT_MAX_BURN = 2;
const SUPPLY_LEAVE_NOW_PCT = 50;
export const BURN_WINDOW_MS = 120000;
// Burning more than this many potions a minute: the area is too hard, when
// the potions held do not last LASTS_MIN at that rate or a drink came with HP
// already under DEEP_PCT. An archer with 4,679 potions, good for eight hours,
// left the field that paid it best, 2.15 million EXP a minute (play,
// 2026-12-03).
const HEAVY_BURN_PER_MIN = 8;
const LASTS_MIN = 30;
const DEEP_PCT = 35;
const deepDrinkAt = new WeakMap<Runtime, number>();

// A potion drunk at hpPct: deep ones tell a dangerous area from a dear one.
export function noteDrink( rt: Runtime, hpPct: number, now: number ) {
	rt.hpDrinks = [ ...rt.hpDrinks.filter( t => now - t < BURN_WINDOW_MS ), now ];
	if ( hpPct < DEEP_PCT ) deepDrinkAt.set( rt, now );
}
// What one of each supply costs, for "can the purse buy even one": the
// base item of each kind (itemdata price; the Herbalist asks the same 60).
// A level-1 character with 43 gold walked to town for nothing, over and
// over (playtest, 2026-11-27).
const SUPPLY_BASE_ITEM: Readonly<Record<string, string>> = {
	"hp-potion": "ITEM_ETC_HP_POTION_01",
	"mp-potion": "ITEM_ETC_MP_POTION_01",
	"cure-pill": "ITEM_ETC_CURE_ALL_01",
	arrow: "ITEM_ETC_AMMO_ARROW_01",
	bolt: "ITEM_ETC_AMMO_BOLT_01"
};
// No potions and no gold for one: between fights the hunt rests below
// BROKE_REST_PCT of HP until BROKE_REST_UNTIL_PCT, or until something hits.
const BROKE_REST_PCT = 60;
const BROKE_REST_UNTIL_PCT = 90;
// The mall's potion bags (1,000 drinks each) by size and what one drink
// heals (itemdata param 1: 220/370/570/820). A character takes the largest
// whose drink is at most half its pool, as the auto-potion drinks at about
// half (owner, 2026-11-27).
// A hunt looks at its potion bags this often; a bigger size the mall did not
// sell is asked for again after the longer gap.
const POTION_CHECK_MS = 60000;
// Short: at a high EXP rate the pool doubles in minutes, and half an hour
// left a hybrid on a size under its fit while its HP grew by 500.
const BAG_UPGRADE_GAP_MS = 5 * 60000;
// A mall that refused (no silk, no such offer) is not asked again for this long.
const MALL_RETRY_MS = 10 * 60000;
// A purchase that failed in passing is tried again this soon: one at level 1
// left an archer without an HP bag for ten minutes (playtest, 2026-11-30).
const MALL_SOON_MS = 60000;
const MALL_PASSING = /not completed|unavailable|did not open/i;
// Resurrection in place (owner, 2026-11-27): dead with a resurrection scroll
// in the bag (100% or 60%: it refunds that share of the EXP lost), or a
// premium package's daily resurrection left, the character revives where
// it fell instead of in town. Not answered in RESURRECT_WAIT_MS: town.
const RESURRECTION_SCROLL = /^ITEM_.*RESURRECTION_(100|60)P_SCROLL$/;
// Supplies the mall keeps in the bag at each hunt start (owner, 2026-11-27),
// bought only with STOCK_MIN_SILK or more: one 100% resurrection scroll
// (47 silk) unless a premium package hands one out daily, Instant Return
// Scrolls (a package of eleven for 3 silk, bought below three) and a 20%
// damage scroll (eleven for 15 silk).
const STOCK_MIN_SILK = 100;
const STOCK_RESURRECTION = "ITEM_MALL_RESURRECTION_100P_SCROLL";
const STOCK_RETURNS = "ITEM_MALL_RETURN_SCROLL_HIGH_SPEED";
const STOCK_RETURNS_KEEP = 3;
// Reverse return scrolls kept, bought only with silk to spare (owner,
// 2026-11-28: "khi silk rất nhiều").
const STOCK_REVERSE_KEEP = 5;
const STOCK_REVERSE_MIN_SILK = 1000;
const DAMAGE_SCROLL = "ITEM_MALL_DAMAGE_INC_20P_SCROLL";
const DAMAGE_SCROLL_MS = 30 * 60000;
const DAMAGE_RANKS: ReadonlySet<string> = new Set( [ "giant", "party giant", "unique", "titan" ] );
const STOCK_RETRY_MS = 30 * 60000;
// Mall stock waits this long at a hunt's start for a fight to end: a purchase
// holds the bag's lane, potions with it (MoonLight, 2026-12-06).
const STOCK_QUIET_WAIT_MS = 60000;
// Premium Gold Time (owner, 2026-11-27): +100% EXP and SP for 28 days. A
// hunt with no premium ticket running and PREMIUM_MIN_SILK silk buys the
// package (250 silk) and uses it; a running ticket refuses another
// (0x1894), so the board is read first. Premium tickets ride the param job
// board (gameplay.paramJobs; param-job.ts GOLD_TIME_ITEM_TYPE).
const PREMIUM_PACKAGE_ITEM = "ITEM_MALL_PREMIUM_GOLDTIME";
const PREMIUM_MIN_SILK = 300;
const PREMIUM_RETRY_MS = 60 * 60000;
const PREMIUM_WAIT_MS = 8000;
// A speed potion in the bag (bought, dropped or from an event) is drunk
// before a walk longer than SPEED_WALK_MIN, once per SPEED_POTION_MS (its
// 30 minutes). The runtime never buys one: the shop's +50% costs 91,150
// gold, and Jangan's accessory shop is the alchemy shop on this shard.
const SPEED_POTION =
	/(_POTION_SPEED_[0-9]+$|^ITEM_MALL_MOVE_SPEED_UP_|^ITEM_ETC_E0(51123_SPEED_UP|90930_SPEED_UP_SUPER)_SCROLL$)/;
// The gacha's speed scroll: +50% for an hour.
const EVENT_SPEED_SCROLL = /^ITEM_ETC_E0(51123_SPEED_UP|90930_SPEED_UP_SUPER)_SCROLL$/;
// Those that add +100%; the others add 20 to 75% (skilldata hste).
const FULL_SPEED = /(_POTION_SPEED_11|_MOVE_SPEED_UP_100|_SPEED_UP_SUPER_SCROLL)$/;
const SPEED_WALK_MIN = 400;
const SPEED_POTION_MS = 30 * 60000;
// The mall's speed scrolls (+100% first), on sale with SRO_MALL_EXTRA_GOODS.
const SPEED_SCROLLS = [ "ITEM_MALL_MOVE_SPEED_UP_100", "ITEM_MALL_MOVE_SPEED_UP_50" ] as const;
const SPEED_SCROLL_WAIT_MS = 5000;
const SPEED_SCROLL_MS = 60 * 60000;
const SPEED_SCROLL_RETRY_MS = 60 * 60000;
// The learned speed skill (speedSkill) is cast again at most this often (keepSpeed):
// its cast lands within this, or the server's refusal benches it.
const SPEED_RECAST_MS = 5000;
// Without the skill a speed item is kept on all the time (speedTick),
// looked at this often between fights and on an errand's walk.
const SPEED_ITEM_CHECK_MS = 5000;
// Three stacks: 250 arrows lasted about 28 kills, and each trip cost
// about 4 minutes of walking (playtest, 2026-11-27). The trip buys what
// the purse allows, keeping SUPPLY_KEEP_GOLD.
const AMMO_BUY = 750;
const AMMO_MOVE_GAP_MS = 2000;
const AMMO_SHORT_MS = 10000;

/*
================
leaveTownStock

What to buy before walking out to a hunt: nothing with enough HP
potions; otherwise the playbook's own restock (its NPC, item and
quantity), or the cheapest HP potion the Herbalist sells. With potions
enough, universal pills when the bag runs low of them (or an effect found
none), and only from town: pills are never worth a walk or a paid teleport
back. Nothing either when the character has no gold: a new character would walk to
the Herbalist only to be refused (once its progression has loaded; an
unknown purse still tries).
================
*/
export function leaveTownStock(
	this: Runtime,
	town: () => boolean = () => inTown( this.client )
): { npc: string; item: string; quantity: number; } | null {
	if ( potionCount( this.client, "hp" ) >= LEAVE_TOWN_MIN_POTIONS ) {
		const held = curePillCount( this.client );
		// A young character that never met an effect needs none yet.
		const young = (this.client.gameplay?.progression?.level ?? 0) < PILL_FROM_LEVEL;
		if ( young && !this.curedAt.none && !held || held >= PILL_MIN || !town() ) return null;
		const pills = { npc: "Herbalist", item: "cure-pill", quantity: PILL_STOCK - held };
		return this.restockAffordable( pills.item ) ? null : pills;
	}
	const own = this.rules.find( r => r.enabled !== false && r.do.action === "restock" )?.do;
	const stock = own?.action === "restock" ?
		{ npc: own.npc, item: own.item, quantity: own.quantity } :
		{ ...LEAVE_TOWN_DEFAULT };
	// A purse that buys not even one stays out of the shop.
	return this.restockAffordable( stock.item ) ? null : stock;
}

// ============================================================================
// supplies

/*
================
restockAffordable

Why a restock should not set off now: no gold at all, or no more gold
than when the same item last could not be paid for. Null to go.
================
*/
export function restockAffordable( this: Runtime, item: string ): string | null {
	const gold = this.client.gameplay?.progression?.gold;
	if ( gold === undefined ) return null;
	if ( Number( gold ) <= 0 ) return "no gold to buy with; hunt for gold first";
	const price = this.supplyPrice( item ), keep = Math.floor( Number( gold ) * SUPPLY_KEEP_GOLD );
	if ( price && Number( gold ) - keep < price ) {
		return `${gold} gold buys no ${item} (${price} gold each, keeping ${keep} for travel and repairs); hunt for gold first`;
	}
	if ( this.brokeFor?.item === item && Number( gold ) <= this.brokeFor.gold ) {
		return `${gold} gold did not pay for ${item} last time; hunt for more first`;
	}
	return null;
}

/*
================
supplyPrice

The base price of one of a supply kind (hp-potion, mp-potion, arrow,
bolt); undefined for other items or unloaded game data.
================
*/
export function supplyPrice( this: Runtime, item: string ): number | undefined {
	const base = SUPPLY_BASE_ITEM[item];
	return base ? priceForCodename( base ) : undefined;
}

/*
================
affordableCount

How many of a supply the gold buys after the SUPPLY_KEEP_GOLD reserve,
at its base price; unbounded when the price or the purse is unknown.
================
*/
export function affordableCount( this: Runtime, item: string ): number {
	const gold = this.client.gameplay?.progression?.gold, price = this.supplyPrice( item );
	if ( gold === undefined || !price ) return Infinity;
	return Math.floor( (Number( gold ) - Math.floor( Number( gold ) * SUPPLY_KEEP_GOLD )) / price );
}

/*
================
restockTrip

The supply trip (actions.restock), remembering a purse too small for
the item so the rule does not walk the same way for nothing again.
================
*/
export async function restockTrip( this: Runtime, npc: string, item: string, quantity: number ): Promise<string> {
	// A co-operator's shop answers another window: no walk for nothing.
	const closed = shopsClosed( this );
	if ( closed ) throw new Error( closed );
	try {
		const gold = Number( this.client.gameplay?.progression?.gold ?? 0 );
		const done = await restock(
			this.client,
			this.deps.nav,
			npc,
			item,
			quantity,
			TRIP_TIMEOUT_MS,
			() => this.taskAborted,
			Math.floor( gold * SUPPLY_KEEP_GOLD )
		);
		this.brokeFor = null;
		const pills = await this.topUpPills( npc, item );
		return [ done, ...pills, ...await this.townOutfit( npc ) ].join( " " );
	} catch ( error ) {
		if ( error instanceof Error && error.message.startsWith( "Not enough gold" ) ) {
			this.brokeFor = { item, gold: Number( this.client.gameplay?.progression?.gold ?? 0 ) };
		}
		throw error;
	}
}

/*
================
topUpPills

At the Herbalist for something else, universal pills too when few are
left. A shop or a purse that cannot sell them does not fail the trip.
================
*/
export async function topUpPills( this: Runtime, npc: string, bought: string ): Promise<string[]> {
	const held = curePillCount( this.client );
	if ( npc !== "Herbalist" || bought === "cure-pill" || held >= PILL_MIN ) return [];
	if ( this.restockAffordable( "cure-pill" ) ) return [];
	try {
		const gold = Number( this.client.gameplay?.progression?.gold ?? 0 );
		return [
			await restock(
				this.client,
				this.deps.nav,
				npc,
				"cure-pill",
				PILL_STOCK - held,
				TRIP_TIMEOUT_MS,
				() => this.taskAborted,
				Math.floor( gold * SUPPLY_KEEP_GOLD )
			)
		];
	} catch ( error ) {
		return [ `No universal pills bought: ${error instanceof Error ? error.message : String( error )}` ];
	}
}

/*
================
burnPerMinute

HP potions drunk a minute, over the last BURN_WINDOW_MS.
================
*/
export function burnPerMinute( this: Runtime, now = Date.now() ): number {
	this.hpDrinks = this.hpDrinks.filter( t => now - t < BURN_WINDOW_MS );
	return this.hpDrinks.length / (BURN_WINDOW_MS / 60000);
}

/*
================
supplyTick

Go for HP potions while the hunt still holds a minute of them: between
fights, or at once when HP is low or none are left. The hunt resumes
after the trip, or stops when the purse cannot pay. The playbook's own
restock rule names the shop, item and quantity; this decides when, so
a rule written for 3 potions no longer waits that long. True when the
hunt was handed over.
================
*/
export function supplyTick( this: Runtime, h: HuntState, now: number ): boolean {
	const me = this.client.localVitals();
	if ( !me?.maxHp ) return false;
	// A fight on the way counts as fighting: pills wait for the area. A glaive
	// with 39 left went back to its town from the middle of a valley it had
	// walked 14 minutes, and walked it again (sro-62, 2026-12-01).
	if ( pillTrip( this, !!h.target || !!h.returnTo, now ) ) return true;
	const left = potionCount( this.client, "hp" ), burn = this.burnPerMinute( now );
	if ( burn < HEAVY_BURN_PER_MIN / 2 ) this.warnedHeavyBurn = false;
	const hurt = now - (deepDrinkAt.get( this ) ?? -Infinity) < BURN_WINDOW_MS;
	if ( burn > HEAVY_BURN_PER_MIN && !this.warnedHeavyBurn && (hurt || left < burn * LASTS_MIN) ) {
		this.warnedHeavyBurn = true;
		// At this price any free hunt narrows its window and moves: advice
		// alone left a level-43 blade on the field where a giant had killed
		// it, to die there again (playtest, 2026-11-30).
		const moves = !h.plan.stay && !h.plan.targets.length;
		if ( moves ) {
			this.scares.push( now );
			void this.leaveStuckArea( h, `this area costs about ${Math.round( burn )} HP potions a minute`, true );
		}
		this.client.note(
			"hunt",
			`This area costs about ${Math.round( burn )} HP potions a minute: ${
				moves ? "moving to an easier area" : "an easier area would pay better (sro_guide topic=hunt)"
			}`
		);
	}
	// Bags come from the mall with no walk, so MP and a bigger size are not
	// left until the HP potions run out. Never in a fight: the purchase holds
	// the bag's lane, and a co-operator's mall answers another window.
	if ( !h.target && now >= this.potionCheckAt && !shopsClosed( this ) && this.mallUsable() && !midFight( this ) ) {
		this.potionCheckAt = now + POTION_CHECK_MS;
		const due = this.potionBagsWanted();
		if ( due.length ) {
			return this.runTask( "potion bags from the Item Mall", () => this.mallSupplies( due ) );
		}
	}
	const leaveAt = Math.max( SUPPLY_LEAVE_MIN, Math.ceil( burn * SUPPLY_LEAVE_MINUTES ) );
	if ( left > 0 ) {
		this.warnedBroke = false;
		h.resting = false;
	}
	const hpPct = ((me.hp ?? me.maxHp) / me.maxHp) * 100;
	if ( h.resting ) return this.brokeRest( h, hpPct, "" );
	if ( left > leaveAt ) return false;
	const urgent = left === 0 ? hpPct < NO_POTION_RETREAT_PCT || !h.target : hpPct < SUPPLY_LEAVE_NOW_PCT;
	// Between fights the walk starts with nothing on the character's heels.
	if ( h.target && !urgent ) return false;
	if ( left > 0 && !urgent && left >= h.potionsAtStart ) return false;
	// The last trip brought no more than twice the mark: leaving at the
	// mark again turns round almost at once (playtest, 2026-11-27: 8
	// bought at 5 a minute, back on the road 20 s later). Hunt on to the
	// last one, and say once that the area costs more than a trip carries.
	if ( left > 0 && !urgent && h.potionsAtStart > 0 && h.potionsAtStart <= 2 * leaveAt ) {
		if ( !this.warnedThinTrip ) {
			this.warnedThinTrip = true;
			this.client.note(
				"hunt",
				`${h.potionsAtStart} HP potions last under ${
					Math.max( 1, Math.round( h.potionsAtStart / Math.max( burn, 0.1 ) ) )
				} minutes here: hunting on to the last before another trip. An easier or nearer area would pay better (sro_guide topic=hunt).`
			);
		}
		return false;
	}
	// Silk first: a bag of 1,000 drinks from the mall, no walk (owner). In a
	// fight with potions still to drink the bags wait for it to end; with none
	// left they are the way out, and no drink waits on the bag's lane.
	const bags = this.mallUsable() ? this.potionBagsWanted() : [];
	if ( bags.length ) {
		if ( left > 0 && midFight( this ) ) return false;
		return this.runTask( "potion bags from the Item Mall", () => this.mallSupplies( bags, left === 0 ) );
	}
	const own = this.rules.find( r => r.enabled !== false && r.do.action === "restock" )?.do;
	const stock = own?.action === "restock" ? own : LEAVE_TOWN_DEFAULT;
	const batch = this.affordableCount( stock.item );
	const closed = shopsClosed( this );
	const refusal = (closed ? closed.charAt( 0 ).toLowerCase() + closed.slice( 1 ) : null) ??
		this.restockAffordable( stock.item ) ?? (batch < SUPPLY_TRIP_MIN_BATCH ?
			`the gold buys only ${batch} (a trip waits for ${SUPPLY_TRIP_MIN_BATCH})` :
			null);
	if ( refusal && left === 0 && burn >= BROKE_HUNT_MAX_BURN ) {
		this.stopHunt(
			`no HP potions left, ${refusal}, and this area costs about ${
				burn.toFixed( 1 )
			} a minute: rest, buy what the gold allows (sro_restock), or pick an easier area`
		);
		return true;
	}
	if ( refusal ) return left > 0 ? false : this.brokeRest( h, hpPct, refusal );
	// Enough for the hunt and for the trips themselves: a round trip that
	// took T minutes is paid for SUPPLY_TRIP_ROUNDS times over.
	const tripMinutes = this.lastSupplyTripMs / 60000;
	const quantity = Math.min(
		SUPPLY_TRIP_MAX,
		Math.max(
			stock.quantity,
			Math.ceil( burn * (SUPPLY_TRIP_MINUTES + SUPPLY_TRIP_ROUNDS * tripMinutes) )
		)
	);
	this.supplyTripAt = Date.now();
	this.warnedThinTrip = false;
	// Leaving at low HP is an escape: a full Berserk doubles the speed.
	if ( urgent && hpPct < SUPPLY_LEAVE_NOW_PCT ) this.fireBerserk( "to get away at low HP" );
	this.client.note(
		"task",
		`${left} HP potion${left === 1 ? "" : "s"} left (about ${
			burn.toFixed( 1 )
		} a minute): going for ${quantity} more`
	);
	return this.runTask(
		left ? "low on potions: restock" : "out of potions: restock",
		() => this.restockTrip( stock.npc, stock.item, quantity )
	);
}

/*
================
brokeRest

No HP potion and no gold for one: hunt on (the gold comes from the
hunt), but between fights rest below BROKE_REST_PCT until HP is back,
instead of walking to a shop that sells nothing to this purse. A hit
while resting ends the rest so the hunt fights back. True while
resting holds the hunt.
================
*/
export function brokeRest( this: Runtime, h: HuntState, hpPct: number, why: string ): boolean {
	if ( why && !this.warnedBroke ) {
		this.warnedBroke = true;
		this.client.note(
			"no-potion",
			`No HP potions and ${why}. Hunting on, resting below ${BROKE_REST_PCT}% HP between fights`
		);
	}
	if ( h.resting ) {
		if ( hpPct >= BROKE_REST_UNTIL_PCT || hpPct < h.restHp - 1 || h.target ) {
			h.resting = false;
			return false;
		}
		h.restHp = Math.max( h.restHp, hpPct );
		return true;
	}
	if ( h.target || hpPct >= BROKE_REST_PCT ) return false;
	h.resting = true;
	h.restHp = hpPct;
	this.client.note( "hunt", `Resting to ${BROKE_REST_UNTIL_PCT}% HP: no potions to drink` );
	return true;
}

// The size of the largest mall bag of kind held with drinks left, 0 for none.
function largestBag( c: Runtime["client"], kind: "hp" | "mp" ): number {
	return Math.max(
		0,
		...(c.gameplay?.inventory ?? []).map( i => {
			const bag = POTION_BAG.exec( i.codename ?? "" );
			return bag && i.quantity > 0 && bag[1] === kind.toUpperCase() ? Number( bag[2] ) : 0;
		} )
	);
}

/*
================
potionBagsWanted

The mall potion bags to buy now: HP, and MP for a character with an MP
pool, each the largest size whose drink heals at most half the pool
(the smallest when none does), when that kind's bags are nearly empty, or
when a level-up made a bigger size fit than any held (asked for once in a
while: the mall may lack it). A character died drinking small potions at
893 HP (play, 2026-11-29).
================
*/
export function potionBagsWanted( this: Runtime ): string[] {
	const me = this.client.localVitals(), wanted: string[] = [];
	for ( const kind of [ "hp", "mp" ] as const ) {
		const pool = kind === "hp" ? me?.maxHp : me?.maxMp;
		if ( !pool ) continue;
		const fit = POTION_BAG_SIZES.find( b => b.heals <= pool / 2 ) ??
			POTION_BAG_SIZES[POTION_BAG_SIZES.length - 1];
		// The size already held with drinks to spare: only a larger one is bought.
		let over = 0;
		if ( potionBagCount( this.client, kind ) > SUPPLY_TRIP_MAX ) {
			const best = largestBag( this.client, kind );
			over = best;
			const asked = this.bagAsked.get( kind ), now = Date.now();
			if ( best >= fit.size || asked?.size === fit.size && now - asked.at < BAG_UPGRADE_GAP_MS ) continue;
			this.bagAsked.set( kind, { size: fit.size, at: now } );
		}
		// The fitting size, then smaller ones, then larger, should the mall lack it.
		const order = [
			fit,
			...POTION_BAG_SIZES.filter( b => b.size < fit.size ),
			...POTION_BAG_SIZES.filter( b => b.size > fit.size ).reverse()
		];
		for ( const b of order.filter( b => b.size > over ) ) {
			wanted.push( `ITEM_MALL_${kind.toUpperCase()}_SUPERSET_${b.size}_BAG` );
		}
	}
	return wanted;
}

/*
================
mallSupplies

Buy from the Item Mall: the first codename of each kind that the mall
sells (codenames of one kind share their ITEM_MALL_ prefix up to the
size). A refusal (no silk, nothing on offer) ends quietly: the mall is
left alone for MALL_RETRY_MS and the next check buys with gold. Not for a
co-operator, and not in a fight unless lifeline: what is bought is the way
out (no HP potion left to drink, no ammunition to shoot).
================
*/
export async function mallSupplies( this: Runtime, codenames: readonly string[], lifeline = false ): Promise<string> {
	const closed = shopsClosed( this );
	if ( closed ) return closed;
	if ( !lifeline && midFight( this ) ) return "The Item Mall waits until the fight is over.";
	const groups = new Map<string, string[]>();
	for ( const codename of codenames ) {
		const kind = codename.replace( /_\d+_BAG$/, "" );
		groups.set( kind, [ ...(groups.get( kind ) ?? []), codename ] );
	}
	const bought: string[] = [];
	try {
		for ( const group of groups.values() ) bought.push( await buyMallItem( this.client, group ) );
	} catch ( error ) {
		const why = error instanceof Error ? error.message : String( error );
		this.mallRefusedUntil = Date.now() + (MALL_PASSING.test( why ) ? MALL_SOON_MS : MALL_RETRY_MS);
		return `${
			bought.length ? `${bought.join( " " )} ` : ""
		}The Item Mall could not sell the rest (${why}); the next check buys with gold.`;
	}
	return bought.join( " " ) || "nothing needed from the Item Mall";
}

/*
================
mallUsable

The Item Mall may be asked: not after a recent refusal (owner's
decision 2026-11-27: the AI may buy anything the mall lists), and never by
a co-operator, whose mall answers another window (shop-gate.ts).
================
*/
export function mallUsable( this: Runtime ): boolean {
	return Date.now() >= this.mallRefusedUntil && !cooperating( this.client );
}

/*
================
speedUp

Before a long walk: a speed item (useSpeedItem); with none to be had, the
learned speed skill (keepSpeed), at any length. The scroll comes first:
+100% for 20 silk an hour against Grass Walk's 20% at Lightning 12 and 47%
at 39 (owner, 2026-12-03, in place of his 2026-11-27 rule).
================
*/
export async function speedUp( this: Runtime, goal: { x: number; y: number; } ) {
	const c = this.client, here = c.localPosition()?.point, now = Date.now();
	if ( this.keepSpeed( now ) || this.speedSkill() !== undefined ) return;
	if (
		!here || distance( here, { ...goal, dungeon: false } ) < SPEED_WALK_MIN || now < this.speedUntil ||
		this.speedRunning()
	) {
		return;
	}
	await this.useSpeedItem( "for the long walk" );
}

/*
================
speedTick

With a speed item to be had, its effect is kept on all the time,
hunting included (owner, 2026-11-27: "Người chơi đang ko dùng cuộn speed
trong khi có silk và có cuộn speed để dùng"), looked at every
SPEED_ITEM_CHECK_MS between fights and on an errand's walk
(useSpeedItem). Not while the player holds the controls. Without one,
keepSpeed and the buffs keep the skill's instead.
================
*/
export function speedTick( this: Runtime, now: number ) {
	if ( this.speedSkill() !== undefined || this.speedItemBusy || this.held() || now < this.speedItemCheckAt ) {
		return;
	}
	this.speedItemCheckAt = now + SPEED_ITEM_CHECK_MS;
	if ( now < this.speedUntil || this.speedRunning() ) return;
	void this.useSpeedItem( "(speed lapsed)" ).catch( () => undefined );
}

/*
================
useSpeedItem

Drink a speed potion or read a speed scroll the bag holds, else buy a
mall scroll with silk and read it, unless one was used within its time
(speedUntil). One at a time; a refusal ("cannot be used together")
benches the item (useItem). The note says why.
================
*/
export async function useSpeedItem( this: Runtime, why: string ) {
	if ( this.speedItemBusy ) return;
	this.speedItemBusy = true;
	try {
		await this.speedItemNow( why );
	} finally {
		this.speedItemBusy = false;
	}
}

// The bag's speed item, one of +100% before the slower ones.
const heldSpeedItem = ( rt: Runtime ) => {
	const held = (rt.client.gameplay?.inventory ?? []).filter( i =>
		i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && SPEED_POTION.test( i.codename ?? "" )
	);
	return held.find( i => FULL_SPEED.test( i.codename ?? "" ) ) ?? held[0];
};

// A speed item is in the bag, or the mall may still be asked for one.
const speedItemToHave = ( rt: Runtime, now: number ) =>
	!!heldSpeedItem( rt ) || rt.mallUsable() && now >= rt.speedScrollRefusedUntil;

export async function speedItemNow( this: Runtime, why: string ) {
	const c = this.client, now = Date.now();
	const held = () => heldSpeedItem( this );
	// None of +100% held: a speed scroll from the mall, when it sells them
	// (SRO_MALL_EXTRA_GOODS, owner 2026-11-27); a mall without them
	// is not asked again for SPEED_SCROLL_RETRY_MS. Slower ones held (the
	// Magic POP's +50%) wait until no faster one is to be had (owner,
	// 2026-12-03: the mall's 100%).
	const full = () => FULL_SPEED.test( held()?.codename ?? "" );
	if ( !full() && this.mallUsable() && now >= this.speedScrollRefusedUntil && !midFight( this ) ) {
		try {
			c.note( "task", await buyMallItem( c, held() ? SPEED_SCROLLS.slice( 0, 1 ) : SPEED_SCROLLS ) );
			await c.sleepUntil( full, SPEED_SCROLL_WAIT_MS );
		} catch {
			this.speedScrollRefusedUntil = now + SPEED_SCROLL_RETRY_MS;
		}
	}
	const potion = held();
	if ( !potion || !this.useItem( potion.slot ) ) return;
	tally( c, "speedItems" );
	// A mall scroll lasts an hour, a potion half that.
	const hour = EVENT_SPEED_SCROLL.test( potion.codename ?? "" ) || SPEED_SCROLLS.some( s => s === potion.codename );
	this.speedUntil = Date.now() + (hour ? SPEED_SCROLL_MS : SPEED_POTION_MS);
	c.note( "task", `Used ${nameForCodename( potion.codename )} ${why}` );
}

/*
================
speedRunning

A movement speed effect is on the character: a potion's, a scroll's or
a bard's march. The catalogue marks those skills (speedBuff: hste or
hst2, client 6DE630). The server refuses another speed item meanwhile
("cannot be used together"), and the effect outlives a revive and a new
MCP process, which speedUntil does not (playtest, 2026-11-27: a scroll
bought for 20 silk right after a restart, then refused).
================
*/
export function speedRunning( this: Runtime ): boolean {
	const g = this.client.gameplay;
	const speed = new Set( (g?.skillCatalog ?? []).filter( s => s.speedBuff ).map( s => s.id ) );
	return (g?.buffSlots ?? []).some( s => s.state === "active" && speed.has( s.effect.skill ) );
}

/*
================
speedSkill

The speed buff the character has learned and casts on itself: the
catalogue's speedBuff rows (hste/hst2) among the learned skills, such
as the Lightning force's Ghost Walk lines for a Chinese character (the
dash lines carry no speed). The highest level learned; undefined with
none, and while a speed item is to be had, which is faster (speedUp).
================
*/
export function speedSkill( this: Runtime ): number | undefined {
	const g = this.client.gameplay;
	if ( !g?.skillCatalog || speedItemToHave( this, Date.now() ) ) return undefined;
	const learned = new Set( g.skills ?? [] );
	let best: { id: number; level: number; } | undefined;
	for ( const s of g.skillCatalog ) {
		if ( !s.speedBuff || !learned.has( s.id ) || (s.targetRequired && !s.targetSelf) ) continue;
		if ( !best || s.level > best.level || (s.level === best.level && s.id > best.id) ) best = s;
	}
	return best?.id;
}

/*
================
keepSpeed

Cast the learned speed skill when no speed effect is on, at most every
SPEED_RECAST_MS (a press the server refuses is benched by its refusal).
True when it was cast.
================
*/
export function keepSpeed( this: Runtime, now: number ): boolean {
	const id = this.speedSkill();
	if ( id === undefined || now - this.speedCastAt < SPEED_RECAST_MS || this.speedRunning() ) return false;
	if ( this.readySkill( [ id ] ) === undefined ) return false;
	this.pressSkill( id );
	this.speedCastAt = now;
	return true;
}

/*
================
ensurePremium

No premium ticket running and silk enough: buy Premium Gold Time from the
mall and use it. Quiet on any refusal, retried after PREMIUM_RETRY_MS.
================
*/
export async function ensurePremium( this: Runtime ) {
	const c = this.client, now = Date.now();
	// Not in a fight: the next hunt start asks again.
	if ( this.premiumBuying || now < this.premiumRetryAt || !this.mallUsable() || midFight( this ) ) return;
	if ( this.premiumStatus() !== "Premium: none" ) return;
	this.premiumBuying = true;
	this.premiumRetryAt = now + PREMIUM_RETRY_MS;
	try {
		const m = await openMall( c );
		if ( m.silk + m.earnedSilk < PREMIUM_MIN_SILK ) return;
		const held = () =>
			(c.gameplay?.inventory ?? []).find( i => i.slot >= BAG_FIRST_SLOT && i.codename === PREMIUM_PACKAGE_ITEM );
		if ( !held() ) {
			await buyMallItem( c, [ PREMIUM_PACKAGE_ITEM ] );
			await c.sleepUntil( () => !!held(), PREMIUM_WAIT_MS );
		}
		const item = held();
		if ( !item || !this.useItem( item.slot ) ) return;
		if ( await c.sleepUntil( () => this.premiumStatus() !== "Premium: none", PREMIUM_WAIT_MS ) ) {
			c.note( "hunt", "Premium Gold Time on: +100% EXP/SP for 28 days (250 silk)" );
		}
	} catch {
		// No silk, no offer, a full bag: the next try is in an hour.
	} finally {
		this.premiumBuying = false;
	}
}

/*
================
bagItem / bagCount

A bag item by codename (or codename pattern), and how many the bag holds.
================
*/
export function bagItem( this: Runtime, pattern: RegExp | string ) {
	return (this.client.gameplay?.inventory ?? []).find( i =>
		i.slot >= BAG_FIRST_SLOT && i.quantity > 0 &&
		(typeof pattern === "string" ? i.codename === pattern : pattern.test( i.codename ?? "" ))
	);
}

export function bagCount( this: Runtime, codename: string ): number {
	return (this.client.gameplay?.inventory ?? [])
		.filter( i => i.slot >= BAG_FIRST_SLOT && i.codename === codename )
		.reduce( ( sum, i ) => sum + i.quantity, 0 );
}

/*
================
premiumResurrections

The resurrections a premium package still hands out today (count jobs).
================
*/
export function premiumResurrections( this: Runtime ): number {
	return (this.client.gameplay?.countJobs ?? [])
		.filter( j => RESURRECTION_SCROLL.test( codenameForRef( j.itemRefObjId ) ?? "" ) )
		.reduce( ( sum, j ) => sum + j.uses, 0 );
}

/*
================
resurrectInPlace

Dead: read a resurrection scroll from the bag, or use the premium
package's daily one. True when one was sent.
================
*/
export function resurrectInPlace( this: Runtime ): boolean {
	const c = this.client, scroll = this.bagItem( RESURRECTION_SCROLL );
	if ( scroll && this.useItem( scroll.slot ) ) {
		c.note( "task", `Dead: reading ${nameForCodename( scroll.codename )} to revive here` );
		return true;
	}
	if ( this.premiumResurrections() > 0 ) {
		c.command( { kind: "premium-command", command: "resurrection" } );
		c.note( "task", "Dead: using the premium package's daily resurrection to revive here" );
		return true;
	}
	return false;
}

/*
================
ensureStock

Keep the mall supplies of STOCK_* in the bag, with silk to spare. Quiet
on a refusal, tried again after STOCK_RETRY_MS. A co-operator says once
why it buys nothing (shopsClosed); a fight under way is waited out for
STOCK_QUIET_WAIT_MS, else the next hunt start asks again.
================
*/
export async function ensureStock( this: Runtime ) {
	const c = this.client, now = Date.now();
	if ( this.stocking || now < this.stockRetryAt || shopsClosed( this ) || !this.mallUsable() ) return;
	this.stocking = true;
	this.stockRetryAt = now + STOCK_RETRY_MS;
	const bought: string[] = [];
	try {
		if ( midFight( this ) && !await c.sleepUntil( () => !midFight( this ), STOCK_QUIET_WAIT_MS ) ) {
			this.stockRetryAt = 0;
			return;
		}
		const m = await openMall( c );
		if ( m.silk + m.earnedSilk < STOCK_MIN_SILK ) return;
		if ( !this.bagItem( RESURRECTION_SCROLL ) && this.premiumResurrections() === 0 ) {
			bought.push( await buyMallItem( c, [ STOCK_RESURRECTION ] ) );
		}
		// One package holds a stack of eleven: buy one when the bag runs low.
		if ( this.bagCount( STOCK_RETURNS ) < STOCK_RETURNS_KEEP ) {
			bought.push( await buyMallItem( c, [ STOCK_RETURNS ] ) );
		}
		if ( !this.bagItem( DAMAGE_SCROLL ) ) bought.push( await buyMallItem( c, [ DAMAGE_SCROLL ] ) );
		// Silk to spare: reverse returns back to the farm (reverse.ts).
		const reverses = this.bagCount( REVERSE_SCROLL ) + premiumReverses( c );
		if ( m.silk + m.earnedSilk >= STOCK_REVERSE_MIN_SILK && reverses < STOCK_REVERSE_KEEP ) {
			bought.push( await buyMallItem( c, [ REVERSE_SCROLL ], STOCK_REVERSE_KEEP - reverses ) );
		}
	} catch {
		// No silk, no offer, a full bag: what was bought stays bought.
	} finally {
		this.stocking = false;
		if ( bought.length ) c.note( "task", `Mall stock: ${bought.join( " " )}` );
	}
}

/*
================
damageScroll

In a fight with a giant, unique, party monster or titan: read a 20%
damage scroll the bag holds, unless one still runs (30 minutes): by its
clock, or by the effect on the character, which outlasts a restart.
================
*/
export function damageScroll( this: Runtime, target: TrackedEntity ) {
	const c = this.client, now = Date.now();
	// One damage scroll at a time, whichever tick read it: a second one was
	// refused "cannot be used together" (play, 2026-11-29), and one read
	// while the effect showed was refused (playtest, 2026-11-30).
	const running = Math.max( this.damageUntil, this.scrollUntil.get( "damage" ) ?? 0 );
	if ( !target.rank || !DAMAGE_RANKS.has( target.rank ) || now < running || scrollRunning( this, "damage" ) ) return;
	const scroll = this.bagItem( DAMAGE_SCROLL );
	if ( !scroll || !this.useItem( scroll.slot ) ) return;
	this.damageUntil = now + DAMAGE_SCROLL_MS;
	this.scrollUntil.set( "damage", now + DAMAGE_SCROLL_MS );
	c.note(
		"hunt",
		`Read ${nameForCodename( scroll.codename )}: +20% damage against ${target.rank} ${target.name}`
	);
}

/*
================
reloadTick

A shooting weapon with nothing in its socket: load a stack from the
bag, or, with none left, go and buy more (the hunt resumes after) or
stop when the purse cannot pay. True while it holds the hunt.
================
*/
export function reloadTick( this: Runtime, now: number ): boolean {
	const g = this.client.gameplay;
	const inventory = g?.inventory ?? [];
	const ammo = AMMUNITION[equippedWeaponKind( inventory )];
	if ( !g || !ammo ) return false;
	const loaded = inventory.find( i => i.slot === AMMO_SLOT );
	const ready = !!loaded && loaded.quantity > 0 && ammo.codename.test( loaded.codename ?? "" );
	// A cast refused for want of ammunition (NO_AMMO_REFUSAL: none, or
	// fewer than the skill shoots) with some still loaded: top the socket
	// up from the bag at once, else shoot what is left first.
	const short = now - this.ammoShortAt < AMMO_SHORT_MS;
	const stack = inventory
		.filter( i => i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && ammo.codename.test( i.codename ?? "" ) )
		.sort( ( a, b ) => b.quantity - a.quantity )[0];
	// Running low with a bigger stack in the bag: topped up between shots, not
	// when empty (a smaller one would only trade places with it).
	const low = ready && loaded.quantity < AMMO_LOW && !!stack && stack.quantity > loaded.quantity;
	if ( ready && !short && !low ) return false;
	if ( g.inventoryPending ) return true;
	if ( ready && !stack ) {
		this.ammoShortAt = 0;
		return false;
	}
	if ( stack ) {
		this.ammoShortAt = 0;
		if ( now - this.lastAmmoMoveAt >= AMMO_MOVE_GAP_MS ) {
			this.client.command( {
				kind: "inventory-move",
				source: stack.slot,
				destination: AMMO_SLOT,
				quantity: 0,
				activation: true
			} );
			this.lastAmmoMoveAt = now;
			this.client.note( "task", `Loaded ${nameForCodename( stack.codename )} x${stack.quantity}` );
		}
		return true;
	}
	// In the field, a quiver from the mall: no walk back (owner). Nothing left
	// to shoot, it is bought in a fight too.
	if ( !inTown( this.client ) && this.mallUsable() ) {
		return this.runTask(
			`out of ${ammo.item}s: a quiver from the Item Mall`,
			() => this.mallSupplies( [ ammo.mall ], true )
		);
	}
	const refusal = shopsClosed( this ) ?? this.restockAffordable( ammo.item );
	if ( refusal ) {
		this.stopHunt( `out of ${ammo.item}s: ${refusal}` );
		return true;
	}
	return this.runTask(
		`out of ${ammo.item}s: restock`,
		() => this.restockTrip( "Blacksmith", ammo.item, AMMO_BUY )
	);
}
