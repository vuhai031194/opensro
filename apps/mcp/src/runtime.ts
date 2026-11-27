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
	itemCount,
	nearestPlace,
	potionBagCount,
	potionCount,
	potionSlot,
	repairAll,
	restock,
	BAG_FIRST_SLOT
} from "./actions";
import { equippedWeaponKind } from "@/engine/foundation/gameplay/press-admission";
import type { HeadlessClient, TrackedEntity } from "./client";
import { distance, fromWorld, toWorld, type WorldPoint } from "./geo";
import { buyMallItem } from "./mall";
import { type NavQuery, walkTo } from "./nav";
import { itemSearch, nameForCodename, priceForCodename, skillSearch } from "./names";
import type { ChatGuard } from "./policy";
import { RULE_COOLDOWN_S, ruleMatches, type Rule, type RuleView } from "./rules";
import type { Playbook, SavedHunt, Store } from "./store";

const TICK_MS = 300;
const POTION_GAP_MS = 1500;
const CAST_GAP_MS = 900;
const BUFF_GAP_MS = 2500;
const REATTACK_MS = 4000;
// A pickup walks to the item first; give it this long before retrying.
const PICKUP_WAIT_MS = 5000;
const PICKUP_TRIES = 2;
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
const DEFEND_LEVELS = 99;
const HIT_RECENT_MS = 2500;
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
	6: { codename: /^(ITEM_ETC_AMMO_ARROW_|ITEM_(MALL|EVENT)_QUIVER$)/, item: "arrow", mall: "ITEM_MALL_QUIVER" },
	12: { codename: /^(ITEM_ETC_AMMO_BOLT_|ITEM_MALL_BOLT$)/, item: "bolt", mall: "ITEM_MALL_BOLT" }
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
// Within this of a Blacksmith the character is in town: ammunition is
// bought there with gold; farther out, from the mall with silk (owner).
const IN_TOWN_RADIUS = 150;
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
const BLOCKED_STEP_AFTER = 2;
const BLOCKED_SKIP_AFTER = 4;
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
const FOLLOW_GAP_MS = 1200;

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
	readonly pickupTries: Map<number, number>;
	picking: number;
	pickingSince: number;
	lootUntil: number;
	idleSince: number;
	patrolIndex: number;
	patrolling: boolean;
	patrolBest: number;
	patrolBestAt: number;
}

export interface RuntimeDeps {
	readonly client: HeadlessClient;
	readonly nav: NavQuery | null;
	readonly chat: ChatGuard;
	readonly store: Store | null;
	readonly character: string;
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
	// When the Item Mall may be asked again after a refusal (mallSupplies).
	private mallRefusedUntil = 0;
	// HP last tick and when it last fell (underAttack), and the hunt a fight
	// on the way interrupted (startDefence).
	private lastHp = 0;
	private hitAt = 0;
	private afterDefence: HuntPlan | null = null;
	private defendPending = false;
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
	private recovery: { plan: HuntPlan | null; diedAt: number; askedAt: number; } | null = null;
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
	// The skill last cast and the refusals and rests per skill (skillRefused).
	private lastCastSkill = 0;
	private readonly skillRefusals = new Map<number, number>();
	private readonly skillRestUntil = new Map<number, number>();
	// Wall-clock time until which a pressed skill is not pressed again.
	private readonly pressHeldUntil = new Map<number, number>();
	// Blocked-line refusals against the current target (lineBlocked).
	private blockedTarget = 0;
	private blockedCount = 0;
	// The automatic attack rotation and the learned skills it was built from.
	private autoRotation: readonly number[] = [];
	private autoRotationKey = "";

	constructor( private readonly deps: RuntimeDeps ) {
		this.client = deps.client;
		this.eventCursor = deps.client.lastEventSeq();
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
			this.resumePlan = this.hunt.plan;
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
				avoidContested: this.lastPlan.avoidContested
			} :
			undefined;
		this.deps.store?.savePlaybook( this.deps.character, { rules: this.rules, hunt, potion: this.potion } );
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
	startHunt

	Far from the area (a resumed plan, a revival in town), the hunt first
	walks there along a server route; approach=false is that walk's own
	restart, so a blocked route cannot loop.
	================
	*/
	startHunt( plan: HuntPlan, approach = true ) {
		this.recovery = null;
		this.afterDefence = null;
		const here = this.client.localPosition()?.point;
		if ( approach && here && distance( here, plan.center ) > plan.radius + APPROACH_SLACK ) {
			this.lastPlan = plan;
			this.save();
			const stock = this.leaveTownStock();
			this.runTask(
				stock ? "stock up on potions, then walk to the hunting area" : "walk to the hunting area",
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
			potionsAtStart: potionCount( this.client, "hp" ),
			resting: false,
			restHp: 0,
			target: 0,
			targetSince: 0,
			lastAttackAt: 0,
			lastCastAt: 0,
			lastBuffAt: 0,
			skipped: new Set(),
			pickupTries: new Map(),
			picking: 0,
			pickingSince: 0,
			lootUntil: 0,
			idleSince: 0,
			patrolIndex: 0,
			patrolling: false,
			patrolBest: Infinity,
			patrolBestAt: 0
		};
		this.lastPlan = plan;
		this.follow = null;
		this.save();
		this.client.note(
			"hunt",
			`Hunt started: radius ${plan.radius} around (${plan.center.x.toFixed( 0 )}, ${plan.center.y.toFixed( 0 )})`
		);
	}

	stopHunt( reason: string ) {
		// The model stopping the hunt also stops a death's way back to it.
		if ( this.recovery?.plan ) this.recovery = { ...this.recovery, plan: null };
		this.afterDefence = null;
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
		const key = `${weapon}|${plan.skills.join( "," )}|${learned.join( "," )}`;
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
			return !kinds || kinds[0] === ANY_WEAPON && kinds[1] === ANY_WEAPON || kinds.includes( weapon );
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
		const minutes = (Date.now() - h.startedAt) / 60000;
		const target = h.target ? this.client.entities.get( h.target ) : undefined;
		const doing = h.target ?
			`fighting ${target ? this.client.displayName( target ) : `gid ${h.target}`}` :
			h.patrolling ?
			"patrolling for monsters" :
			"looking for a target";
		return `hunting (${minutes.toFixed( 1 )} min, ${this.client.kills - h.killsAtStart} kills, ${doing})`;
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
		const plan = after ?? (resumeHunt ? this.hunt?.plan ?? null : null);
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
				if ( this.taskAborted ) {
					// Cancelled: the character stays where the walk stopped.
				} else if ( failed && plan ) {
					this.lastPlan = plan;
					this.client.note(
						"hunt-stopped",
						`${name} failed, so the hunt waits here: fix it, then sro_hunt_start resume=true`
					);
				} else if ( plan && this.holds.size ) this.resumePlan = plan;
				else if ( plan && this.defendPending ) {
					this.defendPending = false;
					this.startDefence( plan );
				} else if ( plan && this.client.inWorld() && !this.client.isDead() ) {
					this.task = { name: "walk back to the hunting area", startedAt: Date.now() };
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
		for ( let walk = 0;; walk++ ) {
			const r = await walkTo(
				c,
				this.deps.nav,
				plan.center,
				TRIP_TIMEOUT_MS,
				() => this.taskAborted || inside() || this.underAttack()
			);
			const left = distance( r.at, plan.center );
			if ( left <= plan.radius + APPROACH_SLACK ) return { reached: true, attacked: false, at: r.at };
			if ( !this.taskAborted && !c.isDead() && this.underAttack() ) {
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
		this.startHunt( {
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
		}, false );
		this.afterDefence = plan;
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
		const fresh = c.eventsSince( this.eventCursor );
		const refusal = fresh.find( e => e.kind === "refused" && /Cast rejected|Skill refused/.test( e.text ) );
		const code = refusal ? Number( /Cast rejected: (\d+)/.exec( refusal.text )?.[1] ?? -1 ) : -1;
		// Blocked: the refusal the first time, the notice alone after that.
		if ( code === BLOCKED_LINE_REFUSAL || fresh.some( e => e.kind === "blocked" ) ) this.lineBlocked();
		else if ( refusal ) {
			this.skillRefused( Date.now(), code );
		} else if ( fresh.some( e => e.kind === "kill" ) ) {
			this.skillRefusals.clear();
		}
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
				const plan = this.hunt.plan;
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
		if ( this.task ) return;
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
			return done;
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
		if ( bags.length && Date.now() >= this.mallRefusedUntil ) {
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
	inTown

	Within IN_TOWN_RADIUS of a Blacksmith.
	================
	*/
	private inTown(): boolean {
		const here = this.client.localPosition()?.point, smith = nearestPlace( this.client, "Blacksmith" );
		return !!here && !!smith && distance( here, smith.at ) <= IN_TOWN_RADIUS;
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
		if ( loaded && loaded.quantity > 0 && ammo.codename.test( loaded.codename ?? "" ) ) return false;
		if ( g.inventoryPending ) return true;
		const stack = inventory.find( i =>
			i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && ammo.codename.test( i.codename ?? "" )
		);
		if ( stack ) {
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
		if ( !this.inTown() && Date.now() >= this.mallRefusedUntil ) {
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
			if ( now - r.diedAt >= DEATH_REVIVE_DELAY_MS ) this.requestRevive( "town" );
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
				this.runTask( "repair", async () => {
					const { npc } = await goToNpc(
						c,
						this.deps.nav,
						{ name: act.npc ?? "Blacksmith" },
						TRIP_TIMEOUT_MS
					);
					const cost = await repairAll( c );
					closeNpc( c );
					return cost ?
						`${npc.name} repaired everything for ${cost} gold` :
						`nothing was worn down, so ${npc.name} had nothing to repair`;
				} );
				return;
			case "use_item": {
				const wanted = act.name.toLowerCase();
				const item = (c.gameplay?.inventory ?? []).find( i =>
					i.slot >= BAG_FIRST_SLOT &&
					itemSearch( i.codename ).includes( wanted )
				);
				if ( item ) c.command( { kind: "item-use", slot: item.slot } );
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
					this.client.command( { kind: "item-use", slot } );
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
					this.client.command( { kind: "item-use", slot } );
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

		if ( !target && h.plan.loot && this.lootTick( h, all, here.point, now ) ) return;

		if ( !target ) {
			if ( this.buffTick( h, now ) ) return;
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
	patrolTick

	Nothing to fight in sight: after a short wait, walk a ring of points
	inside the hunting area, one short click at a time, so new monsters
	come into view. The ring also keeps the hunter on its leash.
	================
	*/
	private patrolTick( h: HuntState, here: WorldPoint, height: number, now: number ) {
		if ( !h.idleSince ) h.idleSince = now;
		if ( now - h.idleSince < PATROL_IDLE_MS || this.client.gameplay?.moving ) return;
		// Nothing left around after a fight on the way: walk on to the hunt.
		if ( this.afterDefence ) {
			this.startHunt( this.afterDefence );
			return;
		}
		if ( !h.patrolling ) {
			h.patrolling = true;
			this.client.note( "hunt", "No monster in sight: patrolling the hunting area" );
		}
		const angle = (h.patrolIndex / PATROL_POINTS) * Math.PI * 2;
		const ring = h.plan.radius * PATROL_RING;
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
	buffTick

	Keep the plan's buffs up between fights: a buff skill not among the
	active buff slots is cast on the character.
	================
	*/
	private buffTick( h: HuntState, now: number ): boolean {
		if ( !h.plan.buffs.length || now - h.lastBuffAt < BUFF_GAP_MS ) return false;
		const active = new Set(
			(this.client.gameplay?.buffSlots ?? []).filter( s => s.state === "active" ).map( s => s.effect.skill )
		);
		const missing = h.plan.buffs.map( id => this.currentSkill( id ) ).filter( id => !active.has( id ) );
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
			if ( distance( e.pos, h.plan.center ) > h.plan.radius ) continue;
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
			const d = distance( e.pos, here ) + (crowded ? SHUNNED_RANK_PENALTY : 0);
			if ( d < bestDistance ) {
				best = e;
				bestDistance = d;
			}
		}
		return best;
	}

	private nearestLoot( all: TrackedEntity[], here: WorldPoint, h: HuntState ): TrackedEntity | undefined {
		let best: TrackedEntity | undefined, bestDistance = Infinity;
		for ( const e of all ) {
			if ( !e.raw.groundItem ) continue;
			if ( (h.pickupTries.get( e.gid ) ?? 0) >= PICKUP_TRIES ) continue;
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
		const count = (this.skillRefusals.get( id ) ?? 0) + 1;
		this.skillRefusals.set( id, count );
		if ( count < SKILL_REFUSALS_TO_REST ) return;
		this.skillRefusals.delete( id );
		this.skillRestUntil.set( id, now + SKILL_REST_MS );
		this.client.note( "hunt", `Skill ${id} keeps being refused: resting it for ${SKILL_REST_MS / 1000} s` );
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
			h.skipped.add( h.target );
			h.target = 0;
			c.note( "hunt", `Something blocks the line to ${target?.name ?? "the target"}: taking another target` );
			return;
		}
		if ( this.blockedCount >= BLOCKED_STEP_AFTER ) {
			c.command( { kind: "move", destination: fromWorld( target.pos.x, target.pos.y, here.height ) } );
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
				(this.pressHeldUntil.get( id ) ?? 0) > wallNow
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
