/*
===========================================================================

runtime.ts - the AI's reflexes: behaviours that run at game speed

A language model thinks in seconds; Silkroad combat moves in tenths of a
second. The model therefore plays as a commander: it sets a hunt plan, a
playbook of rules and goals, and this runtime carries them out every
tick, raising events the model reacts to.

Per tick, in order: the playbook's rules (which may start a task such as
a trip to town), goals, then potions, following and hunting. A task (a
restock trip, a repair, a walk) holds the hunt until it ends; the hunt
it interrupted resumes where it was.

The plan is data the model writes and rewrites. That is the point of a
"game for AI": the player customises play by talking to their model, not
by configuring a fixed bot.

A hold stops every behaviour while it stands: the player took the
controls in their window, or the character is between the headless
client and that window (copilot.ts). The hunt a hold interrupts resumes
when the last hold is released, walking back to its area first.

===========================================================================
*/
import {
	closeNpc,
	freeBagSlots,
	goToNpc,
	inTown,
	itemCount,
	nearestPlace,
	openShop,
	placePoints,
	potionBagCount,
	potionCount,
	potionSlot,
	recallToTown,
	repairAll,
	restock,
	walkOrigin,
	wornLow,
	BAG_FIRST_SLOT
} from "./actions";
import { areaLevel, betterArea, Walks } from "./areas";
import { crossToward, Journeys, traveller, viaText } from "./travel";
import { fmtPoint } from "./context";
import { loadAtlas } from "./tools-guide";
import { equippedWeaponKind } from "@/engine/foundation/gameplay/press-admission";
import { BERSERK_FULL, type HeadlessClient, type TrackedEntity } from "./client";
import { distance, fromWorld, toWorld, type WorldPoint } from "./geo";
import { lastRecall, premiumReverses, restoreRecall, REVERSE_SCROLL, reverseToSpot } from "./reverse";
import { autoQuests, QuestDuty, questHunt } from "./quest-duty";
import type { QuestCatalog } from "./quests";
import { openStorage } from "./storage";
import { applyBuild, planFor, savedBuild } from "./growth";
import { skillGearFits } from "./gear";
import { buyMallItem, openMall } from "./mall";
import {
	buyUpgrades,
	junkNow,
	petSupplies,
	sellJunk,
	takeFromPet,
	storeAway,
	storeNow,
	unloadPet,
	upgradesNow,
	wearUpgrades
} from "./outfit";
import {
	DEFAULT_PICKUP,
	MODE_EQUIPMENT,
	ownPets,
	PET_SUMMON_LEVEL,
	petBagFill,
	pickupMode,
	PICKUP_SHORT,
	pickupOn,
	petLoots,
	setPickup,
	summonerRefusal,
	summoners,
	summonPickupPet
} from "./pets";
import { lineTo, type NavQuery, walkTo } from "./nav";
import { codenameForRef, itemSearch, nameForCodename, nameForSkill, priceForCodename, skillSearch } from "./names";
import type { ChatGuard } from "./policy";
import { RULE_COOLDOWN_S, ruleMatches, type Rule, type RuleView } from "./rules";
import {
	Bench,
	GENERIC_BENCH_MS,
	parseRefusal,
	type Refusal,
	RefusalLedger,
	refusalMeaning,
	REFUSALS_TO_BENCH
} from "./refusals";
import { type FarmSpot, recordSpot, SPOT_MONSTERS_BELOW, spotRate, spotsFor, spotText } from "./spots";
import { AMMO_CODENAMES, pickupFilter, pickupWanted } from "./loot";
import type { Playbook, SavedHunt, Store } from "./store";

const TICK_MS = 300;
const POTION_GAP_MS = 1500;
const CAST_GAP_MS = 900;
const BUFF_GAP_MS = 2500;
const REATTACK_MS = 4000;
// A pickup walks to the item first; give it this long before retrying.
const PICKUP_WAIT_MS = 5000;
const PICKUP_TRIES = 2;
// Rare gear on the ground the pet's mode leaves is said once per drop
// (leftForPet); the drops told are remembered up to LEFT_TOLD_MAX.
const RARE_GEAR_DROP = /^ITEM_(CH|EU)_.*_RARE/;
const LEFT_TOLD_MAX = 200;
// The item refusals that settle a pickup: gone (3), another player's drop
// (0x12 = 18), not pickable (0x39 = 57).
const PICKUP_REFUSED = /Inventory rejected: (3|18|57)\b/;
// Drops land a moment after the kill: look for them before the next fight.
const DROP_SETTLE_MS = 1500;
const TARGET_TIMEOUT_MS = 45000;
// Another player this close to a monster is taken to be fighting it.
const CONTESTED_RADIUS = 6;
// A target this close to a ranked monster the plan does not fight counts
// as this much farther away, so a clear target nearby is taken first.
const SHUNNED_RANK_RADIUS = 15;
const SHUNNED_RANK_PENALTY = 1000;
// What the rules can see around the character.
const RULE_VIEW_RADIUS = 60;
const TRIP_TIMEOUT_MS = 240000;
const FOLLOW_SLACK = 2;
// A hunt that starts (or drifts) farther than this outside its area walks
// back along a server route first, as a task.
const APPROACH_SLACK = 30;
// Walking into a hunting area: walked again while each walk comes this
// much nearer, up to AREA_WALKS walks, so a far area is not given up at
// the first walk's deadline (playtest, 2026-11-27: 150 units short).
const AREA_WALKS = 3;
const AREA_WALK_PROGRESS = 50;
// Hit on the way to a hunt: fight back within DEFEND_RADIUS, then walk on.
// An HP drop within HIT_RECENT_MS with a monster that near is a hit.
// (Playtest, 2026-11-27: a walk died to a monster it never answered.)
const DEFEND_RADIUS = 15;
// Self-defence in a hunt: an attacker this near comes first. One far too
// strong (a giant or unique, or ESCAPE_LEVELS above) at under
// ESCAPE_HP_PCT is escaped instead: Berserk for speed, a return scroll,
// else the walk to town.
const SELF_DEFENCE_RADIUS = 25;
const ESCAPE_LEVELS = 5;
const ESCAPE_HP_PCT = 40;
const ESCAPE_RANKS: ReadonlySet<string> = new Set( [ "giant", "party giant", "unique", "titan" ] );
// Berserk (Hwan): kills fill a gauge to BERSERK_FULL, and firing it doubles
// damage and running speed for a minute (sro_facts combat.berserk). The
// hunt fires it into a crowd of BERSERK_CROWD around its target, or at a
// ranked monster; an escape fires it to get away (owner, 2026-11-27: the
// AI never used it).
export { BERSERK_FULL };
const BERSERK_CROWD = 3;
const BERSERK_CROWD_RADIUS = 15;
const BERSERK_GAP_MS = 3000;
const BERSERK_RANKS: ReadonlySet<string> = new Set( [
	"champion",
	"giant",
	"elite",
	"strong elite",
	"party giant",
	"unique",
	"titan"
] );
const DEFEND_LEVELS = 99;
const HIT_RECENT_MS = 2500;
// On a walk, attackers this many levels or more under the character are
// walked through while HP stays above WALK_FIGHT_HP of the maximum.
const WALK_IGNORE_BELOW = 4;
const WALK_FIGHT_HP = 0.7;
// Gear is repaired in town at this share of durability left, and from the
// field at this one.
const TOWN_REPAIR_SHARE = 0.5;
const FIELD_REPAIR_SHARE = 0.12;
// Leaving for a hunt with fewer HP potions than this, the character
// first buys some at the Herbalist: a player stocks up before leaving
// town, not after walking out (the playbook's restock rule, when it has
// one, says what and how many).
const LEAVE_TOWN_MIN_POTIONS = 5;
const LEAVE_TOWN_DEFAULT = { npc: "Herbalist", item: "hp-potion", quantity: 20 } as const;
// The death reflex (reflexes are the runtime's, owner 2026-11-27): a
// character that dies while hunting revives in town after a moment and
// goes back to the hunt, stocking up first. A second death in the window
// still revives it in town but stops there: dying again in the same area
// is the model's to rethink (a safer area), not a loop to repeat.
const DEATH_REVIVE_DELAY_MS = 3000;
const DEATH_REVIVE_RETRY_MS = 10000;
const DEATH_WINDOW_MS = 30 * 60000;
const DEATHS_BEFORE_STOPPING = 2;
// The rebirth command's town choice (the in-place one is 2).
const REBIRTH_IN_TOWN = 1;
const REBIRTH_IN_PLACE = 2;
// A skill row's weapon kinds when any weapon will do.
const ANY_WEAPON = 0xff;
// The shield (or ammunition) equipment socket.
const SHIELD_SOCKET = 7;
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
const BURN_WINDOW_MS = 120000;
// A trip buys about this many minutes of potions at the measured burn.
const SUPPLY_TRIP_MINUTES = 10;
const SUPPLY_TRIP_MAX = 100;
const SUPPLY_TRIP_ROUNDS = 3;
// Burning more than this many potions a minute: the area is too hard.
const HEAVY_BURN_PER_MIN = 8;
// What one of each supply costs, for "can the purse buy even one": the
// base item of each kind (itemdata price; the Herbalist asks the same 60).
// A level-1 character with 43 gold walked to town for nothing, over and
// over (playtest, 2026-11-27).
const SUPPLY_BASE_ITEM: Readonly<Record<string, string>> = {
	"hp-potion": "ITEM_ETC_HP_POTION_01",
	"mp-potion": "ITEM_ETC_MP_POTION_01",
	arrow: "ITEM_ETC_AMMO_ARROW_01",
	bolt: "ITEM_ETC_AMMO_BOLT_01"
};
// No potions and no gold for one: between fights the hunt rests below
// BROKE_REST_PCT of HP until BROKE_REST_UNTIL_PCT, or until something hits.
const BROKE_REST_PCT = 60;
const BROKE_REST_UNTIL_PCT = 90;
// The rule actions that still run while the character is dead.
const DEAD_RULE_ACTIONS: ReadonlySet<string> = new Set( [ "revive", "notify", "logout" ] );
// Weapons that shoot (their kind, TID4): what they load, and how to buy
// more. The secondary socket holds the stack (equiproster.go gives a new
// bow 250 starter arrows there); arrows bought or looted land in the bag
// and are not loaded on their own (playtest, 2026-11-27: a bow hunt fired
// 30 refused shots with 340 arrows in the bag).
// The Item Mall sells a 10,000-arrow quiver (and the same for bolts) for 8
// silk, the same ammunition kind (TID 3/3/4/1 and 3/3/4/2): loaded like
// arrows, and bought in the field instead of a walk (owner, 2026-11-27).
const AMMUNITION: Readonly<
	Record<number, { readonly codename: RegExp; readonly item: string; readonly mall: string; }>
> = {
	6: { codename: AMMO_CODENAMES[6], item: "arrow", mall: "ITEM_MALL_QUIVER" },
	12: { codename: AMMO_CODENAMES[12], item: "bolt", mall: "ITEM_MALL_BOLT" }
};
// The mall's potion bags (1,000 drinks each) by size and what one drink
// heals (itemdata param 1: 220/370/570/820). A character takes the largest
// whose drink is at most half its pool, as the auto-potion drinks at about
// half (owner, 2026-11-27).
const POTION_BAG_SIZES: readonly { readonly size: number; readonly heals: number; }[] = [
	{ size: 5, heals: 820 },
	{ size: 4, heals: 570 },
	{ size: 3, heals: 370 },
	{ size: 2, heals: 220 }
];
// A mall that refused (no silk, no such offer) is not asked again for this long.
const MALL_RETRY_MS = 10 * 60000;
// The quickslots the AI fills (owner, 2026-11-27): what the hunt uses, in
// order - attacks in rotation order, buffs (imbues first), the HP potion
// (a bag first), the MP potion, a return scroll, a resurrection scroll -
// from F1 key 1 on, then F2 and F3 (hotbar slot = page * 10 + key, the
// tenth key being "0"). Only slots that differ are rewritten, only slots
// the AI wrote are ever cleared, and never while the player holds the
// controls (the hunt is held then). Checked every QUICKSLOT_CHECK_MS.
// The pick-up pet (owner, 2026-11-27): a hunt that holds a usable pick-up
// pet summon item and has no pet out summons it and turns its pickup on,
// as sro_pet summon does; the model kept forgetting. Tried at most every
// PET_RETRY_MS, between fights (a summon is refused 20 s after a hit).
const PET_RETRY_MS = 60000;
// The build applied by the hunt (skills session request, 2026-11-27): a
// level-10 character kept a one-level mastery gap (-10% EXP) with the SP
// to close it, because nothing ran sro_build action=apply until the model
// thought of it. Between fights, at most every BUILD_CHECK_MS, the hunt
// spends what the saved build's plan says the points pay for now.
const BUILD_CHECK_MS = 30000;
// The imbues (skill codenames *_GIGONGTA_*), and the element each element
// mastery imbues with (guide.ts MASTERY: cold 273, lightning 274, fire 275).
const IMBUE = /_(FIRE|COLD|LIGHTNING)_GIGONGTA_/;
const IMBUE_ELEMENTS: Readonly<Record<number, string>> = { 273: "COLD", 274: "LIGHTNING", 275: "FIRE" };
// The gear the hunt keeps by itself (outfit.ts; owner, 2026-11-27: a level-10
// archer wore its starter bow with a better one in the bag, its pet's bag
// full of wearable gear and 100k gold unspent). Between fights it wears
// upgrades and takes the pet's potions, arrows and scrolls into the bag, at
// most every OUTFIT_CHECK_MS, or OUTFIT_SOON_MS after the bags changed (a
// loot, a purchase). The player's window lets every command the AI sends
// through (copilot-commands.ts; owner decision, 2026-11-27).
const OUTFIT_CHECK_MS = 60000;
const OUTFIT_SOON_MS = 5000;
// Town errands sell junk where they are, then look for shop upgrades with
// the gold above the supply reserve plus GEAR_KEEP_GOLD: each gear shop
// once per character level (a new level opens a new degree's goods).
const GEAR_KEEP_GOLD = 20000;
const GEAR_SHOPS = [ "Blacksmith", "Protector Trader" ];
// Resurrection in place (owner, 2026-11-27): dead with a resurrection scroll
// in the bag (100% or 60%: it refunds that share of the EXP lost), or a
// premium package's daily resurrection left, the character revives where
// it fell instead of in town, on its own or in the player's window alike. Not answered in RESURRECT_WAIT_MS: town.
const RESURRECTION_SCROLL = /^ITEM_.*RESURRECTION_(100|60)P_SCROLL$/;
const RESURRECT_WAIT_MS = 6000;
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
// Premium Gold Time (owner, 2026-11-27): +100% EXP and SP for 28 days. A
// hunt with no premium ticket running and PREMIUM_MIN_SILK silk buys the
// package (250 silk) and uses it; a running ticket refuses another
// (0x1894), so the board is read first. Premium tickets ride the param job
// board (gameplay.paramJobs; param-job.ts GOLD_TIME_ITEM_TYPE).
const PREMIUM_PACKAGE_ITEM = "ITEM_MALL_PREMIUM_GOLDTIME";
// The package installs ITEM_PRE_GOLTAM_4W (its param: UIU1:ITEM_PRE_GOLTAM_4W).
const PREMIUM_TICKET = /(GOLD_TIME|GOLDTIME|GOLTAM|SILVER_TIME|PREMIUM|^ITEM_PRE_)/;
const PREMIUM_MIN_SILK = 300;
const PREMIUM_RETRY_MS = 60 * 60000;
const PREMIUM_WAIT_MS = 8000;
const QUICKSLOT_PAGES = 3;
const QUICKSLOT_KEYS = 10;
const QUICKSLOT_EMPTY = 0;
const QUICKSLOT_ITEM = 0x46;
const QUICKSLOT_SKILL = 0x49;
const QUICKSLOT_CHECK_MS = 5000;
const IMBUE_SKILL = /_GIGONGTA_/;
const RETURN_SCROLL_ITEM = /^(ITEM_ETC_SCROLL_RETURN_(0[0-9]|NEWBIE_[0-9]+)|ITEM_MALL_RETURN_SCROLL_HIGH_SPEED)$/;
const RESURRECTION_ITEM = /RESURRECTION/;
// A speed potion in the bag (bought, dropped or from an event) is drunk
// before a walk longer than SPEED_WALK_MIN, once per SPEED_POTION_MS (its
// 30 minutes). The runtime never buys one: the shop's +50% costs 91,150
// gold, and Jangan's accessory shop is the alchemy shop on this shard.
const SPEED_POTION = /(_POTION_SPEED_[0-9]+$|^ITEM_MALL_MOVE_SPEED_UP_)/;
const SPEED_WALK_MIN = 400;
const SPEED_POTION_MS = 30 * 60000;
// The mall's speed scrolls (+100% first), on sale with SRO_MALL_EXTRA_GOODS.
const SPEED_SCROLLS = [ "ITEM_MALL_MOVE_SPEED_UP_100", "ITEM_MALL_MOVE_SPEED_UP_50" ] as const;
const SPEED_SCROLL_WAIT_MS = 5000;
const SPEED_SCROLL_MS = 60 * 60000;
const SPEED_SCROLL_RETRY_MS = 60 * 60000;
// The learned speed skill is cast again at most this often (keepSpeed):
// its cast lands within this, or the server's refusal benches it.
const SPEED_RECAST_MS = 5000;
// Without the skill a speed item is kept on all the time (speedTick),
// looked at this often between fights and on an errand's walk.
const SPEED_ITEM_CHECK_MS = 5000;
const AMMO_SLOT = 7;
// Three stacks: 250 arrows lasted about 28 kills, and each trip cost
// about 4 minutes of walking (playtest, 2026-11-27). The trip buys what
// the purse allows, keeping SUPPLY_KEEP_GOLD.
const AMMO_BUY = 750;
const AMMO_MOVE_GAP_MS = 2000;
// A skill the server refuses this often in a row rests this long: casting
// it every second only fills the log (playtest, 2026-11-27: a second imbue
// refused about 30 times a minute). The hunt fights on with the others.
const SKILL_REFUSALS_TO_REST = 2;
const SKILL_REST_MS = 60000;
// "Cast rejected: 5" is the server's cooldown refusal (0x3005): the skill is
// fine, only early, so it does not count towards a rest.
const COOLDOWN_REFUSAL = 5;
// "Cast rejected: 16" is the blocked line (0x3010, "something is in the
// way"): the spot is at fault, not the skill. Twice on one target and the
// hunt steps up to it; four times and it takes another (playtest,
// 2026-11-27: nine refusals in 30 s against one monster).
const BLOCKED_LINE_REFUSAL = 16;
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
const WRONG_TARGET_REFUSAL = 6;
const OVERLAP_REFUSAL = 12;
const WRONG_GEAR_REFUSAL = 13;
const NO_AMMO_REFUSAL = 14;
const BROKEN_WEAPON_REFUSAL = 15;
const PASSING_CAST_REFUSALS: ReadonlySet<number> = new Set( [ 4, 7, 9, 19 ] );
const CHANGE_BENCH_MS = 30 * 60000;
const OVERLAP_BENCH_MS = 10 * 60000;
const AMMO_BENCH_MS = 20000;
const AMMO_SHORT_MS = 10000;
const REPAIR_GAP_MS = 10 * 60000;
// An item's refusal comes this soon after its use ("Inventory rejected:
// 5" with the 0x300C of its skill).
const ITEM_REFUSAL_WINDOW_MS = 3000;
const ITEM_EFFECT_ON_REFUSAL = 5;
const WEAPON_SLOT = 6;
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
// A pressed skill is not pressed again for its cooldown (at most this long)
// unless the server refuses it: the client drops its cooldown stand-in
// while the press waits behind an attack, and the second press drew
// "Cast rejected: 5" until the skill rested (playtest, 2026-11-27).
const PRESS_HOLD_MAX_MS = 10000;
const COOLDOWN_REFUSAL_HOLD_MS = 1500;
// Automatic supply trips (rules, reflexes) keep this share of the gold for
// teleports and repairs; an explicit sro_shop_buy spends as asked.
const SUPPLY_KEEP_GOLD = 0.25;
// The server shows a character only the monsters in its neighbouring
// interest blocks, which can be as little as ~60 units in some
// directions. A hunt that sees nothing patrols its area to find more.
const PATROL_IDLE_MS = 3000;
const PATROL_POINTS = 6;
const PATROL_RING = 0.7;
const PATROL_REACHED = 4;
// One click carries the mover at most 25 units (see nav.ts).
const PATROL_STEP = 22;
// A ring point not approached for this long is skipped (a wall, a cliff).
const PATROL_STUCK_MS = 6000;
// A patrol that has not moved PATROL_MOVED in PATROL_FROZEN_MS is frozen
// (patrolFrozen): it walks the route back to the area's centre, and a
// second freeze at one centre within PATROL_REFREEZE_MS stops the hunt
// for the model to move it (playtest, 2026-11-27: "patrolling" for three
// minutes on one spot, with no event, until the model moved the centre).
// A gap of PATROL_GAP_MS between patrol ticks (a pickup, a buff) starts
// the measure again.
const PATROL_MOVED = 5;
const PATROL_FROZEN_MS = 20000;
const PATROL_GAP_MS = 3000;
const PATROL_REFREEZE_MS = 5 * 60000;
// A thin area widens the search (widenTick): after WIDEN_IDLE_MS with
// nothing to fight, or a WIDEN_WINDOW_MS window more than WIDEN_IDLE_SHARE
// without a target, by WIDEN_STEP up to WIDEN_MAX_RADIUS. The patrol ring
// follows, so walls and cliffs are skipped as before (PATROL_STUCK_MS),
// and a target behind a wall still counts its walk around. A window under
// SHRINK_IDLE_SHARE steps back towards the plan's radius.
const WIDEN_IDLE_MS = 30000;
const WIDEN_WINDOW_MS = 120000;
const WIDEN_IDLE_SHARE = 0.5;
const SHRINK_IDLE_SHARE = 0.1;
const WIDEN_STEP = 1.5;
const WIDEN_MAX_RADIUS = 100;
// Farm spots (spots.ts): a sample every SPOT_SAMPLE_MS. Thin even at the
// widest (thinArea), the hunt moves to a remembered spot for its level
// at least SPOT_FAR_ENOUGH away and at most SPOT_MOVE_MAX, that did
// SPOT_BETTER times this hunt's kills a minute.
const SPOT_SAMPLE_MS = 60000;
const SPOT_FAR_ENOUGH = 150;
const SPOT_MOVE_MAX = 2500;
const SPOT_BETTER = 1.5;
// The outgrown-area check (areaTick), and the least time between two moves.
const AREA_CHECK_MS = 3 * 60000;
const AREA_MOVE_GAP_MS = 15 * 60000;
// A fading area (fadedArea): the rate over this many one-minute samples,
// under this share of the best; centres this close are one area.
const RATE_SAMPLES = 5;
const FADED_SHARE = 0.45;
const SAME_AREA = 40;
// The task that walks a hunt to its area (startHunt).
const WALK_TASK = "walk to the hunting area";
// A walk from the field this many times the walk from town goes by town.
const DETOUR_WORTH_RECALL = 1.5;
const FOLLOW_GAP_MS = 1200;
// A full bag (owner, 2026-11-27: "Khi đầy thùng đồ thì về thành bán đồ và
// sửa đồ xong sau đó mới ra farm tiếp"). Between fights, every
// BAG_CHECK_MS: a pick-up pet whose bag is full while the character's
// has more than BAG_TRIP_FREE free slots hands up to PET_HANDOVER_MAX
// items over, so it picks on. With BAG_TRIP_FREE free or fewer, whatever
// the pet's bag holds, the hunt goes to BAG_TRIP_SHOP (owner, 2026-11-27: a
// nearly full bag waited for the pet's bag to fill too). It:
// sells what is not kept (outfit.ts junkNow), repairs, tops up
// the HP potions, buys gear upgrades, and walks back to its area. Fewer
// than BAG_TRIP_MIN_SALE things to sell, or a trip that left the bag
// nearly full, is said once and not walked again for BAG_TRIP_RETRY_MS.
const BAG_CHECK_MS = 5000;
const BAG_TRIP_FREE = 5;
const QUEST_CHECK_MS = 60000;
const BAG_TRIP_MIN_SALE = 3;
const BAG_TRIP_RETRY_MS = 30 * 60000;
const BAG_TRIP_SHOP = "Blacksmith";
const PET_HANDOVER_MAX = 10;

export interface PotionRule {
	enabled: boolean;
	hpBelow: number;
	mpBelow: number;
}

export interface HuntPlan {
	readonly targets: readonly string[];
	readonly avoid: readonly string[];
	readonly radius: number;
	readonly center: WorldPoint;
	readonly skills: readonly number[];
	readonly buffs: readonly number[];
	readonly loot: boolean;
	readonly lootRadius: number;
	readonly stopAtLevel?: number;
	readonly maxMinutes?: number;
	// Skip monsters more than this many levels above the character.
	readonly maxLevelAbove: number;
	// Monster ranks besides ordinary ones that may be attacked.
	readonly ranks: readonly string[];
	// Leave monsters another player is fighting alone.
	readonly avoidContested: boolean;
	// Keep to this area even when it is outgrown or thin (areaTick).
	readonly stay?: boolean;
}

export interface Goal {
	readonly kind: "level" | "kills" | "gold";
	readonly target: number;
	readonly start: number;
	readonly startedAt: number;
}

interface HuntState {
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
}

// The client's running counts a farm-spot sample is the difference of.
interface FarmCounters {
	readonly at: number;
	readonly kills: number;
	readonly exp: number;
	readonly levelSum: number;
	readonly levelKills: number;
}

// One farm-spot sample's part of the area rate (noteAreaRate).
interface AreaSample {
	readonly minutes: number;
	readonly exp: number;
}

function sampleRate( samples: readonly AreaSample[] ): number {
	const minutes = samples.reduce( ( sum, s ) => sum + s.minutes, 0 );
	return minutes > 0 ? samples.reduce( ( sum, s ) => sum + s.exp, 0 ) / minutes : 0;
}

/*
================
workingPlan

The plan a hunt works for: a fight on the way's own plan is only the
moment's, the one it hands back to is what a hold, an errand or a death
comes back to.
================
*/
function workingPlan( h: HuntState ): HuntPlan {
	return h.returnTo ?? h.plan;
}

export interface RuntimeDeps {
	readonly client: HeadlessClient;
	readonly nav: NavQuery | null;
	// Walk lengths for quest spots and hunting areas (default: asked of nav).
	readonly walks?: Walks;
	readonly chat: ChatGuard;
	readonly store: Store | null;
	readonly character: string;
	// The shard's quests; without them no quest errands run.
	readonly quests?: QuestCatalog;
}

/*
================
Runtime
================
*/
export class Runtime {
	potion: PotionRule = { enabled: true, hpBelow: 50, mpBelow: 30 };
	rules: Rule[] = [];
	goals: Goal[] = [];
	follow: { name: string; distance: number; } | null = null;
	// The running errand, and the hunt it resumes afterwards (runTask).
	task: { name: string; startedAt: number; plan?: HuntPlan | null; } | null = null;
	lastPlan: HuntPlan | null = null;
	private hunt: HuntState | null = null;
	private timer: ReturnType<typeof setInterval> | null = null;
	private lastHpPotionAt = 0;
	private lastMpPotionAt = 0;
	private warnedNoHpPotion = false;
	// When HP potions were drunk (the burn, supplyTick), and whether the
	// heavy burn was told for this hunt.
	private hpDrinks: number[] = [];
	private warnedHeavyBurn = false;
	private warnedBroke = false;
	private warnedThinTrip = false;
	// When Berserk was last fired (fireBerserk).
	private berserkAt = 0;
	// When the Item Mall may be asked again after a refusal (mallSupplies).
	private mallRefusedUntil = 0;
	// The quickslot layout last written, when it was last checked, and the
	// slots the AI wrote (syncQuickslots).
	// When a pet summon was last tried, and whether one is under way (petTick).
	private petTriedAt = 0;
	private petSummoning = false;
	// Pick-up pets whose mode was looked at once (petModeTick), or set by
	// the model itself (sro_pet action=pickup).
	private readonly petModeSeen = new Set<number>();
	// The full bag (bagTick): next check, no trip before, a hand-over under way.
	private bagCheckAt = 0;
	private bagTripBlockedUntil = 0;
	private handingOver = false;
	// The quest check (questTick).
	private questCheckAt = 0;
	private questing = false;
	private readonly walks: Walks;
	// Walks with the ferries and gates on the way (travel.ts).
	private readonly journeys: Journeys;
	// Where the character last stood in town (areas are walked to from there).
	home: WorldPoint | undefined;
	// The area check (areaTick): when next, a search under way, the last move.
	private areaCheckAt = 0;
	private areaSearching = false;
	private areaMovedAt = 0;
	// The last plan actually hunted: where a failed walk's resume goes.
	private hunted: HuntPlan | undefined;
	// The EXP samples of the area hunted now (noteAreaRate).
	private areaRate: { x: number; y: number; samples: AreaSample[]; best: number; } | undefined;
	private readonly questDuty: QuestDuty;
	// When the premium package may be tried again (ensurePremium).
	private premiumRetryAt = 0;
	private premiumBuying = false;
	// The mall stock check (ensureStock), and until when a damage scroll runs.
	private stockRetryAt = 0;
	private stocking = false;
	private damageUntil = 0;
	// The build check (buildTick): when next, whether a run is out, and the
	// "level:SP:stat points" a run spent nothing at (not tried again there).
	private buildCheckAt = 0;
	private building = false;
	private buildStuckAt = "";
	// The gear check (outfitTick): when next, the bags it last saw, when it
	// last ran, whether a run is out, the items the game refused (cleared at
	// a level-up), and the level each gear shop was last looked at.
	private outfitCheckAt = 0;
	private outfitKey = "";
	private outfitAt = 0;
	private outfitting = false;
	private outfitLevel = 0;
	private readonly outfitFailed = new Set<string>();
	private readonly gearShopLevel = new Map<string, number>();
	private quickslotKey = "";
	private quickslotsAt = 0;
	private readonly quickslotsOwned = new Set<number>();
	// Buffs skipped for the worn gear, noted once each ("plan buffs|id").
	private readonly gearSkipped = new Set<string>();
	// Until when the last speed potion or scroll runs (speedUp), and when the
	// mall may be asked for a speed scroll again after it had none.
	private speedUntil = 0;
	private speedScrollRefusedUntil = 0;
	// When the speed skill was last cast (keepSpeed).
	private speedCastAt = 0;
	// The item side of the speed (speedTick, useSpeedItem): next look, and
	// a use or purchase under way.
	private speedItemCheckAt = 0;
	private speedItemBusy = false;
	// HP last tick and when it last fell (underAttack), and the hunt a fight
	// on the way interrupted (startDefence).
	private lastHp = 0;
	private hitAt = 0;
	private defendPending = false;
	// The search radius a thin area widened to (widenTick), kept across
	// the hunt's restarts at the same centre (a supply trip, a hold).
	private wide: { readonly x: number; readonly y: number; readonly reach: number; } | null = null;
	// Where this character farmed and how it went (spots.ts).
	private spots: FarmSpot[] = [];
	// When the last supply trip set off, and how long the last one took to
	// get back to the hunt (startHunt measures it).
	private supplyTripAt = 0;
	private lastSupplyTripMs = 0;
	private readonly ruleFiredAt = new Map<string, number>();
	private eventCursor = 0;
	private lastFollowAt = 0;
	private followLost = false;
	private readonly client: HeadlessClient;
	private readonly holds = new Set<string>();
	private resumePlan: HuntPlan | null = null;
	// Deaths while hunting, and the hunt a death interrupted (deathReflex).
	private deathTimes: number[] = [];
	private recovery: { plan: HuntPlan | null; diedAt: number; askedAt: number; scrollAt?: number; } | null = null;
	// A restock the purse could not pay, and the gold then: the restock rule
	// waits until there is more (restockAffordable).
	private brokeFor: { item: string; gold: number; } | null = null;
	// When a revival was last asked for (requestRevive): one request per
	// death, whoever asks.
	private lastReviveAt = 0;
	// The running task was cancelled (cancelTask): its walks stop and the
	// hunt it led back to does not start.
	private taskAborted = false;
	private lastAmmoMoveAt = 0;
	// Refused actions left alone (refusals.ts) and refusals in a row per
	// action; each bench said once per cause. The item used last and when
	// the last skill was pressed tell an item's refusal from a skill's.
	// A cast refused for want of ammunition, and the last repair errand a
	// broken weapon sent (weaponBroken).
	private readonly bench = new Bench();
	private readonly ledger = new RefusalLedger();
	private readonly benchTold = new Set<string>();
	private readonly leftTold = new Set<number>();
	private lastItemUse: { readonly codename: string; readonly at: number; } | null = null;
	private lastCastAt = 0;
	private ammoShortAt = 0;
	private repairAskedAt = 0;
	// The skill last cast and the refusals and rests per skill (skillRefused).
	private lastCastSkill = 0;
	private readonly skillRefusals = new Map<number, number>();
	private readonly skillRestUntil = new Map<number, number>();
	// Wall-clock time until which a pressed skill is not pressed again.
	private readonly pressHeldUntil = new Map<number, number>();
	// Blocked-line refusals against the current target (lineBlocked).
	private blockedTarget = 0;
	private blockedCount = 0;
	// Line checks per monster gid (checkLines), the ones in flight, and when
	// targets were left for walls (wallSkipped).
	private readonly lines = new Map<
		number,
		{ clear: boolean; route?: number; corner?: WorldPoint; at: number; from: WorldPoint; }
	>();
	private readonly lineChecks = new Set<number>();
	private wallSkips: number[] = [];
	private warnedWalled = false;
	// Attackers left for walls (wallSkipped), until when.
	private readonly walledUntil = new Map<number, number>();
	// The last frozen patrol (patrolFrozen): the centre and when.
	private frozenAt: { centre: WorldPoint; at: number; } | null = null;
	// The automatic attack rotation and the learned skills it was built from.
	private autoRotation: readonly number[] = [];
	private autoRotationKey = "";

	constructor( private readonly deps: RuntimeDeps ) {
		this.client = deps.client;
		this.eventCursor = deps.client.lastEventSeq();
		this.walks = deps.walks ?? new Walks( deps.nav );
		this.journeys = new Journeys( this.walks );
		deps.client.journeys = this.journeys;
		this.questDuty = new QuestDuty(
			deps.client,
			{ walk: deps.nav, reach: this.journeys.lengthFor( () => traveller( deps.client ) ) },
			deps.store,
			deps.character
		);
		const saved = deps.store?.loadPlaybook( deps.character );
		if ( saved ) this.restore( saved );
	}

	start() {
		if ( this.timer ) return;
		this.timer = setInterval( () => {
			try {
				this.tick();
			} catch ( error ) {
				this.client.note( "runtime-error", String( error ) );
			}
		}, TICK_MS );
	}

	stop() {
		if ( this.timer ) clearInterval( this.timer );
		this.timer = null;
		this.hunt = null;
		this.follow = null;
		this.holds.clear();
		this.resumePlan = null;
	}

	get character(): string {
		return this.deps.character;
	}

	// ============================================================================
	// holds

	/*
	================
	hold

	Stop acting for reason; the hunt in progress is kept to resume.
	================
	*/
	hold( reason: string ) {
		if ( this.holds.has( reason ) ) return;
		if ( !this.holds.size && this.hunt ) {
			this.resumePlan = workingPlan( this.hunt );
			this.hunt = null;
		}
		this.holds.add( reason );
	}

	/*
	================
	release

	The last hold gone, the interrupted hunt starts again (with a walk
	back to its area when the character is elsewhere now).
	================
	*/
	release( reason: string ) {
		if ( !this.holds.delete( reason ) || this.holds.size ) return;
		const plan = this.resumePlan;
		this.resumePlan = null;
		this.eventCursor = this.client.lastEventSeq();
		if ( plan && !this.task && this.client.inWorld() ) this.startHunt( plan );
	}

	held(): boolean {
		return this.holds.size > 0;
	}

	// ============================================================================
	// playbook persistence

	private restore( saved: Playbook ) {
		this.rules = saved.rules ?? [];
		if ( saved.potion ) this.potion = { ...saved.potion };
		if ( saved.hunt ) this.lastPlan = { ...saved.hunt, center: { ...saved.hunt.center, dungeon: false } };
		if ( Array.isArray( saved.spots ) ) this.spots = saved.spots;
		if ( saved.home ) this.home = { x: saved.home.x, y: saved.home.y, dungeon: false };
		if ( saved.recall ) restoreRecall( this.client, { x: saved.recall.x, y: saved.recall.y, dungeon: false } );
	}

	save() {
		const hunt: SavedHunt | undefined = this.lastPlan ?
			{
				targets: this.lastPlan.targets,
				avoid: this.lastPlan.avoid,
				radius: this.lastPlan.radius,
				center: { x: this.lastPlan.center.x, y: this.lastPlan.center.y },
				skills: this.lastPlan.skills,
				buffs: this.lastPlan.buffs,
				loot: this.lastPlan.loot,
				lootRadius: this.lastPlan.lootRadius,
				maxLevelAbove: this.lastPlan.maxLevelAbove,
				ranks: this.lastPlan.ranks,
				avoidContested: this.lastPlan.avoidContested,
				...(this.lastPlan.stay ? { stay: true } : {})
			} :
			undefined;
		const recall = lastRecall( this.client );
		this.deps.store?.savePlaybook( this.deps.character, {
			rules: this.rules,
			hunt,
			potion: this.potion,
			spots: this.spots,
			...(this.home ? { home: { x: Math.round( this.home.x ), y: Math.round( this.home.y ) } } : {}),
			...(recall ? { recall: { x: Math.round( recall.x ), y: Math.round( recall.y ) } } : {})
		} );
	}

	setRules( rules: Rule[] ) {
		this.rules = rules;
		this.ruleFiredAt.clear();
		this.save();
	}

	setPotion( rule: PotionRule ) {
		this.potion = rule;
		this.save();
	}

	// ============================================================================
	// hunting

	/*
	================
	oneImbue

	One imbue is up at a time (the server refuses a second), so a plan's
	buffs keep one: of the saved build's first element mastery (Fire for
	most Chinese builds, Cold for force), its highest learned line, else
	the first listed. The press of the other came back refused every buff
	round (skills session, 2026-11-27: Fire and Cold imbues together).
	================
	*/
	private oneImbue( plan: HuntPlan ): HuntPlan {
		const g = this.client.gameplay, catalog = g?.skillCatalog ?? [];
		const element = ( name: string | undefined ) => IMBUE.exec( name ?? "" )?.[1];
		const of = ( id: number ) => element( catalog.find( s => s.id === id )?.name );
		const imbues = plan.buffs.filter( id => of( id ) );
		if ( imbues.length < 2 ) return plan;
		const build = savedBuild( this.deps.store, this.deps.character );
		const preferred = build?.masteries.map( id => IMBUE_ELEMENTS[id] ).find( e => !!e ) ?? of( imbues[0] );
		const learned = new Set( g?.skills ?? [] );
		const tier = ( row: { level: number; masteries: readonly { Level: number; }[]; } ) =>
			Math.max( 0, ...row.masteries.map( m => m.Level ) ) * 1000 + row.level;
		const best = catalog.filter( row => learned.has( row.id ) && element( row.name ) === preferred )
			.sort( ( a, b ) => tier( b ) - tier( a ) )[0];
		const keep = best?.id ?? imbues.find( id => of( id ) === preferred ) ?? imbues[0];
		const at = plan.buffs.indexOf( imbues[0] );
		const buffs = plan.buffs.filter( id => !of( id ) );
		buffs.splice( Math.min( at, buffs.length ), 0, keep );
		const label = ( id: number ) => nameForSkill( catalog.find( s => s.id === id )?.name );
		this.client.note(
			"hunt",
			`Buffs: one imbue at a time; kept ${label( keep )}, dropped ${
				imbues.filter( id => id !== keep ).map( label ).join( ", " )
			}`
		);
		return { ...plan, buffs };
	}

	/*
	================
	startHunt

	Far from the area (a resumed plan, a revival in town), the hunt first
	walks there along a server route; approach=false is that walk's own
	restart, so a blocked route cannot loop. returnTo makes it a fight on
	the way (startDefence): the plan kept and saved stays returnTo.
	================
	*/
	startHunt( request: HuntPlan, approach = true, returnTo: HuntPlan | null = null ) {
		let plan = this.oneImbue( request );
		this.recovery = null;
		const here = this.client.localPosition()?.point;
		if ( approach && here && distance( here, plan.center ) > plan.radius + APPROACH_SLACK ) {
			this.lastPlan = plan;
			this.save();
			const stock = this.leaveTownStock();
			this.runTask(
				stock ? `stock up on potions, then ${WALK_TASK}` : WALK_TASK,
				async () => {
					// Short of potions is no reason to stay in town: say so and go.
					if ( stock ) {
						try {
							this.client.note( "task", await this.restockTrip( stock.npc, stock.item, stock.quantity ) );
						} catch ( error ) {
							const why = error instanceof Error ? error.message : String( error );
							this.client.note( "task", `Leaving without potions: ${why}` );
						}
					}
					if ( this.taskAborted ) return "cancelled";
					// Worn gear is repaired before the way out, not after it breaks.
					await this.repairBeforeLeaving();
					if ( this.taskAborted ) return "cancelled";
					// The quests' NPCs first, while still in town.
					plan = await this.townQuests( plan );
					if ( this.taskAborted ) return "cancelled";
					// Back to a farm the last recall left: by reverse return.
					if ( inTown( this.client ) ) await reverseToSpot( this.client, plan.center, 0 );
					const r = await this.walkToArea( plan );
					if ( this.taskAborted ) return "cancelled";
					if ( r.attacked ) {
						this.defendPending = true;
						return "attacked on the way: fighting back first";
					}
					if ( !r.reached ) {
						throw new Error(
							`stopped at (${r.at.x.toFixed( 0 )}, ${r.at.y.toFixed( 0 )})${r.note ? `: ${r.note}` : ""}`
						);
					}
					return "arrived";
				},
				false,
				plan
			);
			return;
		}
		if ( this.supplyTripAt ) {
			this.lastSupplyTripMs = Date.now() - this.supplyTripAt;
			this.supplyTripAt = 0;
		}
		this.hunt = {
			plan,
			startedAt: Date.now(),
			killsAtStart: this.client.kills,
			expAtStart: this.client.expGained,
			potionsAtStart: potionCount( this.client, "hp" ),
			resting: false,
			restHp: 0,
			target: 0,
			targetSince: 0,
			lastAttackAt: 0,
			lastCastAt: 0,
			lastBuffAt: 0,
			skipped: new Set(),
			defending: new Set(),
			pickupTries: new Map(),
			picking: 0,
			pickingSince: 0,
			lootUntil: 0,
			idleSince: 0,
			patrolIndex: 0,
			patrolling: false,
			patrolBest: Infinity,
			patrolBestAt: 0,
			returnTo,
			reach: this.reachFor( plan, returnTo ),
			windowAt: Date.now(),
			windowIdleMs: 0,
			lastTickAt: Date.now(),
			reachAt: Date.now(),
			thinTold: false,
			spotFrom: this.farmCounters( Date.now() ),
			patrolAt: null,
			patrolStillSince: 0,
			patrolSeenAt: 0
		};
		void this.ensurePremium().then( () => this.ensureStock() );
		// A fight on the way is no plan of its own: the plan to resume, to
		// save and to come back to stays the one it interrupted (playtest,
		// 2026-11-27: a radius-15 fight became the saved hunt, and the
		// character patrolled that empty ring after the next errand).
		this.lastPlan = returnTo ?? plan;
		if ( !returnTo ) this.hunted = plan;
		this.follow = null;
		this.save();
		if ( returnTo ) return;
		this.client.note(
			"hunt",
			`Hunt started: radius ${plan.radius} around (${plan.center.x.toFixed( 0 )}, ${plan.center.y.toFixed( 0 )})${
				this.hunt.reach > plan.radius ?
					`, searching to radius ${Math.round( this.hunt.reach )} (thin before)` :
					""
			}`
		);
	}

	stopHunt( reason: string ) {
		// The model stopping the hunt also stops a death's way back to it.
		if ( this.recovery?.plan ) this.recovery = { ...this.recovery, plan: null };
		if ( !this.hunt ) return;
		const minutes = (Date.now() - this.hunt.startedAt) / 60000;
		const kills = this.client.kills - this.hunt.killsAtStart;
		this.client.note(
			"hunt-stopped",
			`Hunt stopped (${reason}) after ${minutes.toFixed( 1 )} min, ${kills} kills`
		);
		this.hunt = null;
	}

	hunting(): boolean {
		return this.hunt !== null;
	}

	/*
	================
	leaveTownStock

	What to buy before walking out to a hunt: nothing with enough HP
	potions; otherwise the playbook's own restock (its NPC, item and
	quantity), or the cheapest HP potion the Herbalist sells. Nothing
	either when the character has no gold: a new character would walk to
	the Herbalist only to be refused (once its progression has loaded; an
	unknown purse still tries).
	================
	*/
	leaveTownStock(): { npc: string; item: string; quantity: number; } | null {
		if ( potionCount( this.client, "hp" ) >= LEAVE_TOWN_MIN_POTIONS ) return null;
		const own = this.rules.find( r => r.enabled !== false && r.do.action === "restock" )?.do;
		const stock = own?.action === "restock" ?
			{ npc: own.npc, item: own.item, quantity: own.quantity } :
			{ ...LEAVE_TOWN_DEFAULT };
		// A purse that buys not even one stays out of the shop.
		return this.restockAffordable( stock.item ) ? null : stock;
	}

	/*
	================
	attackSkills

	The hunt's rotation: the plan's own list, or, when it names none,
	every learned attack skill (an active, trainable skill cast at a
	target), the highest level first. Reflexes are the runtime's (owner,
	2026-11-27): a hunt does not fall back to bare normal attacks while the
	character knows better. Rebuilt only when the learned skills change.
	================
	*/
	attackSkills( plan: HuntPlan ): readonly number[] {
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
			const kinds = row?.admit?.weaponKinds;
			const weaponFits = !kinds || kinds[0] === ANY_WEAPON && kinds[1] === ANY_WEAPON || kinds.includes( weapon );
			// The row's item pairs too, such as a shield (gear.ts skillGearFits).
			return weaponFits && skillGearFits( row, g?.inventory ?? [] );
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
		const wanted = [ ...new Set( named.map( id => this.currentSkill( id ) ) ) ];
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

	huntSummary(): string {
		if ( this.holds.has( "player" ) ) return "paused: the player has the controls";
		if ( this.holds.size ) {
			return `paused until the character is back${this.resumePlan ? " (then hunting again)" : ""}`;
		}
		if ( this.task ) return `${this.task.name} (${((Date.now() - this.task.startedAt) / 1000).toFixed( 0 )} s)`;
		const h = this.hunt;
		if ( !h ) return this.follow ? `following ${this.follow.name}` : "idle";
		if ( h.returnTo ) return "fighting back on the way to the hunting area";
		const minutes = (Date.now() - h.startedAt) / 60000;
		const target = h.target ? this.client.entities.get( h.target ) : undefined;
		const doing = h.target ?
			`fighting ${target ? this.client.displayName( target ) : `gid ${h.target}`}` :
			h.patrolling ?
			"patrolling for monsters" :
			"looking for a target";
		const wider = h.reach > h.plan.radius ? `, searching to radius ${Math.round( h.reach )}` : "";
		return `hunting (${minutes.toFixed( 1 )} min, ${this.client.kills - h.killsAtStart} kills, ${doing}${wider})`;
	}

	/*
	================
	farmSpots

	The farm spots proven for a level, best first, as lines (status).
	================
	*/
	farmSpots( level: number, count = 3 ): string[] {
		return spotsFor( this.spots, level ).slice( 0, count ).map( spotText );
	}

	// ============================================================================
	// tasks

	/*
	================
	runTask

	Run a long errand in the background. The hunt it interrupts resumes
	afterwards, back at its centre, unless the errand itself ended it.
	================
	*/
	runTask( name: string, work: () => Promise<string>, resumeHunt = true, after: HuntPlan | null = null ): boolean {
		if ( this.task ) return false;
		const walkTask = name.endsWith( WALK_TASK );
		const plan = after ?? (resumeHunt && this.hunt ? workingPlan( this.hunt ) : null);
		this.hunt = null;
		this.task = { name, startedAt: Date.now(), plan };
		this.taskAborted = false;
		this.client.note( "task", `${name} started` );
		void (async () => {
			let failed = false;
			try {
				const summary = await work();
				this.client.note( "task-done", `${name}: ${summary}` );
			} catch ( error ) {
				failed = true;
				closeNpc( this.client );
				this.client.note(
					"task-failed",
					`${name} failed: ${error instanceof Error ? error.message : String( error )}`
				);
			}
			// Back to work after an errand that did its job. One that failed
			// (no potions bought, an NPC unreached) is the model's to rethink:
			// walking back to the hunt without what it went for killed
			// characters (playtest, 2026-11-27). Under a hold the plan waits
			// for the release instead.
			try {
				// The errand may have moved the area it leads back to (townQuests).
				const plan = this.task?.plan ?? null;
				if ( this.taskAborted ) {
					// Cancelled: the character stays where the walk stopped.
				} else if ( failed && plan ) {
					// A walk that failed is not tried again by resume: resume goes
					// to the area hunted before (playtest, 2026-11-28: the same
					// failing walk started again).
					const before = walkTask ? this.hunted : undefined;
					this.lastPlan = before ?? plan;
					this.save();
					this.client.note(
						"hunt-stopped",
						before && before !== plan ?
							`${name} failed, so the hunt waits here: sro_hunt_start resume=true goes back to ${
								fmtPoint( before.center )
							}, or start another area` :
							`${name} failed, so the hunt waits here: fix it, then sro_hunt_start resume=true`
					);
				} else if ( plan && this.holds.size ) this.resumePlan = plan;
				else if ( plan && this.defendPending ) {
					this.defendPending = false;
					this.startDefence( plan );
				} else if ( plan && this.client.inWorld() && !this.client.isDead() ) {
					const errandAt = this.task?.startedAt ?? Date.now();
					this.task = { name: "walk back to the hunting area", startedAt: Date.now() };
					await reverseToSpot( this.client, plan.center, errandAt );
					const r = await this.walkToArea( plan );
					if ( this.taskAborted ) return;
					if ( r.attacked ) this.startDefence( plan );
					else if ( r.reached ) this.startHunt( plan, false );
					else {this.client.note(
							"hunt-stopped",
							`Could not get back to the hunting area: stopped at (${r.at.x.toFixed( 0 )}, ${
								r.at.y.toFixed( 0 )
							})${r.note ? ` (${r.note})` : ""}`
						);}
				}
			} catch ( error ) {
				// The way back can be cut by a hold or a lost connection.
				if ( plan && this.holds.size ) this.resumePlan ??= plan;
				this.client.note(
					"hunt-stopped",
					`Could not get back to the hunting area: ${
						error instanceof Error ? error.message : String( error )
					}`
				);
			} finally {
				this.task = null;
			}
		})();
		return true;
	}

	/*
	================
	walkToArea

	Walk into a hunting area: done once inside its radius (the centre
	itself may be a rock or a crowd), walking again while each walk comes
	nearer, and stopping at once when something hits the character on
	the way (the caller fights back, startDefence).
	================
	*/
	private async walkToArea( plan: HuntPlan ): Promise<{
		reached: boolean;
		attacked: boolean;
		at: WorldPoint;
		note?: string;
	}> {
		const c = this.client;
		const inside = () => {
			const at = c.localPosition()?.point;
			return !!at && distance( at, plan.center ) <= plan.radius;
		};
		let best = Infinity;
		await this.speedUp( plan.center );
		// Over the river or in another town: the ferry or gate first.
		const crossing = await crossToward(
			c,
			this.deps.nav,
			plan.center,
			TRIP_TIMEOUT_MS,
			() => this.taskAborted || this.walkThreat()
		);
		const where = () => c.localPosition()?.point ?? plan.center;
		if ( !this.taskAborted && !c.isDead() && this.walkThreat() ) {
			return { reached: false, attacked: true, at: where() };
		}
		if ( crossing ) return { reached: false, attacked: false, at: where(), note: crossing };
		for ( let walk = 0;; walk++ ) {
			const r = await walkTo(
				c,
				this.deps.nav,
				plan.center,
				TRIP_TIMEOUT_MS,
				() => this.taskAborted || inside() || this.walkThreat()
			);
			const left = distance( r.at, plan.center );
			if ( left <= plan.radius + APPROACH_SLACK ) return { reached: true, attacked: false, at: r.at };
			if ( !this.taskAborted && !c.isDead() && this.walkThreat() ) {
				return { reached: false, attacked: true, at: r.at };
			}
			if (
				this.taskAborted || c.isDead() || r.blocked || walk + 1 >= AREA_WALKS ||
				left > best - AREA_WALK_PROGRESS
			) {
				return { reached: false, attacked: false, at: r.at, note: r.note };
			}
			best = left;
		}
	}

	/*
	================
	underAttack

	HP fell within HIT_RECENT_MS and a live monster stands within
	DEFEND_RADIUS.
	================
	*/
	private underAttack(): boolean {
		if ( Date.now() - this.hitAt > HIT_RECENT_MS ) return false;
		const here = this.client.localPosition()?.point;
		return !!here &&
			this.client.tracked().some( e =>
				e.kind === "monster" && e.hp !== 0 && distance( e.pos, here ) <= DEFEND_RADIUS
			);
	}

	/*
	================
	walkThreat

	Whether an attack stops a walk to the hunting area: always with HP under
	WALK_FIGHT_HP, else only for an attacker less than WALK_IGNORE_BELOW
	levels under the character. Stopping for every weak monster made a short
	walk take minutes (playtest, 2026-11-28).
	================
	*/
	private walkThreat(): boolean {
		if ( !this.underAttack() ) return false;
		const c = this.client, me = c.localVitals(), level = c.gameplay?.progression?.level;
		if ( !level || !me?.maxHp || (me.hp ?? me.maxHp) / me.maxHp < WALK_FIGHT_HP ) return true;
		const striking = this.attackers();
		if ( !striking.size ) return true;
		return c.tracked().some( e => striking.has( e.gid ) && (e.level ?? level) > level - WALK_IGNORE_BELOW );
	}

	/*
	================
	startDefence

	Hit on the way to a hunt: hunt whatever is around the character for
	a moment (any rank, any level), then walk on to the plan's area once
	nothing is left to fight (patrolTick).
	================
	*/
	private startDefence( plan: HuntPlan ) {
		const here = this.client.localPosition()?.point;
		if ( !here || this.client.isDead() ) return;
		this.client.note( "hunt", "Attacked on the way: fighting back, then walking on" );
		this.startHunt(
			{
				...plan,
				center: here,
				radius: DEFEND_RADIUS,
				targets: [],
				avoid: [],
				maxLevelAbove: DEFEND_LEVELS,
				// A plan saved before ranks existed has none.
				ranks: [
					...new Set( [ ...(plan.ranks ?? []), "champion", "giant", "elite", "strong elite", "party giant" ] )
				],
				avoidContested: false,
				stopAtLevel: undefined,
				maxMinutes: undefined
			},
			false,
			plan
		);
	}

	/*
	================
	replaceWalk

	A new plan takes the place of a walk to a hunting area: cancel it (it
	was refused as busy until sro_hunt_stop, playtest 2026-11-28).
	================
	*/
	replaceWalk(): boolean {
		return !!this.task?.name.endsWith( WALK_TASK ) && this.cancelTask( "a new hunting plan" );
	}

	/*
	================
	cancelTask

	Stop the running task at its next leg (sro_hunt_stop: the model wants
	the character to stay, not to finish the walk back to a hunt). False
	when nothing runs.
	================
	*/
	cancelTask( reason: string ): boolean {
		if ( !this.task || this.taskAborted ) return false;
		this.taskAborted = true;
		this.client.note( "task", `${this.task.name}: cancelled (${reason})` );
		return true;
	}

	/*
	================
	settleCancelled

	Wait up to waitMs for a cancelled task to end at its next leg: a new
	hunt asked right after sro_hunt_stop was refused as busy for half a
	minute (playtest, 2026-11-28).
	================
	*/
	async settleCancelled( waitMs: number ) {
		if ( this.task && this.taskAborted ) await this.client.sleepUntil( () => !this.task, waitMs );
	}

	// ============================================================================
	// tick

	private tick() {
		const c = this.client;
		if ( this.holds.size ) {
			// What happened during the hold is not for the rules to act on.
			this.eventCursor = c.lastEventSeq();
			return;
		}
		if ( !c.inWorld() || !c.gameplay ) return;
		if ( inTown( c ) ) this.home = c.localPosition()?.point;
		const fresh = c.eventsSince( this.eventCursor );
		// Each refusal is answered for what it is (refusals.ts, answerRefusal).
		// Blocked: the refusal the first time, the notice alone after that.
		let blocked = fresh.some( e => e.kind === "blocked" ), refused = false;
		for ( const e of fresh ) {
			if ( e.kind !== "refused" ) continue;
			const r = parseRefusal( e.text );
			if ( r?.family === "cast" && r.code === BLOCKED_LINE_REFUSAL ) blocked = true;
			else if ( r ) refused = this.answerRefusal( r, Date.now() ) || refused;
			else if ( /Skill refused/.test( e.text ) ) {
				this.skillRefused( Date.now(), -1 );
				refused = true;
			}
		}
		if ( blocked ) this.lineBlocked();
		else if ( !refused && fresh.some( e => e.kind === "kill" ) ) this.skillRefusals.clear();
		if ( fresh.some( e => e.kind === "target-lost" ) ) this.targetLost();
		// A pickup the server refuses for good (gone, another player's, not
		// pickable) is not tried again: one item drew five refusals in a row
		// (playtest, 2026-11-27).
		const h = this.hunt;
		if ( h?.picking && fresh.some( e => e.kind === "refused" && PICKUP_REFUSED.test( e.text ) ) ) {
			h.pickupTries.set( h.picking, PICKUP_TRIES );
			h.picking = 0;
		}
		this.eventCursor = c.lastEventSeq();
		const hpNow = c.localVitals()?.hp;
		if ( hpNow !== undefined ) {
			if ( hpNow < this.lastHp ) this.hitAt = Date.now();
			this.lastHp = hpNow;
		}
		this.checkGoals();
		if ( !this.task ) this.runRules( new Set( fresh.map( e => e.kind ) ) );
		if ( c.isDead() ) {
			if ( this.hunt ) {
				const plan = workingPlan( this.hunt );
				this.spotTick( this.hunt, Date.now(), 1 );
				this.stopHunt( "character died" );
				this.deathReflex( plan );
			} else if ( this.task && !this.taskAborted && !this.recovery ) {
				// Died on an errand (a supply walk): the errand is over, and the
				// character revives in town as a hunt death does, going back to
				// the hunt the errand came from. Left alone it lay dead while the
				// errand's walk failed (playtest, 2026-11-27).
				const plan = this.task.plan ?? null;
				this.cancelTask( "character died" );
				if ( plan ) this.deathReflex( plan );
				else this.recovery = { plan: null, diedAt: Date.now(), askedAt: 0 };
			}
			this.recoveryTick();
			return;
		}
		if ( this.recovery ) this.recoveryTick();
		this.drinkPotions();
		if ( this.task ) {
			// On an errand's walk the speed is kept up too: the skill, or an
			// item without it.
			if ( c.gameplay.moving ) {
				this.keepSpeed( Date.now() );
				this.speedTick( Date.now() );
			}
			return;
		}
		if ( this.hunt ) this.huntTick( this.hunt );
		else if ( this.follow ) this.followTick( this.follow );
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
	restockAffordable( item: string ): string | null {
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
	supplyPrice( item: string ): number | undefined {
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
	affordableCount( item: string ): number {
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
	private async restockTrip( npc: string, item: string, quantity: number ): Promise<string> {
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
			return [ done, ...await this.townOutfit( npc ) ].join( " " );
		} catch ( error ) {
			if ( error instanceof Error && error.message.startsWith( "Not enough gold" ) ) {
				this.brokeFor = { item, gold: Number( this.client.gameplay?.progression?.gold ?? 0 ) };
			}
			throw error;
		}
	}

	/*
	================
	burnPerMinute

	HP potions drunk a minute, over the last BURN_WINDOW_MS.
	================
	*/
	burnPerMinute( now = Date.now() ): number {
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
	private supplyTick( h: HuntState, now: number ): boolean {
		const me = this.client.localVitals();
		if ( !me?.maxHp ) return false;
		const left = potionCount( this.client, "hp" ), burn = this.burnPerMinute( now );
		if ( burn < HEAVY_BURN_PER_MIN / 2 ) this.warnedHeavyBurn = false;
		if ( burn > HEAVY_BURN_PER_MIN && !this.warnedHeavyBurn ) {
			this.warnedHeavyBurn = true;
			this.client.note(
				"hunt",
				`This area costs about ${
					Math.round( burn )
				} HP potions a minute: an easier area would pay better (sro_guide topic=hunt)`
			);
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
		// Silk first: a bag of 1,000 drinks from the mall, no walk (owner).
		const bags = this.potionBagsWanted();
		if ( bags.length && this.mallUsable() ) {
			return this.runTask( "potion bags from the Item Mall", () => this.mallSupplies( bags ) );
		}
		const own = this.rules.find( r => r.enabled !== false && r.do.action === "restock" )?.do;
		const stock = own?.action === "restock" ? own : LEAVE_TOWN_DEFAULT;
		const batch = this.affordableCount( stock.item );
		const refusal = this.restockAffordable( stock.item ) ?? (batch < SUPPLY_TRIP_MIN_BATCH ?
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
	private brokeRest( h: HuntState, hpPct: number, why: string ): boolean {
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

	/*
	================
	potionBagsWanted

	The mall potion bags to buy now: HP, and MP for a character with an MP
	pool, each the largest size whose drink heals at most half the pool
	(the smallest when none does), and only when that kind's bags are
	nearly empty. A bigger size after a level-up waits for the old bag
	to run low.
	================
	*/
	potionBagsWanted(): string[] {
		const me = this.client.localVitals(), wanted: string[] = [];
		for ( const kind of [ "hp", "mp" ] as const ) {
			const pool = kind === "hp" ? me?.maxHp : me?.maxMp;
			if ( !pool || potionBagCount( this.client, kind ) > SUPPLY_TRIP_MAX ) continue;
			const fit = POTION_BAG_SIZES.find( b => b.heals <= pool / 2 ) ??
				POTION_BAG_SIZES[POTION_BAG_SIZES.length - 1];
			// The fitting size, then smaller ones, then larger, should the mall lack it.
			const order = [
				fit,
				...POTION_BAG_SIZES.filter( b => b.size < fit.size ),
				...POTION_BAG_SIZES.filter( b => b.size > fit.size ).reverse()
			];
			for ( const b of order ) wanted.push( `ITEM_MALL_${kind.toUpperCase()}_SUPERSET_${b.size}_BAG` );
		}
		return wanted;
	}

	/*
	================
	mallSupplies

	Buy from the Item Mall: the first codename of each kind that the mall
	sells (codenames of one kind share their ITEM_MALL_ prefix up to the
	size). A refusal (no silk, nothing on offer) ends quietly: the mall is
	left alone for MALL_RETRY_MS and the next check buys with gold.
	================
	*/
	private async mallSupplies( codenames: readonly string[] ): Promise<string> {
		const groups = new Map<string, string[]>();
		for ( const codename of codenames ) {
			const kind = codename.replace( /_\d+_BAG$/, "" );
			groups.set( kind, [ ...(groups.get( kind ) ?? []), codename ] );
		}
		const bought: string[] = [];
		try {
			for ( const group of groups.values() ) bought.push( await buyMallItem( this.client, group ) );
		} catch ( error ) {
			this.mallRefusedUntil = Date.now() + MALL_RETRY_MS;
			const why = error instanceof Error ? error.message : String( error );
			return `${
				bought.length ? `${bought.join( " " )} ` : ""
			}The Item Mall could not sell the rest (${why}); the next check buys with gold.`;
		}
		return bought.join( " " ) || "nothing needed from the Item Mall";
	}

	/*
	================
	ammoStatus

	The status line for a shooting weapon: what is loaded and what the
	bag holds (arrows, or a mall quiver). Undefined for other weapons.
	================
	*/
	ammoStatus(): string | undefined {
		const inventory = this.client.gameplay?.inventory ?? [];
		const ammo = AMMUNITION[equippedWeaponKind( inventory )];
		if ( !ammo ) return undefined;
		const loaded = inventory.find( i => i.slot === AMMO_SLOT && ammo.codename.test( i.codename ?? "" ) );
		const spare = inventory.filter( i => i.slot >= BAG_FIRST_SLOT && ammo.codename.test( i.codename ?? "" ) );
		const inBag = spare.reduce( ( sum, i ) => sum + i.quantity, 0 );
		return `Ammunition: ${loaded?.quantity ?? 0} ${ammo.item}s loaded${
			loaded ? ` (${nameForCodename( loaded.codename )})` : ""
		}, ${inBag} in the bag${
			Date.now() < this.mallRefusedUntil ? "" : "; in the field a quiver comes from the Item Mall"
		}`;
	}

	/*
	================
	mallUsable

	The Item Mall may be asked: not after a recent refusal. The player's
	own window lets every purchase its catalogue lists through
	(copilot-commands.ts, owner's decision 2026-11-27).
	================
	*/
	private mallUsable(): boolean {
		return Date.now() >= this.mallRefusedUntil;
	}

	/*
	================
	speedUp

	Before a walk: cast the learned speed skill (keepSpeed), at any
	length. Without one, before a long walk: a speed item (useSpeedItem).
	A character with the skill never spends silk on a scroll (owner,
	2026-11-27: 20 silk an hour is dear).
	================
	*/
	private async speedUp( goal: { x: number; y: number; } ) {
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

	No learned speed skill: a speed effect is kept on all the time,
	hunting included (owner, 2026-11-27: "Người chơi đang ko dùng cuộn speed
	trong khi có silk và có cuộn speed để dùng"), looked at every
	SPEED_ITEM_CHECK_MS between fights and on an errand's walk
	(useSpeedItem). Not while the player holds the controls. With the
	skill, keepSpeed and the buffs keep it instead.
	================
	*/
	private speedTick( now: number ) {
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
	private async useSpeedItem( why: string ) {
		if ( this.speedItemBusy ) return;
		this.speedItemBusy = true;
		try {
			await this.speedItemNow( why );
		} finally {
			this.speedItemBusy = false;
		}
	}

	private async speedItemNow( why: string ) {
		const c = this.client, now = Date.now();
		const held = () =>
			(c.gameplay?.inventory ?? []).find( i =>
				i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && SPEED_POTION.test( i.codename ?? "" )
			);
		// None held: a speed scroll from the mall, when it sells them
		// (SRO_MALL_EXTRA_GOODS, owner 2026-11-27); a mall without them
		// is not asked again for SPEED_SCROLL_RETRY_MS.
		if ( !held() && this.mallUsable() && now >= this.speedScrollRefusedUntil ) {
			try {
				c.note( "task", await buyMallItem( c, SPEED_SCROLLS ) );
				await c.sleepUntil( () => !!held(), SPEED_SCROLL_WAIT_MS );
			} catch {
				this.speedScrollRefusedUntil = now + SPEED_SCROLL_RETRY_MS;
			}
		}
		const potion = held();
		if ( !potion || !this.useItem( potion.slot ) ) return;
		// A mall scroll lasts an hour, a potion half that.
		this.speedUntil = Date.now() +
			(SPEED_SCROLLS.some( s => s === potion.codename ) ? SPEED_SCROLL_MS : SPEED_POTION_MS);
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
	private speedRunning(): boolean {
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
	none.
	================
	*/
	private speedSkill(): number | undefined {
		const g = this.client.gameplay;
		if ( !g?.skillCatalog ) return undefined;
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
	private keepSpeed( now: number ): boolean {
		const id = this.speedSkill();
		if ( id === undefined || now - this.speedCastAt < SPEED_RECAST_MS || this.speedRunning() ) return false;
		if ( this.readySkill( [ id ] ) === undefined ) return false;
		this.pressSkill( id );
		this.speedCastAt = now;
		return true;
	}

	/*
	================
	premiumStatus

	The premium ticket running on the board and its time left, or none.
	================
	*/
	premiumStatus(): string {
		const c = this.client, rows = c.gameplay?.paramJobs ?? [];
		const ticket = rows.find( r => PREMIUM_TICKET.test( codenameForRef( r.itemRefObjId ) ?? "" ) );
		if ( !ticket ) return "Premium: none";
		const left = Math.max( 0, ticket.remainingSec - Math.max( 0, (c.simTimeMs - ticket.receivedAtMs) / 1000 ) );
		const name = ticket.reference.name || nameForCodename( codenameForRef( ticket.itemRefObjId ) );
		const days = Math.floor( left / 86400 ),
			hours = Math.floor( (left % 86400) / 3600 ),
			minutes = Math.floor( (left % 3600) / 60 );
		return `Premium: ${name}, ${days ? `${days} d ` : ""}${hours}:${String( minutes ).padStart( 2, "0" )} left`;
	}

	/*
	================
	ensurePremium

	No premium ticket running and silk enough: buy Premium Gold Time from the
	mall and use it. Quiet on any refusal, retried after PREMIUM_RETRY_MS.
	================
	*/
	private async ensurePremium() {
		const c = this.client, now = Date.now();
		if ( this.premiumBuying || now < this.premiumRetryAt || !this.mallUsable() ) return;
		if ( this.premiumStatus() !== "Premium: none" ) return;
		this.premiumBuying = true;
		this.premiumRetryAt = now + PREMIUM_RETRY_MS;
		try {
			const m = await openMall( c );
			if ( m.silk + m.earnedSilk < PREMIUM_MIN_SILK ) return;
			const held = () =>
				(c.gameplay?.inventory ?? []).find( i =>
					i.slot >= BAG_FIRST_SLOT && i.codename === PREMIUM_PACKAGE_ITEM
				);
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
	private bagItem( pattern: RegExp | string ) {
		return (this.client.gameplay?.inventory ?? []).find( i =>
			i.slot >= BAG_FIRST_SLOT && i.quantity > 0 &&
			(typeof pattern === "string" ? i.codename === pattern : pattern.test( i.codename ?? "" ))
		);
	}

	private bagCount( codename: string ): number {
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
	private premiumResurrections(): number {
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
	private resurrectInPlace(): boolean {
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
	on a refusal, tried again after STOCK_RETRY_MS.
	================
	*/
	private async ensureStock() {
		const c = this.client, now = Date.now();
		if ( this.stocking || now < this.stockRetryAt || !this.mallUsable() ) return;
		this.stocking = true;
		this.stockRetryAt = now + STOCK_RETRY_MS;
		const bought: string[] = [];
		try {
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
	damage scroll the bag holds, unless one still runs (30 minutes).
	================
	*/
	private damageScroll( target: TrackedEntity ) {
		const c = this.client, now = Date.now();
		if ( !target.rank || !DAMAGE_RANKS.has( target.rank ) || now < this.damageUntil ) return;
		const scroll = this.bagItem( DAMAGE_SCROLL );
		if ( !scroll || !this.useItem( scroll.slot ) ) return;
		this.damageUntil = now + DAMAGE_SCROLL_MS;
		c.note(
			"hunt",
			`Read ${nameForCodename( scroll.codename )}: +20% damage against ${target.rank} ${target.name}`
		);
	}

	/*
	================
	buildTick

	Between fights, at most every BUILD_CHECK_MS: when the saved build's
	plan has a step the points pay for (a level-up brought SP or stat
	points, or the SP grew to the next price), spend them as sro_build
	action=apply does, each change in a note. A run that spent nothing is
	not tried again until the level or the points change. The player
	taking the controls ends a run between steps.
	================
	*/
	private buildTick( now: number ) {
		const c = this.client, p = c.gameplay?.progression;
		if ( this.building || !p || now < this.buildCheckAt || this.held() ) return;
		this.buildCheckAt = now + BUILD_CHECK_MS;
		const key = `${p.level}:${p.skillPoints}:${p.statPoints}`;
		if ( key === this.buildStuckAt ) return;
		const build = savedBuild( this.deps.store, this.deps.character );
		if ( !build || !planFor( c, build ).length ) return;
		this.building = true;
		void applyBuild( c, build, () => this.held() || !c.inWorld() || c.isDead() ).then( result => {
			for ( const change of result.changes ) {
				c.note( "hunt", change.kind === "skill" ? change.text : `Build: ${change.text}` );
			}
			if ( result.refused ) c.note( "hunt", `Build: stopped, ${result.refused}` );
			const after = c.gameplay?.progression;
			this.buildStuckAt = result.changes.length || !after ?
				"" :
				`${after.level}:${after.skillPoints}:${after.statPoints}`;
		} ).catch( () => {
			// Out of the world mid-run: the next check starts over.
		} ).finally( () => {
			this.building = false;
		} );
	}

	/*
	================
	bagsKey

	A cheap fingerprint of the bag and the pets' bags: it changes with a
	loot, a purchase or a move.
	================
	*/
	private bagsKey(): string {
		const c = this.client;
		const rows = [
			...(c.gameplay?.inventory ?? []),
			...(c.gameplay?.cosRecords ?? []).flatMap( pet => pet.inventory ?? [] )
		];
		return `${rows.length}:${
			rows.reduce( ( sum, i ) => (sum * 31 + i.refObjId + i.slot * 7 + i.quantity) % 1e9, 0 )
		}`;
	}

	/*
	================
	outfitTick

	Between fights: wear the upgrades the bag or a pick-up pet's bag holds
	and take the pet's supplies into the bag (outfit.ts), each in a note.
	Not while the player holds the controls.
	================
	*/
	private outfitTick( now: number ) {
		const c = this.client;
		if ( this.outfitting || this.held() ) return;
		const key = this.bagsKey();
		const changed = key !== this.outfitKey;
		if ( !changed && now < this.outfitCheckAt ) return;
		if ( changed && now - this.outfitAt < OUTFIT_SOON_MS ) return;
		this.outfitKey = key;
		this.outfitAt = now;
		this.outfitCheckAt = now + OUTFIT_CHECK_MS;
		const level = c.gameplay?.progression?.level ?? 0;
		if ( level !== this.outfitLevel ) {
			this.outfitFailed.clear();
			this.outfitLevel = level;
		}
		const build = savedBuild( this.deps.store, this.deps.character );
		const wear = upgradesNow( c, build, true, this.outfitFailed ).length > 0;
		if ( !wear && !petSupplies( c, build ).length ) return;
		this.outfitting = true;
		const stop = () => this.held() || !c.inWorld() || c.isDead();
		void (async () => {
			for ( const note of await wearUpgrades( c, build, true, this.outfitFailed, stop ) ) c.note( "hunt", note );
			const taken = await unloadPet( c, stop, build );
			if ( taken.length ) c.note( "hunt", taken.join( "; " ) );
		})().catch( () => {
			// Out of the world mid-run: the next check starts over.
		} ).finally( () => {
			this.outfitting = false;
			this.outfitKey = this.bagsKey();
		} );
	}

	/*
	================
	townOutfit

	The gear part of a town errand, run after its own business: sell the
	junk (outfit.ts junkNow) at the NPC just visited, then, with gold above
	the supply reserve plus GEAR_KEEP_GOLD, buy each gear shop's upgrades,
	wear them and sell what they replaced. Each gear shop is looked at once
	per character level. Never fails the errand: a refusal is a note.
	================
	*/
	async townOutfit( at: string | undefined ): Promise<string[]> {
		const c = this.client;
		const build = savedBuild( this.deps.store, this.deps.character );
		const notes: string[] = [];
		const visit = async ( npc: string ) => {
			await goToNpc( c, this.deps.nav, { name: npc }, TRIP_TIMEOUT_MS, () => this.taskAborted );
			await openShop( c );
		};
		const sellHere = async () => {
			const sold = await sellJunk( c, build, true );
			if ( sold.count ) notes.push( `Sold ${sold.count} items for ${sold.gold} gold.` );
		};
		try {
			if ( at && junkNow( c, build, true ).length ) {
				await visit( at );
				await sellHere();
				closeNpc( c );
			}
			const gold = Number( c.gameplay?.progression?.gold ?? 0 );
			const keep = Math.floor( gold * SUPPLY_KEEP_GOLD ) + GEAR_KEEP_GOLD;
			const level = c.gameplay?.progression?.level ?? 0;
			for ( const npc of GEAR_SHOPS ) {
				if ( this.taskAborted || Number( c.gameplay?.progression?.gold ?? 0 ) <= keep ) break;
				if ( this.gearShopLevel.get( npc ) === level ) continue;
				this.gearShopLevel.set( npc, level );
				await visit( npc );
				const bought = await buyUpgrades( c, build, keep, () => this.taskAborted );
				notes.push( ...bought.map( line => `${line}.` ) );
				if ( bought.length ) await sellHere();
				closeNpc( c );
			}
		} catch ( error ) {
			closeNpc( c );
			notes.push( `Gear errand stopped: ${error instanceof Error ? error.message : String( error )}` );
		}
		for ( const line of notes ) c.note( "task", line );
		return notes;
	}

	/*
	================
	petTick

	Between fights with no pick-up pet out: summon one the bag can bring
	out, pickup on for everything. With one out: petModeTick.
	================
	*/
	private petTick() {
		const c = this.client, now = Date.now();
		// The pet picks the owner's list only (loot.ts pickupFilter): the
		// worn weapon names the ammunition.
		c.petPickupFilter( pickupFilter( equippedWeaponKind( c.gameplay?.inventory ?? [] ) ) );
		if ( this.petSummoning ) return;
		const out = ownPets( c )[0];
		if ( out ) {
			this.petModeTick( out.gid, out.commandMode ?? 0 );
			return;
		}
		if ( now - this.petTriedAt < PET_RETRY_MS ) return;
		if ( (c.gameplay?.progression?.level ?? 0) < PET_SUMMON_LEVEL ) return;
		if ( !summoners( c ).some( i => !summonerRefusal( i ) ) || this.attackers().size ) return;
		this.petTriedAt = now;
		this.petSummoning = true;
		void summonPickupPet( c )
			.then( r => {
				if ( r.ok ) c.note( "hunt", "Summoned the pick-up pet (pickup on)" );
			} )
			.catch( () => undefined )
			.finally( () => {
				this.petSummoning = false;
			} );
	}

	/*
	================
	petModeTick

	A pick-up pet out with its pickup on but not taking all that
	DEFAULT_PICKUP names (one summoned under the earlier default keeps its
	mode) is set to it, once per pet: a pet whose pickup is off, or whose
	mode the model chose (petPickupChosen), is left as it is, and so is a
	later change made in the player's window.
	================
	*/
	private petModeTick( gid: number, mode: number ) {
		if ( this.petModeSeen.has( gid ) || this.held() ) return;
		this.petModeSeen.add( gid );
		if ( !pickupOn( mode ) || pickupMode( mode, true, DEFAULT_PICKUP ) === mode ) return;
		const c = this.client, pet = ownPets( c ).find( p => p.gid === gid );
		if ( !pet ) return;
		this.petSummoning = true;
		void setPickup( c, pet, true, DEFAULT_PICKUP )
			.then( done => {
				if ( done ) c.note( "hunt", `The pet now picks up ${PICKUP_SHORT}` );
			} )
			.catch( () => undefined )
			.finally( () => {
				this.petSummoning = false;
			} );
	}

	/*
	================
	petPickupChosen

	The model set this pet's pickup itself: petModeTick leaves it.
	================
	*/
	petPickupChosen( gid: number ) {
		this.petModeSeen.add( gid );
	}

	/*
	================
	townQuests

	Before a hunt leaves town: the quests' errand at once, so the walk out
	is not walked back for it a minute later. The plan returned is the one
	to walk to (a quest may move the area); the running task resumes it.
	================
	*/
	private async townQuests( plan: HuntPlan ): Promise<HuntPlan> {
		const cat = this.deps.quests, c = this.client, now = Date.now();
		if ( !cat || this.questing || now < this.questCheckAt || !inTown( c ) ) return plan;
		if ( !autoQuests( this.deps.store, this.deps.character ) ) return plan;
		this.questCheckAt = now + QUEST_CHECK_MS;
		this.questing = true;
		const task = this.task, walking = task?.name ?? "";
		try {
			const step = await this.questDuty.step( cat, plan.center, now );
			if ( !step ) return plan;
			if ( step.errand ) {
				// Named for what it does: shown as the walk out, an errand of
				// several NPCs read as a stuck walk and was cancelled (playtest,
				// 2026-11-28).
				if ( task ) task.name = "quests before leaving town";
				c.note( "task", "Quests before leaving town: talking to the NPCs first; the walk out follows" );
				const done = await step.errand( () => this.taskAborted );
				c.note( "task", `Quests before leaving town: ${done}` );
			}
			const next = questHunt( plan, step.area?.center, step.champion );
			if ( step.area ) c.note( "hunt", `Quest ${step.area.quest}: hunting at its monsters` );
			if ( this.task ) this.task.plan = next;
			this.lastPlan = next;
			this.save();
			return next;
		} catch ( error ) {
			c.note( "task", `Quests: ${error instanceof Error ? error.message : String( error )}` );
			return plan;
		} finally {
			if ( task ) task.name = walking;
			this.questing = false;
		}
	}

	/*
	================
	questTick

	Between fights, at most every QUEST_CHECK_MS: the quests' plan
	(quest-duty.ts) - hand in, visit and take at the NPCs in one errand, or
	move the hunt to a running quest's monsters.
	================
	*/
	private questTick( h: HuntState, now: number ) {
		const cat = this.deps.quests;
		if ( !cat || this.questing || h.returnTo || this.held() || now < this.questCheckAt ) return;
		this.questCheckAt = now + QUEST_CHECK_MS;
		if ( !autoQuests( this.deps.store, this.deps.character ) ) return;
		this.questing = true;
		void this.questDuty.step( cat, h.plan.center, now ).then( step => {
			if ( !step || this.hunt !== h || this.task || this.held() ) return;
			const plan = questHunt( workingPlan( h ), step.area?.center, step.champion );
			if ( step.errand ) {
				this.runTask(
					"quests",
					// The next check counts from the errand's end: one begun two
					// seconds after the way back read another return scroll.
					() =>
						step.errand!( () => this.taskAborted ).finally( () => {
							this.questCheckAt = Date.now() + QUEST_CHECK_MS;
						} ),
					true,
					plan
				);
			} else if ( step.area ) {
				this.client.note( "hunt", `Quest ${step.area.quest}: moving the hunt to its monsters` );
				this.startHunt( plan );
			} else if ( plan.ranks.length !== h.plan.ranks.length ) {
				this.client.note( "hunt", "A quest asks for champions: fighting those met here" );
				this.startHunt( plan, false );
			}
		} ).catch( error => {
			this.client.note( "hunt", `Quests: ${error instanceof Error ? error.message : String( error )}` );
		} ).finally( () => {
			this.questing = false;
		} );
	}

	/*
	================
	bagTick

	A full bag between fights (BAG_TRIP_FREE): first the pet's load into
	the character's bag while it has room (handOver), then the town trip
	(bagTrip), or, with nothing to sell, a word once. True when the trip
	took the hunt over.
	================
	*/
	private bagTick( h: HuntState, now: number ): boolean {
		const c = this.client;
		if ( h.returnTo || this.handingOver || this.held() || now < this.bagCheckAt ) return false;
		this.bagCheckAt = now + BAG_CHECK_MS;
		const free = freeBagSlots( c );
		if ( free === undefined ) return false;
		const pets = ownPets( c ).filter( p => pickupOn( p.commandMode ) );
		const petFull = pets.length > 0 && pets.every( p => {
			const fill = petBagFill( p );
			return fill.size > 0 && fill.used >= fill.size;
		} );
		if ( petFull && free > BAG_TRIP_FREE ) {
			this.handOver( pets[0].gid );
			return false;
		}
		if ( free > BAG_TRIP_FREE || now < this.bagTripBlockedUntil ) return false;
		const full = `${free} free${petFull ? ", pet bag full" : ""}`;
		const build = savedBuild( this.deps.store, this.deps.character );
		const clear = junkNow( c, build, true ).length + storeNow( c, build ).length;
		if ( clear < BAG_TRIP_MIN_SALE ) {
			this.bagTripBlockedUntil = now + BAG_TRIP_RETRY_MS;
			c.note(
				"hunt",
				`Bag full (${full}) with nothing to sell or store: everything in it is in use; the hunt goes on, picking nothing up`
			);
			return false;
		}
		c.note( "task", `Bag full (${full}): going to town to sell and repair` );
		return this.runTask( "bag full: sell and repair", () => this.bagTrip( workingPlan( h ) ) );
	}

	/*
	================
	handOver

	The pick-up pet's bag is full while the character's has room: take up
	to PET_HANDOVER_MAX of its items into the bag, keeping BAG_TRIP_FREE
	free, so the pet picks on. Runs beside the hunt; one note.
	================
	*/
	private handOver( gid: number ) {
		const c = this.client;
		this.handingOver = true;
		void (async () => {
			let moved = 0;
			for ( let i = 0; i < PET_HANDOVER_MAX; i++ ) {
				const pet = ownPets( c ).find( p => p.gid === gid ), item = pet?.inventory?.[0];
				if ( !pet || !item || this.held() || !c.inWorld() || (freeBagSlots( c ) ?? 0) <= BAG_TRIP_FREE ) break;
				if ( await takeFromPet( c, pet, item ) === undefined ) break;
				moved++;
			}
			if ( moved ) c.note( "hunt", `The pet bag was full: took ${moved} items into the bag so the pet picks on` );
		})().catch( () => undefined ).finally( () => {
			this.handingOver = false;
		} );
	}

	/*
	================
	bagTrip

	The full bag's errand: at BAG_TRIP_SHOP (a return scroll first when
	far, goToNpc), sell what is not kept from the bag and the pet's
	(junkNow), repair, then the HP potions short of a hunt's worth
	(topUpStock) and the gear shops' upgrades (townOutfit). The walk back
	is runTask's. A bag still nearly full is said, and no trip follows for
	BAG_TRIP_RETRY_MS.
	================
	*/
	private async bagTrip( plan: HuntPlan ): Promise<string> {
		const c = this.client, build = savedBuild( this.deps.store, this.deps.character );
		const done: string[] = [];
		const why = ( error: unknown ) => error instanceof Error ? error.message : String( error );
		await goToNpc( c, this.deps.nav, { name: BAG_TRIP_SHOP }, TRIP_TIMEOUT_MS, () => this.taskAborted );
		await openShop( c );
		// Wear what is better first: the sale takes every other piece.
		for ( const note of await wearUpgrades( c, build, true, this.outfitFailed, () => this.taskAborted ) ) {
			done.push( note );
		}
		const sold = await sellJunk( c, build, true );
		done.push( sold.count ? `Sold ${sold.count} items for ${sold.gold} gold` : "Sold nothing" );
		try {
			const cost = await repairAll( c );
			done.push( cost ? `repaired for ${cost} gold` : "nothing to repair" );
		} catch ( error ) {
			done.push( `no repair (${why( error )})` );
		}
		closeNpc( c );
		if ( !this.taskAborted && storeNow( c, build ).length ) {
			try {
				await openStorage( c, this.deps.nav, () => this.taskAborted );
				const kept = await storeAway( c, build, () => this.taskAborted );
				done.push( `stored ${kept.count} items${kept.refused ? ` (then ${kept.refused})` : ""}` );
			} catch ( error ) {
				done.push( `nothing stored (${why( error )})` );
			}
			closeNpc( c );
		}
		const stock = this.taskAborted ? null : this.topUpStock();
		if ( stock ) {
			const gold = Number( c.gameplay?.progression?.gold ?? 0 );
			try {
				done.push(
					await restock(
						c,
						this.deps.nav,
						stock.npc,
						stock.item,
						stock.quantity,
						TRIP_TIMEOUT_MS,
						() => this.taskAborted,
						Math.floor( gold * SUPPLY_KEEP_GOLD )
					)
				);
			} catch ( error ) {
				done.push( `no potions bought (${why( error )})` );
			}
		}
		if ( !this.taskAborted ) done.push( ...await this.townOutfit( undefined ) );
		const free = freeBagSlots( c ) ?? 0;
		if ( free <= BAG_TRIP_FREE ) {
			this.bagTripBlockedUntil = Date.now() + BAG_TRIP_RETRY_MS;
			done.push(
				`The bag is still nearly full (${free} free): what is left is in use`
			);
		}
		done.push( `back to (${plan.center.x.toFixed( 0 )}, ${plan.center.y.toFixed( 0 )})` );
		return done.join( "; " );
	}

	/*
	================
	topUpStock

	The HP potions a full bag's trip buys: up to what a supply trip would
	(supplyTick's quantity), so another trip does not follow minutes later.
	Nothing with a mall potion bag, enough already, or a purse that buys
	none.
	================
	*/
	private topUpStock(): { npc: string; item: string; quantity: number; } | null {
		const c = this.client;
		if ( potionBagCount( c, "hp" ) > 0 ) return null;
		const own = this.rules.find( r => r.enabled !== false && r.do.action === "restock" )?.do;
		const stock = own?.action === "restock" ?
			{ npc: own.npc, item: own.item, quantity: own.quantity } :
			{ ...LEAVE_TOWN_DEFAULT };
		const want = Math.min(
			SUPPLY_TRIP_MAX,
			Math.max(
				stock.quantity,
				Math.ceil(
					this.burnPerMinute() * (SUPPLY_TRIP_MINUTES + SUPPLY_TRIP_ROUNDS * this.lastSupplyTripMs / 60000)
				)
			)
		);
		const left = potionCount( c, "hp" );
		if ( left >= want || this.restockAffordable( stock.item ) ) return null;
		return { ...stock, quantity: want - left };
	}

	/*
	================
	usableBuffs

	The plan's buffs at the levels learned, less those the worn gear cannot
	cast (gear.ts skillGearFits: a shield buff beside a bow). Read afresh
	each round, since the gear changes; each skipped buff is noted once per
	plan.
	================
	*/
	usableBuffs( plan: HuntPlan ): number[] {
		const g = this.client.gameplay, inventory = g?.inventory ?? [];
		const row = ( id: number ) => g?.skillCatalog?.find( s => s.id === id );
		const out: number[] = [];
		for ( const id of plan.buffs.map( b => this.currentSkill( b ) ) ) {
			if ( skillGearFits( row( id ), inventory ) ) {
				out.push( id );
				continue;
			}
			const key = `${plan.buffs.join( "," )}|${id}`;
			if ( this.gearSkipped.has( key ) ) continue;
			this.gearSkipped.add( key );
			this.client.note(
				"hunt",
				`Skipping ${
					nameForSkill( row( id )?.name ) || `skill ${id}`
				}: the worn gear cannot cast it (a shield buff needs a shield)`
			);
		}
		// The learned speed skill is kept up like a buff of the plan (owner,
		// 2026-11-27: the speed ran out and the character never cast it).
		const speed = this.speedSkill();
		if ( speed !== undefined && !out.includes( speed ) ) out.push( speed );
		return out;
	}

	/*
	================
	quickslotLayout

	What the AI's quickslots should hold for plan, each with its hotbar
	slot (F1 key 1 on) and a label for the note.
	================
	*/
	quickslotLayout( plan: HuntPlan ): { slot: number; kind: number; payload: number; label: string; }[] {
		const c = this.client, g = c.gameplay, inventory = g?.inventory ?? [];
		const wanted: { kind: number; payload: number; label: string; }[] = [];
		const add = ( kind: number, payload: number, label: string ) => {
			if ( !wanted.some( w => w.kind === kind && w.payload === payload ) ) {
				wanted.push( { kind, payload, label } );
			}
		};
		const row = ( id: number ) => g?.skillCatalog?.find( s => s.id === id );
		const skill = ( id: number ) => add( QUICKSLOT_SKILL, id, nameForSkill( row( id )?.name ) || `skill ${id}` );
		const item = ( slot: number | undefined ) => {
			const held = slot === undefined ? undefined : inventory.find( i => i.slot === slot );
			if ( held ) add( QUICKSLOT_ITEM, held.slot - BAG_FIRST_SLOT, nameForCodename( held.codename ) );
		};
		for ( const id of this.attackSkills( plan ) ) skill( id );
		const buffs = this.usableBuffs( plan );
		const imbue = ( id: number ) => IMBUE_SKILL.test( row( id )?.name ?? "" ) ? 0 : 1;
		for ( const id of [ ...buffs ].sort( ( a, b ) => imbue( a ) - imbue( b ) ) ) skill( id );
		item( potionSlot( c, "hp" ) );
		item( potionSlot( c, "mp" ) );
		const bag = ( pattern: RegExp ) =>
			inventory.find( i => i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && pattern.test( i.codename ?? "" ) )?.slot;
		// The mall's Instant Return first: the quickest.
		item( bag( /^ITEM_MALL_RETURN_SCROLL_HIGH_SPEED$/ ) ?? bag( RETURN_SCROLL_ITEM ) );
		item( bag( RESURRECTION_ITEM ) );
		return wanted.slice( 0, QUICKSLOT_PAGES * QUICKSLOT_KEYS ).map( ( w, i ) => ({
			...w,
			slot: Math.floor( i / QUICKSLOT_KEYS ) * QUICKSLOT_KEYS + (i % QUICKSLOT_KEYS) + 1
		}) );
	}

	/*
	================
	syncQuickslots

	Write the layout's slots that differ from the bar, clear the slots the
	AI wrote before and no longer needs, and note the layout when it
	changed. The player's own bindings elsewhere are never touched.
	================
	*/
	syncQuickslots( plan: HuntPlan, force = false ) {
		const c = this.client, now = Date.now();
		if ( !force && now - this.quickslotsAt < QUICKSLOT_CHECK_MS ) return;
		this.quickslotsAt = now;
		const layout = this.quickslotLayout( plan );
		const key = layout.map( w => `${w.slot}:${w.kind}:${w.payload}` ).join( ";" );
		if ( key === this.quickslotKey ) return;
		const bar = new Map( (c.gameplay?.quickSlots ?? []).map( q => [ q.slot, q ] ) );
		for ( const w of layout ) {
			const have = bar.get( w.slot );
			if ( !have || have.kind !== w.kind || have.payload !== w.payload ) {
				c.command( { kind: "quickslot-set", binding: { slot: w.slot, kind: w.kind, payload: w.payload } } );
			}
			this.quickslotsOwned.add( w.slot );
		}
		for ( const slot of [ ...this.quickslotsOwned ] ) {
			if ( layout.some( w => w.slot === slot ) ) continue;
			c.command( { kind: "quickslot-set", binding: { slot, kind: QUICKSLOT_EMPTY, payload: 0 } } );
			this.quickslotsOwned.delete( slot );
		}
		this.quickslotKey = key;
		if ( !layout.length ) return;
		const pages: string[] = [];
		for ( let page = 0; page < QUICKSLOT_PAGES; page++ ) {
			const keys = layout.filter( w => Math.floor( (w.slot - 1) / QUICKSLOT_KEYS ) === page ).map( w =>
				`${
					(w.slot - 1) % QUICKSLOT_KEYS === QUICKSLOT_KEYS - 1 ?
						0 :
						(w.slot - 1) % QUICKSLOT_KEYS + 1
				} ${w.label}`
			);
			if ( keys.length ) pages.push( `F${page + 1} ${keys.join( ", " )}` );
		}
		c.note( "hunt", `Quickslots: ${pages.join( "; " )}` );
	}

	/*
	================
	reloadTick

	A shooting weapon with nothing in its socket: load a stack from the
	bag, or, with none left, go and buy more (the hunt resumes after) or
	stop when the purse cannot pay. True while it holds the hunt.
	================
	*/
	private reloadTick( now: number ): boolean {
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
		if ( ready && !short ) return false;
		if ( g.inventoryPending ) return true;
		const stack = inventory.find( i =>
			i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && ammo.codename.test( i.codename ?? "" )
		);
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
		// In the field, a quiver from the mall: no walk back (owner).
		if ( !inTown( this.client ) && this.mallUsable() ) {
			return this.runTask(
				`out of ${ammo.item}s: a quiver from the Item Mall`,
				() => this.mallSupplies( [ ammo.mall ] )
			);
		}
		const refusal = this.restockAffordable( ammo.item );
		if ( refusal ) {
			this.stopHunt( `out of ${ammo.item}s: ${refusal}` );
			return true;
		}
		return this.runTask(
			`out of ${ammo.item}s: restock`,
			() => this.restockTrip( "Blacksmith", ammo.item, AMMO_BUY )
		);
	}

	// ============================================================================
	// death

	/*
	================
	deathReflex

	A death in the middle of a hunt. Unless the playbook revives on its
	own (a revive rule), the character revives in town and goes back; the
	second death in DEATH_WINDOW_MS revives it but stays in town and asks
	the model for a safer plan.
	================
	*/
	private deathReflex( plan: HuntPlan ) {
		const now = Date.now();
		this.deathTimes = [ ...this.deathTimes.filter( t => now - t < DEATH_WINDOW_MS ), now ];
		if ( this.rules.some( r => r.enabled !== false && r.do.action === "revive" ) ) return;
		const area = `(${plan.center.x.toFixed( 0 )}, ${plan.center.y.toFixed( 0 )})`;
		if ( this.deathTimes.length >= DEATHS_BEFORE_STOPPING ) {
			this.recovery = { plan: null, diedAt: now, askedAt: 0 };
			this.client.note(
				"hunt-stopped",
				`Died ${this.deathTimes.length} times in ${
					DEATH_WINDOW_MS / 60000
				} minutes hunting around ${area}: reviving in town and staying there. Choose a safer area or plan (sro_guide topic=hunt, sro_facts topic=exp).`
			);
			return;
		}
		this.recovery = { plan, diedAt: now, askedAt: 0 };
		this.client.note(
			"task",
			`Died hunting around ${area}: reviving in town, then stocking up and going back (sro_hunt_stop cancels)`
		);
	}

	/*
	================
	recoveryTick

	Dead: ask for the revival in town (again if the corpse was not yet
	settled). Alive again: once the travel to town has settled, go back to
	the interrupted hunt, if there is one.
	================
	*/
	private recoveryTick() {
		const r = this.recovery, c = this.client, now = Date.now();
		if ( !r ) return;
		if ( c.isDead() ) {
			if ( now - r.diedAt < DEATH_REVIVE_DELAY_MS ) return;
			// A death on the way back to a hunt revives where it fell when it
			// can (a scroll refunds EXP too); a second death goes to town.
			if ( r.scrollAt === undefined && r.plan ) {
				r.scrollAt = this.resurrectInPlace() ? now : 0;
				if ( r.scrollAt ) return;
			}
			if ( r.scrollAt && now - r.scrollAt < RESURRECT_WAIT_MS ) return;
			this.requestRevive( "town" );
			return;
		}
		if ( !c.travelState().settled || !c.localPosition() ) return;
		this.recovery = null;
		if ( r.plan && !this.task ) this.startHunt( r.plan );
	}

	/*
	================
	requestRevive

	The one way to ask for a revival, for the death reflex, a playbook
	rule and sro_revive alike: a second request sent while the first is
	being answered lands in the re-entry and the server closes the
	connection (playtest, 2026-11-27: the reflex and sro_revive both
	asked). Returns why nothing was sent, or null when it was.
	================
	*/
	requestRevive( where: "town" | "here" ): string | null {
		if ( !this.client.isDead() ) return "You are alive.";
		const now = Date.now();
		if ( now - this.lastReviveAt < DEATH_REVIVE_RETRY_MS ) return "A revival is already on its way.";
		this.client.command( { kind: "rebirth", choice: where === "here" ? REBIRTH_IN_PLACE : REBIRTH_IN_TOWN } );
		this.lastReviveAt = now;
		return null;
	}

	// ============================================================================
	// rules

	private ruleView( events: ReadonlySet<string> ): RuleView {
		const c = this.client, me = c.localVitals(), here = c.localPosition()?.point;
		const nearby = here ?
			c.tracked().map( e => ({ kind: e.kind, rank: e.rank, distance: distance( here, e.pos ) }) ).filter( e =>
				e.distance <= RULE_VIEW_RADIUS
			) :
			[];
		return {
			hpPct: me?.maxHp ? ((me.hp ?? me.maxHp) / me.maxHp) * 100 : 100,
			mpPct: me?.maxMp ? ((me.mp ?? me.maxMp) / me.maxMp) * 100 : 100,
			dead: c.isDead(),
			level: c.gameplay?.progression?.level ?? 0,
			gold: Number( c.gameplay?.progression?.gold ?? 0 ),
			hpPotions: potionCount( c, "hp" ),
			mpPotions: potionCount( c, "mp" ),
			freeSlots: freeBagSlots( c ),
			hunting: this.hunt !== null,
			nearby,
			events,
			itemCount: name => itemCount( c, name )
		};
	}

	private runRules( events: ReadonlySet<string> ) {
		if ( !this.rules.length ) return;
		const view = this.ruleView( events ), now = Date.now();
		for ( const rule of this.rules ) {
			if ( rule.enabled === false ) continue;
			// A dead character only revives, tells or leaves: a restock rule
			// fired on a corpse walked nowhere (playtest, 2026-11-27).
			if ( view.dead && !DEAD_RULE_ACTIONS.has( rule.do.action ) ) continue;
			const last = this.ruleFiredAt.get( rule.name ) ?? -Infinity;
			if ( now - last < (rule.cooldown_s ?? RULE_COOLDOWN_S) * 1000 ) continue;
			if ( !ruleMatches( rule.when, view ) ) continue;
			this.ruleFiredAt.set( rule.name, now );
			this.client.note( "rule", `Rule "${rule.name}" fired: ${rule.do.action}` );
			this.fire( rule );
			// One rule per tick: the next sees the world after this one acted.
			return;
		}
	}

	/*
	================
	fire
	================
	*/
	private fire( rule: Rule ) {
		const c = this.client, act = rule.do;
		switch ( act.action ) {
			case "stop_hunt":
				this.stopHunt( `rule ${rule.name}` );
				return;
			case "resume_hunt":
				if ( !this.hunt && this.lastPlan ) this.startHunt( this.lastPlan );
				return;
			case "restock": {
				const refusal = this.restockAffordable( act.item );
				if ( refusal ) {
					c.note( "rule", `Rule "${rule.name}" skipped: ${refusal}` );
					return;
				}
				this.runTask( `restock ${act.item}`, () => this.restockTrip( act.npc, act.item, act.quantity ) );
				return;
			}
			case "repair":
				this.runTask( "repair", () => this.repairErrand( act.npc ?? "Blacksmith" ) );
				return;
			case "use_item": {
				const wanted = act.name.toLowerCase();
				const item = (c.gameplay?.inventory ?? []).find( i =>
					i.slot >= BAG_FIRST_SLOT &&
					itemSearch( i.codename ).includes( wanted )
				);
				if ( item ) this.useItem( item.slot );
				else c.note( "rule", `Rule "${rule.name}": no ${act.name} in the bag` );
				return;
			}
			case "cast": {
				const id = this.resolveSkill( act.skill );
				if ( id !== undefined ) c.command( { kind: "skill", skillId: id } );
				return;
			}
			case "move":
				this.runTask( `walk to (${act.x}, ${act.y})`, async () => {
					const r = await walkTo( c, this.deps.nav, { x: act.x, y: act.y }, TRIP_TIMEOUT_MS );
					return r.arrived ? "arrived" : "stopped short";
				}, false );
				return;
			case "revive":
				this.requestRevive( act.where ?? "town" );
				return;
			case "chat": {
				const refusal = this.deps.chat.check( act.text, Date.now() );
				if ( refusal ) return;
				c.command( { kind: "chat", channel: 1, text: act.text } );
				this.deps.chat.record( act.text, Date.now() );
				return;
			}
			case "notify":
				c.note( "alert", act.text );
				return;
			case "berserk":
				if ( !this.fireBerserk( `rule ${rule.name}` ) ) {
					c.note( "rule", `Rule "${rule.name}": the Berserk gauge is ${c.berserkGauge()}/${BERSERK_FULL}` );
				}
				return;
			case "logout":
				this.stopHunt( `rule ${rule.name}` );
				this.runTask( "logout", async () => {
					await c.leaveWorld();
					return "logged out";
				}, false );
				return;
		}
	}

	resolveSkill( skill: number | string ): number | undefined {
		const g = this.client.gameplay;
		const learned = g?.skills ?? [];
		if ( typeof skill === "number" || /^\d+$/.test( skill ) ) {
			const id = Number( skill );
			return learned.includes( id ) ? id : undefined;
		}
		const wanted = skill.toLowerCase();
		const catalog = new Map( (g?.skillCatalog ?? []).map( s => [ s.id, s ] ) );
		return learned.find( id => skillSearch( catalog.get( id )?.name ).includes( wanted ) );
	}

	// ============================================================================
	// goals

	addGoal( kind: Goal["kind"], target: number ): Goal {
		const p = this.client.gameplay?.progression;
		const start = kind === "level" ? 0 : kind === "kills" ? this.client.kills : Number( p?.gold ?? 0 );
		const goal: Goal = { kind, target, start, startedAt: Date.now() };
		this.goals = [ ...this.goals.filter( g => g.kind !== kind ), goal ];
		return goal;
	}

	goalProgress( goal: Goal ): number {
		const p = this.client.gameplay?.progression;
		if ( goal.kind === "level" ) return p?.level ?? 0;
		if ( goal.kind === "kills" ) return this.client.kills - goal.start;
		return Number( p?.gold ?? 0 ) - goal.start;
	}

	private checkGoals() {
		for ( const goal of this.goals ) {
			if ( this.goalProgress( goal ) < goal.target ) continue;
			const seconds = Math.round( (Date.now() - goal.startedAt) / 1000 );
			const label = describeGoal( goal );
			this.client.note( "goal", `Goal reached: ${label} in ${formatDuration( seconds )}` );
			this.deps.store?.addScore( {
				character: this.deps.character,
				goal: label,
				seconds,
				finishedAt: new Date().toISOString()
			} );
			this.goals = this.goals.filter( g => g !== goal );
		}
	}

	// ============================================================================
	// potions

	/*
	================
	drinkPotions

	A potion whose item cooldown is still running is not pressed: the
	client would refuse it and the press would only cost a tick.
	================
	*/
	private drinkPotions() {
		const rule = this.potion, me = this.client.localVitals();
		if ( !rule.enabled || !me?.maxHp ) return;
		const now = Date.now();
		const hpPct = ((me.hp ?? me.maxHp) / me.maxHp) * 100;
		if ( hpPct < rule.hpBelow && now - this.lastHpPotionAt > POTION_GAP_MS ) {
			const slot = potionSlot( this.client, "hp" );
			if ( slot !== undefined ) {
				if ( !this.coolingItem( slot ) ) {
					this.useItem( slot, false );
					this.lastHpPotionAt = now;
					this.hpDrinks = [ ...this.hpDrinks.filter( t => now - t < BURN_WINDOW_MS ), now ];
					// One line a potion: five vanished in three fights with no
					// trace of where they went (playtest, 2026-11-27).
					const item = this.client.gameplay?.inventory?.find( i => i.slot === slot );
					this.client.note(
						"potion",
						`Drank ${nameForCodename( item?.codename )} at ${Math.round( hpPct )}% HP (${
							Math.max( 0, potionCount( this.client, "hp" ) - 1 )
						} HP potions left)`
					);
				}
				this.warnedNoHpPotion = false;
			} else if ( !this.warnedNoHpPotion ) {
				this.client.note( "no-potion", "HP is low and there are no HP potions in the bag" );
				this.warnedNoHpPotion = true;
			}
		}
		if ( me.maxMp ) {
			const mpPct = ((me.mp ?? me.maxMp) / me.maxMp) * 100;
			if ( mpPct < rule.mpBelow && now - this.lastMpPotionAt > POTION_GAP_MS ) {
				const slot = potionSlot( this.client, "mp" );
				if ( slot !== undefined && !this.coolingItem( slot ) ) {
					this.useItem( slot, false );
					this.lastMpPotionAt = now;
				}
			}
		}
	}

	private coolingItem( slot: number ): boolean {
		const g = this.client.gameplay, item = g?.inventory?.find( i => i.slot === slot );
		if ( !item ) return false;
		const now = this.client.simTimeMs;
		return (g?.itemCooldowns ?? []).some( cd =>
			cd.refObjId === item.refObjId && cd.startedAtMs + cd.durationMs > now
		);
	}

	// ============================================================================
	// following

	setFollow( name: string, gap: number ) {
		this.follow = { name, distance: gap };
		this.followLost = false;
		this.hunt = null;
	}

	private followTick( f: { name: string; distance: number; } ) {
		const c = this.client, now = Date.now();
		if ( now - this.lastFollowAt < FOLLOW_GAP_MS ) return;
		const here = c.localPosition();
		const leader = c.tracked().find( e => e.kind === "player" && e.name.toLowerCase() === f.name.toLowerCase() );
		if ( !here || !leader ) {
			// Out of sight but in the party: the party roster still says
			// where the leader is, so walk there along a route (playtest,
			// 2026-11-27: a support could not find its leader at all).
			const far = this.partyMemberAt( f.name );
			if ( here && far && distance( here.point, far ) > f.distance + FOLLOW_SLACK ) {
				const goal = far;
				const started = this.runTask(
					`walk toward ${f.name}`,
					async () => {
						const r = await walkTo( c, this.deps.nav, goal, TRIP_TIMEOUT_MS, () => this.taskAborted );
						return r.arrived ? "arrived" : `stopped at (${r.at.x.toFixed( 0 )}, ${r.at.y.toFixed( 0 )})`;
					},
					false
				);
				if ( started ) {
					c.note(
						"follow",
						`${f.name} is out of sight: walking toward them at (${far.x.toFixed( 0 )}, ${
							far.y.toFixed( 0 )
						})`
					);
				}
				this.lastFollowAt = now;
				return;
			}
			if ( !this.followLost ) c.note( "follow", `${f.name} is out of sight` );
			this.followLost = true;
			return;
		}
		this.followLost = false;
		const away = distance( here.point, leader.pos );
		if ( away <= f.distance + FOLLOW_SLACK ) return;
		const k = (away - f.distance) / away;
		const x = here.point.x + (leader.pos.x - here.point.x) * k,
			y = here.point.y + (leader.pos.y - here.point.y) * k;
		c.command( { kind: "move", destination: fromWorld( x, y, here.height ) } );
		this.lastFollowAt = now;
	}

	/*
	================
	partyMemberAt

	Where a party member is by the party roster, which the server keeps
	updating while the member is out of sight. Undefined when the name is
	not in the party or its position is not known.
	================
	*/
	partyMemberAt( name: string ): WorldPoint | undefined {
		const member = (this.client.gameplay?.social?.members ?? []).find( m =>
			m.name.toLowerCase() === name.toLowerCase()
		);
		if ( !member || !member.region || !Number.isFinite( member.x ) || !Number.isFinite( member.z ) ) {
			return undefined;
		}
		return toWorld( member.region, member.x, member.z );
	}

	// ============================================================================
	// hunt tick

	/*
	================
	huntTick

	Pick, buff, fight, loot, stay on the leash. One decision per tick.
	================
	*/
	private huntTick( h: HuntState ) {
		const c = this.client, now = Date.now();
		const here = c.localPosition();
		if ( !here ) return;
		if ( this.supplyTick( h, now ) || this.reloadTick( now ) ) return;
		this.syncQuickslots( h.plan );
		if ( !h.target ) this.petTick();
		const level = c.gameplay?.progression?.level;
		if ( h.plan.stopAtLevel && level && level >= h.plan.stopAtLevel ) {
			return this.stopHunt( `reached level ${level}` );
		}
		if ( h.plan.maxMinutes && now - h.startedAt > h.plan.maxMinutes * 60000 ) return this.stopHunt( "time limit" );

		const all = c.tracked();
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
			if ( this.escapeFrom( attacker, level ?? 1 ) ) return;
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
			this.speedTick( now );
			if ( this.wearTick( now ) ) return;
			if ( this.bagTick( h, now ) ) return;
			this.questTick( h, now );
			this.areaTick( h, now, level ?? 1 );
		}
		if ( !target && h.plan.loot && this.lootTick( h, all, here.point, now ) ) return;

		if ( !target ) {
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

		this.berserkTick( target, all );
		if ( now - h.lastCastAt > CAST_GAP_MS ) {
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
	reachFor

	The search radius a hunt starts with: the plan's, or what a thin area
	widened it to before at the same centre (a supply trip, a hold).
	================
	*/
	private reachFor( plan: HuntPlan, returnTo: HuntPlan | null ): number {
		const w = this.wide;
		if ( returnTo || !w || Math.hypot( w.x - plan.center.x, w.y - plan.center.y ) > 1 ) return plan.radius;
		return Math.max( plan.radius, w.reach );
	}

	/*
	================
	widenTick

	A thin area searches wider (owner, 2026-11-27: "mở rộng phạm vi quét
	khi xung quanh không có hoặc tần suất quái rất ít"). WIDEN_IDLE_MS with
	nothing to fight, or a WIDEN_WINDOW_MS window spent more than
	WIDEN_IDLE_SHARE without a target, grows the search radius by
	WIDEN_STEP up to WIDEN_MAX_RADIUS; a window under SHRINK_IDLE_SHARE
	steps it back towards the plan's. At the widest and still thin:
	thinArea. True when the hunt moved elsewhere.
	================
	*/
	private widenTick( h: HuntState, now: number, level: number ): boolean {
		const dt = Math.min( now - h.lastTickAt, 2 * TICK_MS );
		h.lastTickAt = now;
		if ( h.returnTo ) return false;
		if ( !h.target ) h.windowIdleMs += dt;
		const max = Math.max( h.plan.radius, WIDEN_MAX_RADIUS );
		if (
			h.idleSince && now - h.idleSince >= WIDEN_IDLE_MS && now - h.reachAt >= WIDEN_IDLE_MS && h.reach < max
		) {
			this.setReach( h, Math.min( max, h.reach * WIDEN_STEP ), now, "few monsters here" );
			return false;
		}
		if ( now - h.windowAt < WIDEN_WINDOW_MS ) return false;
		const share = h.windowIdleMs / (now - h.windowAt);
		h.windowAt = now;
		h.windowIdleMs = 0;
		if ( share > WIDEN_IDLE_SHARE ) {
			if ( h.reach < max ) {
				this.setReach(
					h,
					Math.min( max, h.reach * WIDEN_STEP ),
					now,
					`few monsters here (no target ${Math.round( share * 100 )}% of the last ${
						WIDEN_WINDOW_MS / 60000
					} min)`
				);
				return false;
			}
			return this.thinArea( h, level );
		}
		if ( share < SHRINK_IDLE_SHARE && h.reach > h.plan.radius ) {
			this.setReach( h, Math.max( h.plan.radius, h.reach / WIDEN_STEP ), now, "monsters are plentiful again" );
		}
		return false;
	}

	/*
	================
	setReach
	================
	*/
	private setReach( h: HuntState, reach: number, now: number, why: string ) {
		const wider = reach > h.reach;
		h.reach = reach;
		h.reachAt = now;
		h.patrolBest = Infinity;
		h.patrolBestAt = now;
		this.wide = reach > h.plan.radius ? { x: h.plan.center.x, y: h.plan.center.y, reach } : null;
		this.client.note(
			"hunt",
			wider ?
				`${why[0].toUpperCase()}${why.slice( 1 )}: widening the search to radius ${Math.round( reach )}` :
				`${why[0].toUpperCase()}${why.slice( 1 )}: search radius back to ${Math.round( reach )}`
		);
	}

	/*
	================
	thinArea

	Even the widest search finds too little. Move to the best farm spot
	remembered for this level (spots.ts) when it gave at least
	SPOT_BETTER times this hunt's EXP a minute and lies within SPOT_MOVE_MAX;
	else tell the model once to choose another area. True when the hunt
	moved.
	================
	*/
	private thinArea( h: HuntState, level: number ): boolean {
		if ( h.thinTold ) return false;
		const auto = !h.plan.stay && !h.plan.targets.length;
		h.thinTold = true;
		const minutes = Math.max( (Date.now() - h.startedAt) / 60000, 1 );
		const rate = (this.client.expGained - h.expAtStart) / minutes;
		const kills = (this.client.kills - h.killsAtStart) / minutes;
		const here = h.plan.center;
		const spot = h.plan.stay ?
			undefined :
			spotsFor( this.spots, level ).find( p =>
				Math.hypot( p.x - here.x, p.y - here.y ) > SPOT_FAR_ENOUGH &&
				Math.hypot( p.x - here.x, p.y - here.y ) <= SPOT_MOVE_MAX && spotRate( p ) > 0 &&
				spotRate( p ) >= SPOT_BETTER * rate
			);
		const thin = `This area stays thin even at radius ${Math.round( h.reach )} (${Math.round( rate )} EXP/min, ${
			kills.toFixed( 1 )
		} kills/min)`;
		if ( !spot ) {
			this.client.note(
				"hunt",
				auto ?
					`${thin}: looking for another area a walk reaches; the hunt goes on here meanwhile` :
					`${thin}: choose another area for level ${level} (sro_guide topic=hunt); the hunt goes on here meanwhile`
			);
			if ( auto ) void this.leaveArea( h, level, thin );
			return false;
		}
		this.client.note( "hunt", `${thin}: moving to the remembered farm spot ${spotText( spot )}` );
		this.startHunt( { ...h.plan, center: { x: spot.x, y: spot.y, dungeon: false }, radius: spot.radius } );
		return true;
	}

	/*
	================
	areaTick

	Between fights, every AREA_CHECK_MS: leave an outgrown area (leaveArea).
	================
	*/
	private areaTick( h: HuntState, now: number, level: number ) {
		if ( h.returnTo || this.task || this.questing || this.held() || now < this.areaCheckAt ) return;
		this.areaCheckAt = now + AREA_CHECK_MS;
		void this.leaveArea( h, level, this.fadedArea( h.plan.center ) );
	}

	/*
	================
	noteAreaRate / fadedArea

	The EXP a minute of the last RATE_SAMPLES farm-spot samples at one
	centre, against the best it gave since the hunt came there. Fallen under
	FADED_SHARE of that best, the area is thinning even while there is
	always some target: 1171 EXP a minute fell to 368 with no move
	(playtest, 2026-11-28).
	================
	*/
	private noteAreaRate( center: WorldPoint, minutes: number, exp: number ) {
		const r = this.areaRate;
		if ( !r || Math.hypot( r.x - center.x, r.y - center.y ) > SAME_AREA ) {
			this.areaRate = { x: center.x, y: center.y, samples: [ { minutes, exp } ], best: 0 };
			return;
		}
		r.samples = [ ...r.samples, { minutes, exp } ].slice( -RATE_SAMPLES );
		if ( r.samples.length === RATE_SAMPLES ) r.best = Math.max( r.best, sampleRate( r.samples ) );
	}

	private fadedArea( center: WorldPoint ): string | undefined {
		const r = this.areaRate;
		if ( !r || r.samples.length < RATE_SAMPLES || Math.hypot( r.x - center.x, r.y - center.y ) > SAME_AREA ) {
			return undefined;
		}
		const rate = sampleRate( r.samples );
		return rate < r.best * FADED_SHARE ?
			`EXP here fell to ${Math.round( rate )} a minute from ${Math.round( r.best )}` :
			undefined;
	}

	/*
	================
	leaveArea

	Move the hunt to a better area a walk reaches (areas.ts betterArea) when
	its monsters average SPOT_MONSTERS_BELOW or more levels under the
	character, or, with thin, because it gives too little. It stays when the
	plan says stay or names its targets, when a running quest's monsters
	keep it there, and for AREA_MOVE_GAP_MS after a move. A level-21 archer
	kept hunting level-18 monsters at a quarter of the EXP (playtest,
	2026-11-28).
	================
	*/
	private async leaveArea( h: HuntState, level: number, thin?: string ) {
		const started = Date.now();
		if (
			this.areaSearching || h.plan.stay || h.plan.targets.length ||
			started - this.areaMovedAt < AREA_MOVE_GAP_MS
		) return;
		this.areaSearching = true;
		try {
			const atlas = await loadAtlas( this.client );
			const mean = areaLevel( atlas, h.plan.center, h.reach );
			if ( !thin && (mean === undefined || level - mean < SPOT_MONSTERS_BELOW) ) return;
			if ( this.deps.quests && await this.questDuty.holds( this.deps.quests, h.plan.center ) ) return;
			const origin = walkOrigin( this.client, this.home );
			if ( !origin ) return;
			const walks = this.journeys.lengthFor( () => traveller( this.client ) );
			const found = await betterArea( atlas, {
				level,
				origin,
				current: h.plan.center,
				supply: placePoints( "Herbalist" )
			}, walks );
			// The search takes a while: the hunt it was for may be gone.
			if ( this.hunt !== h || this.task || this.held() ) return;
			const why = thin ?? `Monsters here average level ${Math.round( mean! )}, you are level ${level}`;
			this.areaMovedAt = Date.now();
			if ( !found ) {
				this.client.note(
					"hunt",
					`${why}: no better area within reach (ferries and gates included), so the hunt stays here`
				);
				return;
			}
			const { area, walk } = found;
			// From the field the way there may only lead through town.
			const here = this.client.localPosition()?.point;
			const direct = here && !inTown( this.client ) ? await walks.length( here, area.center ) : undefined;
			const way = await this.journeys.plan( origin, area.center, traveller( this.client ) );
			if ( this.hunt !== h || this.task || this.held() ) return;
			this.client.note(
				"hunt",
				`${why}: moving the hunt to ${
					fmtPoint( area.center )
				}, monsters Lv ${area.minLevel}-${area.maxLevel}, a walk of ${Math.round( walk )} units${
					way?.via ? ` by ${viaText( way.via )}` : ""
				}`
			);
			const plan = { ...workingPlan( h ), center: area.center, radius: area.radius };
			if ( direct === null || (direct !== undefined && direct > walk * DETOUR_WORTH_RECALL) ) {
				this.runTask(
					"back through town to the new hunting area",
					async () => await recallToTown( this.client ) ? "in town" : "no return scroll: walking from here",
					false,
					plan
				);
				return;
			}
			this.startHunt( plan );
		} catch ( error ) {
			this.client.note( "hunt", `Area check: ${error instanceof Error ? error.message : String( error )}` );
		} finally {
			this.areaSearching = false;
		}
	}

	/*
	================
	spotTick

	Every SPOT_SAMPLE_MS of a hunt (and at a death, deaths 1), add the
	minutes, kills, EXP and killed monsters' levels since the last sample
	to the farm spot of the plan's centre (spots.ts). A fight on the way is
	no spot.
	================
	*/
	private spotTick( h: HuntState, now: number, deaths = 0 ) {
		if ( h.returnTo || (!deaths && now - h.spotFrom.at < SPOT_SAMPLE_MS) ) return;
		const level = this.client.gameplay?.progression?.level;
		const from = h.spotFrom, to = this.farmCounters( now );
		h.spotFrom = to;
		if ( !level ) return;
		this.noteAreaRate( h.plan.center, (to.at - from.at) / 60000, to.exp - from.exp );
		this.spots = recordSpot( this.spots, {
			x: h.plan.center.x,
			y: h.plan.center.y,
			radius: h.reach,
			level,
			minutes: (to.at - from.at) / 60000,
			kills: to.kills - from.kills,
			deaths,
			exp: to.exp - from.exp,
			levelSum: to.levelSum - from.levelSum,
			levelKills: to.levelKills - from.levelKills
		}, new Date( now ).toISOString() );
		this.save();
	}

	/*
	================
	farmCounters
	================
	*/
	private farmCounters( now: number ): FarmCounters {
		const c = this.client;
		return { at: now, kills: c.kills, exp: c.expGained, levelSum: c.killLevelSum, levelKills: c.killsLevelled };
	}

	/*
	================
	patrolTick

	Nothing to fight in sight: after a short wait, walk a ring of points
	inside the search radius (widenTick), one short click at a time, so new
	monsters come into view. The ring also keeps the hunter on its leash.
	A fight on the way never patrols: it walks on to its plan.
	================
	*/
	private patrolTick( h: HuntState, here: WorldPoint, height: number, now: number ) {
		if ( !h.idleSince ) {
			h.idleSince = now;
			h.patrolAt = null;
		}
		if ( now - h.idleSince < PATROL_IDLE_MS ) return;
		// Before the moving check: a mover that never arrives is frozen too.
		if ( !h.returnTo && this.patrolFrozen( h, here, now ) ) return;
		if ( this.client.gameplay?.moving ) return;
		// Nothing left around after a fight on the way: walk on to the hunt.
		if ( h.returnTo ) {
			this.startHunt( h.returnTo );
			return;
		}
		if ( !h.patrolling ) {
			h.patrolling = true;
			this.client.note( "hunt", "No monster in sight: patrolling the hunting area" );
		}
		const angle = (h.patrolIndex / PATROL_POINTS) * Math.PI * 2;
		const ring = h.reach * PATROL_RING;
		const wp = { x: h.plan.center.x + Math.cos( angle ) * ring, y: h.plan.center.y + Math.sin( angle ) * ring };
		const left = Math.hypot( wp.x - here.x, wp.y - here.y );
		if ( left < h.patrolBest - 1 ) {
			h.patrolBest = left;
			h.patrolBestAt = now;
		}
		if ( left <= PATROL_REACHED || now - h.patrolBestAt > PATROL_STUCK_MS ) {
			h.patrolIndex = (h.patrolIndex + 1) % PATROL_POINTS;
			h.patrolBest = Infinity;
			h.patrolBestAt = now;
			return;
		}
		const k = Math.min( 1, PATROL_STEP / left );
		this.client.command( {
			kind: "move",
			destination: fromWorld( here.x + (wp.x - here.x) * k, here.y + (wp.y - here.y) * k, height )
		} );
	}

	/*
	================
	patrolFrozen

	The patrol has not moved PATROL_MOVED for PATROL_FROZEN_MS: every ring
	point is out of reach from here (a pocket the clicks cannot leave, a
	mover that never arrives). Say so as a stuck event and walk the route
	service's way back to the area's centre, where the hunt starts again;
	frozen again there soon after, the hunt stops for the model to choose
	another centre. True when it took over.
	================
	*/
	private patrolFrozen( h: HuntState, here: WorldPoint, now: number ): boolean {
		const gap = now - h.patrolSeenAt > PATROL_GAP_MS;
		h.patrolSeenAt = now;
		if ( gap || !h.patrolAt || distance( here, h.patrolAt ) > PATROL_MOVED ) {
			h.patrolAt = here;
			h.patrolStillSince = now;
			return false;
		}
		if ( now - h.patrolStillSince < PATROL_FROZEN_MS ) return false;
		const plan = h.plan, c = this.client, centre = plan.center;
		const where = `(${here.x.toFixed( 0 )}, ${here.y.toFixed( 0 )})`;
		const seconds = Math.round( (now - h.patrolStillSince) / 1000 );
		const again = this.frozenAt && distance( this.frozenAt.centre, centre ) < 1 &&
			now - this.frozenAt.at < PATROL_REFREEZE_MS;
		this.frozenAt = { centre, at: now };
		if ( again ) {
			c.note( "stuck", `Patrol stuck again at ${where} for ${seconds} s` );
			this.stopHunt(
				`the patrol around (${centre.x.toFixed( 0 )}, ${
					centre.y.toFixed( 0 )
				}) keeps getting stuck: choose another centre on open ground (sro_guide topic=hunt), then sro_hunt_start`
			);
			return true;
		}
		c.note( "stuck", `Patrol stuck at ${where} for ${seconds} s: walking back to the hunting area's centre` );
		this.runTask(
			"walk back to the hunting area's centre",
			async () => {
				const r = await walkTo(
					c,
					this.deps.nav,
					centre,
					TRIP_TIMEOUT_MS,
					() =>
						this.taskAborted || this.underAttack() ||
						distance( c.localPosition()?.point ?? here, centre ) <=
							PATROL_STEP
				);
				if ( this.taskAborted ) return "cancelled";
				if ( this.underAttack() ) {
					this.defendPending = true;
					return "attacked on the way: fighting back first";
				}
				if ( distance( r.at, centre ) > PATROL_STEP ) {
					throw new Error(
						`stopped at (${r.at.x.toFixed( 0 )}, ${r.at.y.toFixed( 0 )})${r.note ? `: ${r.note}` : ""}`
					);
				}
				return "back at the centre";
			},
			false,
			plan
		);
		return true;
	}

	/*
	================
	buffTick

	Keep the plan's buffs up between fights: a buff skill not among the
	active buff slots is cast on the character.
	================
	*/
	private buffTick( h: HuntState, now: number ): boolean {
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
	lootTick

	True while looting holds the character: a pickup on its way, or drops
	still settling after a kill. A pickup is done when the item is gone;
	one that does not finish in PICKUP_WAIT_MS is retried, then skipped.
	================
	*/
	private lootTick( h: HuntState, all: TrackedEntity[], here: WorldPoint, now: number ): boolean {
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
	private pickTarget(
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
		for ( const e of all ) {
			if ( e.kind !== "monster" || e.hp === 0 || h.skipped.has( e.gid ) ) continue;
			if ( distance( e.pos, h.plan.center ) > h.reach ) continue;
			if ( e.level !== undefined && e.level > level + h.plan.maxLevelAbove ) continue;
			if ( e.rank && !h.plan.ranks.includes( e.rank ) ) continue;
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
	private nearestLoot( all: TrackedEntity[], here: WorldPoint, h: HuntState ): TrackedEntity | undefined {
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
	private leftForPet( all: TrackedEntity[], here: WorldPoint, h: HuntState ) {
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
	private skillRefused( now: number, code: number ) {
		const id = this.lastCastSkill;
		if ( !id ) return;
		if ( code === COOLDOWN_REFUSAL ) {
			this.pressHeldUntil.set(
				id,
				Math.max( this.pressHeldUntil.get( id ) ?? 0, now + COOLDOWN_REFUSAL_HOLD_MS )
			);
			return;
		}
		// Refused for another reason: the press started no cooldown.
		this.pressHeldUntil.delete( id );
		const row = this.client.gameplay?.skillCatalog?.find( s => s.id === id );
		const key = `skill:${id}`, name = `skill ${nameForSkill( row?.name ) || id}`;
		const meaning = code >= 0 ? refusalMeaning( { family: "cast", code } ) : "";
		// Refusals that say what must change first: the skill waits for it.
		switch ( code ) {
			case NOT_LEARNED_REFUSAL:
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
	private answerRefusal( r: Refusal, now: number ): boolean {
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
	waits until the effects change; anything else refused again and again
	is benched (genericBench). Items are asked through useItem, which
	reads the bench.
	================
	*/
	private itemRefused( codename: string, r: Refusal, now: number ) {
		const key = `item:${codename}`, name = nameForCodename( codename ) ?? codename;
		if (
			(r.family === "cast" && r.code === OVERLAP_REFUSAL) ||
			(r.family === "inventory" && r.code === ITEM_EFFECT_ON_REFUSAL)
		) {
			const meaning = refusalMeaning( { family: "cast", code: OVERLAP_REFUSAL } );
			return this.benchAction( key, name, meaning, now + OVERLAP_BENCH_MS, "buffs", "the effects on change" );
		}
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
	private benchAction(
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
	private genericBench( key: string, name: string, meaning: string, streak: number, now: number ) {
		this.bench.put( key, now + GENERIC_BENCH_MS );
		this.ledger.clear( key );
		this.client.note(
			"alert",
			`Refused ${streak}× (${meaning}): stopped ${name} for ${GENERIC_BENCH_MS / 60000} min`
		);
	}

	/*
	================
	fingerprint

	What a benched action waits on, as a string that changes when it
	does: the weapon and shield worn, the effects on, the learned skills.
	================
	*/
	private readonly fingerprint = ( condition: string ): string => {
		const g = this.client.gameplay;
		switch ( condition ) {
			case "gear":
				return (g?.inventory ?? []).filter( i => i.slot === WEAPON_SLOT || i.slot === AMMO_SLOT ).map( i =>
					`${i.slot}:${i.refObjId}`
				).sort().join( "," );
			case "buffs":
				return (g?.buffSlots ?? []).filter( s => s.state === "active" ).map( s => s.effect.skill ).sort().join(
					","
				);
			case "skills":
				return [ ...(g?.skills ?? []) ].sort().join( "," );
		}
		return "";
	};

	/*
	================
	useItem

	Use a bag item for the runtime, unless a refusal benched it
	(itemRefused). Potions pass benchable false: the bench never keeps
	one from a character in danger. True when the use was sent.
	================
	*/
	private useItem( slot: number, benchable = true ): boolean {
		const item = (this.client.gameplay?.inventory ?? []).find( i => i.slot === slot );
		const codename = item?.codename ?? "";
		if ( benchable && codename && this.bench.benched( `item:${codename}`, Date.now(), this.fingerprint ) ) {
			return false;
		}
		this.client.command( { kind: "item-use", slot } );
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
	private targetLost() {
		const h = this.hunt;
		if ( !h?.target ) return;
		h.skipped.add( h.target );
		h.target = 0;
	}

	/*
	================
	repairBeforeLeaving / wearTick

	Gear worn to TOWN_REPAIR_SHARE is repaired while the hunt is still in
	town; worn to FIELD_REPAIR_SHARE out hunting, a repair trip goes before
	it breaks. A weapon broke five minutes into a hunt that left town
	without a look at it (playtest, 2026-11-28).
	================
	*/
	private async repairBeforeLeaving() {
		const c = this.client;
		if ( !inTown( c ) || !wornLow( c, TOWN_REPAIR_SHARE ) ) return;
		try {
			c.note( "task", await this.repairErrand( "Blacksmith" ) );
		} catch ( error ) {
			c.note( "task", `Leaving without repairs: ${error instanceof Error ? error.message : String( error )}` );
		}
	}

	private wearTick( now: number ): boolean {
		if ( now - this.repairAskedAt < REPAIR_GAP_MS || !wornLow( this.client, FIELD_REPAIR_SHARE ) ) return false;
		this.repairAskedAt = now;
		this.client.note( "hunt", "Gear is nearly broken: going to the Blacksmith before it breaks" );
		return this.runTask( "repair worn gear", () => this.repairErrand( "Blacksmith" ) );
	}

	/*
	================
	weaponBroken

	A cast refused for a broken weapon: a repair errand at the Blacksmith,
	at most once per REPAIR_GAP_MS; the hunt resumes after it.
	================
	*/
	private weaponBroken( now: number ) {
		if ( this.task || now - this.repairAskedAt < REPAIR_GAP_MS ) return;
		this.repairAskedAt = now;
		this.client.note( "hunt", "The weapon is broken: going to the Blacksmith for a repair" );
		this.runTask( "repair the broken weapon", () => this.repairErrand( "Blacksmith" ) );
	}

	/*
	================
	repairErrand

	Walk to npc, repair everything worn, then the gear errand there
	(townOutfit). The repair rule and a broken weapon both send it.
	================
	*/
	private async repairErrand( npcName: string ): Promise<string> {
		const c = this.client;
		const { npc } = await goToNpc( c, this.deps.nav, { name: npcName }, TRIP_TIMEOUT_MS );
		const cost = await repairAll( c );
		closeNpc( c );
		const outfit = await this.townOutfit( npcName );
		return [
			cost ?
				`${npc.name} repaired everything for ${cost} gold.` :
				`Nothing was worn down, so ${npc.name} had nothing to repair.`,
			...outfit
		].join( " " );
	}

	/*
	================
	lineBlocked

	The server refused an attack on the hunt's target because something
	stands in the line: step up to the target, then give it up for
	another.
	================
	*/
	private lineBlocked() {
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
	private async stepAround( h: HuntState, target: TrackedEntity ) {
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
	private wallSkipped( h: HuntState, gid: number, name?: string ) {
		const now = Date.now();
		h.skipped.add( gid );
		if ( h.target === gid ) h.target = 0;
		for ( const [walled, until] of this.walledUntil ) if ( until <= now ) this.walledUntil.delete( walled );
		this.walledUntil.set( gid, now + WALLED_ATTACKER_MS );
		this.client.note( "hunt", `Something blocks the line to ${name ?? "the target"}: taking another target` );
		this.wallSkips = [ ...this.wallSkips.filter( t => now - t < WALLED_WINDOW_MS ), now ];
		if ( this.wallSkips.length >= WALLED_SKIPS && !this.warnedWalled ) {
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
	private checkLines( all: readonly TrackedEntity[], here: WorldPoint, h: HuntState ) {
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
	attackers(): Set<number> {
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
	private nearestAttacker( all: readonly TrackedEntity[], here: WorldPoint ): TrackedEntity | undefined {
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
	escapeFrom

	An attacker far too strong while HP runs low: stop the hunt and get
	away (Berserk for speed, a return scroll, else the walk to the nearest
	Herbalist's town). True when the escape took over.
	================
	*/
	private escapeFrom( attacker: TrackedEntity, level: number ): boolean {
		const me = this.client.localVitals();
		if ( !me?.maxHp || ((me.hp ?? me.maxHp) / me.maxHp) * 100 >= ESCAPE_HP_PCT ) return false;
		const tooStrong = (!!attacker.rank && ESCAPE_RANKS.has( attacker.rank )) ||
			(attacker.level ?? 0) >= level + ESCAPE_LEVELS;
		if ( !tooStrong ) return false;
		const plan = this.hunt ? workingPlan( this.hunt ) : null;
		this.stopHunt( `escaping ${attacker.rank ? `${attacker.rank} ` : ""}${attacker.name} at low HP` );
		if ( plan ) this.lastPlan = plan;
		this.fireBerserk( `escaping ${attacker.name}` );
		return this.runTask( `get away from ${attacker.name}`, async () => {
			if ( await recallToTown( this.client ) ) return "read a return scroll to town";
			const town = nearestPlace( this.client, "Herbalist" );
			if ( !town ) return "no town known to run to";
			const r = await walkTo( this.client, this.deps.nav, town.at, TRIP_TIMEOUT_MS, () => this.taskAborted );
			return r.arrived ? `ran to ${town.name}` : `ran as far as (${r.at.x.toFixed( 0 )}, ${r.at.y.toFixed( 0 )})`;
		}, false );
	}

	/*
	================
	fireBerserk

	Fire a full Berserk gauge, saying why; false when it is not full (or
	was just fired, or the character is dead).
	================
	*/
	fireBerserk( why: string ): boolean {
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
	private berserkTick( target: TrackedEntity, all: readonly TrackedEntity[] ) {
		this.damageScroll( target );
		if ( this.client.berserkGauge() < BERSERK_FULL ) return;
		const crowd =
			all.filter( e =>
				e.kind === "monster" && e.hp !== 0 && distance( e.pos, target.pos ) <= BERSERK_CROWD_RADIUS
			).length;
		if ( crowd >= BERSERK_CROWD ) {
			this.fireBerserk( `${crowd} monsters around ${target.name}` );
		} else if ( target.rank && BERSERK_RANKS.has( target.rank ) ) {
			this.fireBerserk( `${target.rank} ${target.name}` );
		}
	}

	/*
	================
	pressSkill

	Cast a skill (at gid, or on oneself) and hold it for its cooldown, so
	a press still waiting behind an attack is not sent twice.
	================
	*/
	private pressSkill( id: number, gid?: number ) {
		this.client.command( gid === undefined ? { kind: "skill", skillId: id } : { kind: "skill", skillId: id, gid } );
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
	currentSkill( id: number ): number {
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

	readySkill( rotation: readonly number[] ): number | undefined {
		const g = this.client.gameplay;
		if ( !g ) return undefined;
		const learned = new Set( g.skills ?? [] );
		const now = this.client.simTimeMs;
		const cooling = new Set(
			(g.skillCooldowns ?? []).filter( cd => cd.startedAtMs + cd.durationMs > now ).map( cd => cd.skill )
		);
		const mp = this.client.localVitals()?.mp ?? Infinity, wallNow = Date.now();
		for ( const id of rotation ) {
			if (
				!learned.has( id ) || cooling.has( id ) || (this.skillRestUntil.get( id ) ?? 0) > wallNow ||
				(this.pressHeldUntil.get( id ) ?? 0) > wallNow ||
				this.bench.benched( `skill:${id}`, wallNow, this.fingerprint )
			) continue;
			const meta = g.skillCatalog?.find( s => s.id === id );
			if ( meta?.mp !== undefined && meta.mp > mp ) continue;
			return id;
		}
		return undefined;
	}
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

export function potionName( client: HeadlessClient, slot: number | undefined ): string {
	if ( slot === undefined ) return "none";
	const item = client.gameplay?.inventory?.find( i => i.slot === slot );
	return item?.codename ? `${nameForCodename( item.codename )} x${item.quantity}` : "none";
}
