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
import { inTown, BAG_FIRST_SLOT } from "./actions";
import { Walks } from "./areas";
import { Journeys, traveller } from "./travel";
import { equippedWeaponKind } from "@/engine/foundation/gameplay/press-admission";
import { BERSERK_FULL, type HeadlessClient } from "./client";
import { type WorldPoint } from "./geo";
import { lastRecall, restoreRecall } from "./reverse";
import { QuestDuty } from "./quest-duty";
import type { QuestCatalog } from "./quests";
import { skillGearFits } from "./gear";
import { type NavQuery } from "./nav";
import { codenameForRef, nameForCodename, skillSearch } from "./names";
import type { ChatGuard } from "./policy";
import { type Rule } from "./rules";
import { Bench, parseRefusal, RefusalLedger } from "./refusals";
import { type FarmSpot, spotsFor, spotText } from "./spots";
import type { Playbook, SavedHunt, Store } from "./store";
import { TICK_MS, PICKUP_TRIES, AMMUNITION, AMMO_SLOT, WALK_TASK, workingPlan } from "./runtime-shared";
import type { HuntState, AreaSample } from "./runtime-shared";
import { oneImbue, startHunt, runTask, walkToArea, underAttack, walkThreat, startDefence } from "./runtime-walk";
import {
	leaveTownStock,
	restockAffordable,
	supplyPrice,
	affordableCount,
	restockTrip,
	burnPerMinute,
	supplyTick,
	brokeRest,
	potionBagsWanted,
	mallSupplies,
	mallUsable,
	speedUp,
	speedTick,
	useSpeedItem,
	speedItemNow,
	speedRunning,
	speedSkill,
	keepSpeed,
	ensurePremium,
	bagItem,
	bagCount,
	premiumResurrections,
	resurrectInPlace,
	ensureStock,
	damageScroll,
	reloadTick,
	drinkPotions,
	coolingItem
} from "./runtime-supplies";
import {
	buildTick,
	bagsKey,
	outfitTick,
	townOutfit,
	petTick,
	petModeTick,
	bagTick,
	handOver,
	bagTrip,
	topUpStock,
	usableBuffs,
	quickslotLayout,
	syncQuickslots,
	repairBeforeLeaving,
	wearTick,
	weaponBroken,
	repairErrand
} from "./runtime-upkeep";
import {
	townQuests,
	questTick,
	reachFor,
	widenTick,
	setReach,
	thinArea,
	areaTick,
	noteAreaRate,
	fadedArea,
	leaveArea,
	spotTick,
	farmCounters,
	patrolTick,
	patrolFrozen
} from "./runtime-field";
import {
	deathReflex,
	recoveryTick,
	requestRevive,
	ruleView,
	runRules,
	fire,
	checkGoals,
	followTick,
	partyMemberAt
} from "./runtime-reflex";
import {
	huntTick,
	buffTick,
	lootTick,
	pickTarget,
	nearestLoot,
	leftForPet,
	skillRefused,
	answerRefusal,
	itemRefused,
	benchAction,
	genericBench,
	useItem,
	targetLost,
	lineBlocked,
	stepAround,
	wallSkipped,
	checkLines,
	attackers,
	nearestAttacker,
	escapeFrom,
	fireBerserk,
	berserkTick,
	pressSkill,
	currentSkill,
	readySkill
} from "./runtime-combat";
export { describeGoal, formatDuration } from "./runtime-shared";

// The item refusals that settle a pickup: gone (3), another player's drop
// (0x12 = 18), not pickable (0x39 = 57).
const PICKUP_REFUSED = /Inventory rejected: (3|18|57)\b/;
// Berserk (Hwan): kills fill a gauge to BERSERK_FULL, and firing it doubles
// damage and running speed for a minute (sro_facts combat.berserk). The
// hunt fires it into a crowd of BERSERK_CROWD around its target, or at a
// ranked monster; an escape fires it to get away (owner, 2026-11-27: the
// AI never used it).
export { BERSERK_FULL };
// A skill row's weapon kinds when any weapon will do.
const ANY_WEAPON = 0xff;
// The shield (or ammunition) equipment socket.
const SHIELD_SOCKET = 7;
// The package installs ITEM_PRE_GOLTAM_4W (its param: UIU1:ITEM_PRE_GOLTAM_4W).
const PREMIUM_TICKET = /(GOLD_TIME|GOLDTIME|GOLTAM|SILVER_TIME|PREMIUM|^ITEM_PRE_)/;
// "Cast rejected: 16" is the blocked line (0x3010, "something is in the
// way"): the spot is at fault, not the skill. Twice on one target and the
// hunt steps up to it; four times and it takes another (playtest,
// 2026-11-27: nine refusals in 30 s against one monster).
const BLOCKED_LINE_REFUSAL = 16;
const WEAPON_SLOT = 6;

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
	hunt: HuntState | null = null;
	timer: ReturnType<typeof setInterval> | null = null;
	lastHpPotionAt = 0;
	lastMpPotionAt = 0;
	warnedNoHpPotion = false;
	// When HP potions were drunk (the burn, supplyTick), and whether the
	// heavy burn was told for this hunt.
	hpDrinks: number[] = [];
	warnedHeavyBurn = false;
	warnedBroke = false;
	warnedThinTrip = false;
	// When Berserk was last fired (fireBerserk).
	berserkAt = 0;
	// When the Item Mall may be asked again after a refusal (mallSupplies).
	mallRefusedUntil = 0;
	// The quickslot layout last written, when it was last checked, and the
	// slots the AI wrote (syncQuickslots).
	// When a pet summon was last tried, and whether one is under way (petTick).
	petTriedAt = 0;
	petSummoning = false;
	// Pick-up pets whose mode was looked at once (petModeTick), or set by
	// the model itself (sro_pet action=pickup).
	readonly petModeSeen = new Set<number>();
	// The full bag (bagTick): next check, no trip before, a hand-over under way.
	bagCheckAt = 0;
	bagTripBlockedUntil = 0;
	handingOver = false;
	// The quest check (questTick).
	questCheckAt = 0;
	questing = false;
	readonly walks: Walks;
	// Walks with the ferries and gates on the way (travel.ts).
	readonly journeys: Journeys;
	// Where the character last stood in town (areas are walked to from there).
	home: WorldPoint | undefined;
	// The area check (areaTick): when next, a search under way, the last move.
	areaCheckAt = 0;
	areaSearching = false;
	areaMovedAt = 0;
	// The last plan actually hunted: where a failed walk's resume goes.
	hunted: HuntPlan | undefined;
	// The EXP samples of the area hunted now (noteAreaRate).
	areaRate: { x: number; y: number; samples: AreaSample[]; best: number; } | undefined;
	readonly questDuty: QuestDuty;
	// When the premium package may be tried again (ensurePremium).
	premiumRetryAt = 0;
	premiumBuying = false;
	// The mall stock check (ensureStock), and until when a damage scroll runs.
	stockRetryAt = 0;
	stocking = false;
	damageUntil = 0;
	// The build check (buildTick): when next, whether a run is out, and the
	// "level:SP:stat points" a run spent nothing at (not tried again there).
	buildCheckAt = 0;
	building = false;
	buildStuckAt = "";
	// The gear check (outfitTick): when next, the bags it last saw, when it
	// last ran, whether a run is out, the items the game refused (cleared at
	// a level-up), and the level each gear shop was last looked at.
	outfitCheckAt = 0;
	outfitKey = "";
	outfitAt = 0;
	outfitting = false;
	outfitLevel = 0;
	readonly outfitFailed = new Set<string>();
	readonly gearShopLevel = new Map<string, number>();
	quickslotKey = "";
	quickslotsAt = 0;
	readonly quickslotsOwned = new Set<number>();
	// Buffs skipped for the worn gear, noted once each ("plan buffs|id").
	readonly gearSkipped = new Set<string>();
	// Until when the last speed potion or scroll runs (speedUp), and when the
	// mall may be asked for a speed scroll again after it had none.
	speedUntil = 0;
	speedScrollRefusedUntil = 0;
	// When the speed skill was last cast (keepSpeed).
	speedCastAt = 0;
	// The item side of the speed (speedTick, useSpeedItem): next look, and
	// a use or purchase under way.
	speedItemCheckAt = 0;
	speedItemBusy = false;
	// HP last tick and when it last fell (underAttack), and the hunt a fight
	// on the way interrupted (startDefence).
	lastHp = 0;
	hitAt = 0;
	defendPending = false;
	// The search radius a thin area widened to (widenTick), kept across
	// the hunt's restarts at the same centre (a supply trip, a hold).
	wide: { readonly x: number; readonly y: number; readonly reach: number; } | null = null;
	// Where this character farmed and how it went (spots.ts).
	spots: FarmSpot[] = [];
	// When the last supply trip set off, and how long the last one took to
	// get back to the hunt (startHunt measures it).
	supplyTripAt = 0;
	lastSupplyTripMs = 0;
	readonly ruleFiredAt = new Map<string, number>();
	eventCursor = 0;
	lastFollowAt = 0;
	followLost = false;
	readonly client: HeadlessClient;
	readonly holds = new Set<string>();
	resumePlan: HuntPlan | null = null;
	// Deaths while hunting, and the hunt a death interrupted (deathReflex).
	deathTimes: number[] = [];
	recovery: { plan: HuntPlan | null; diedAt: number; askedAt: number; scrollAt?: number; } | null = null;
	// A restock the purse could not pay, and the gold then: the restock rule
	// waits until there is more (restockAffordable).
	brokeFor: { item: string; gold: number; } | null = null;
	// When a revival was last asked for (requestRevive): one request per
	// death, whoever asks.
	lastReviveAt = 0;
	// The running task was cancelled (cancelTask): its walks stop and the
	// hunt it led back to does not start.
	taskAborted = false;
	lastAmmoMoveAt = 0;
	// Refused actions left alone (refusals.ts) and refusals in a row per
	// action; each bench said once per cause. The item used last and when
	// the last skill was pressed tell an item's refusal from a skill's.
	// A cast refused for want of ammunition, and the last repair errand a
	// broken weapon sent (weaponBroken).
	readonly bench = new Bench();
	readonly ledger = new RefusalLedger();
	readonly benchTold = new Set<string>();
	readonly leftTold = new Set<number>();
	lastItemUse: { readonly codename: string; readonly at: number; } | null = null;
	lastCastAt = 0;
	ammoShortAt = 0;
	repairAskedAt = 0;
	// The skill last cast and the refusals and rests per skill (skillRefused).
	lastCastSkill = 0;
	readonly skillRefusals = new Map<number, number>();
	readonly skillRestUntil = new Map<number, number>();
	// Wall-clock time until which a pressed skill is not pressed again.
	readonly pressHeldUntil = new Map<number, number>();
	// Blocked-line refusals against the current target (lineBlocked).
	blockedTarget = 0;
	blockedCount = 0;
	// Line checks per monster gid (checkLines), the ones in flight, and when
	// targets were left for walls (wallSkipped).
	readonly lines = new Map<
		number,
		{ clear: boolean; route?: number; corner?: WorldPoint; at: number; from: WorldPoint; }
	>();
	readonly lineChecks = new Set<number>();
	wallSkips: number[] = [];
	warnedWalled = false;
	// Attackers left for walls (wallSkipped), until when.
	readonly walledUntil = new Map<number, number>();
	// The last frozen patrol (patrolFrozen): the centre and when.
	frozenAt: { centre: WorldPoint; at: number; } | null = null;
	// The automatic attack rotation and the learned skills it was built from.
	autoRotation: readonly number[] = [];
	autoRotationKey = "";

	// runtime-walk.ts: starting a hunt, errands and the walks to an area, defence on the way.
	readonly oneImbue = oneImbue;
	readonly startHunt = startHunt;
	readonly runTask = runTask;
	readonly walkToArea = walkToArea;
	readonly underAttack = underAttack;
	readonly walkThreat = walkThreat;
	readonly startDefence = startDefence;
	// runtime-supplies.ts: potions, ammunition, the Item Mall, premium and speed.
	readonly leaveTownStock = leaveTownStock;
	readonly restockAffordable = restockAffordable;
	readonly supplyPrice = supplyPrice;
	readonly affordableCount = affordableCount;
	readonly restockTrip = restockTrip;
	readonly burnPerMinute = burnPerMinute;
	readonly supplyTick = supplyTick;
	readonly brokeRest = brokeRest;
	readonly potionBagsWanted = potionBagsWanted;
	readonly mallSupplies = mallSupplies;
	readonly mallUsable = mallUsable;
	readonly speedUp = speedUp;
	readonly speedTick = speedTick;
	readonly useSpeedItem = useSpeedItem;
	readonly speedItemNow = speedItemNow;
	readonly speedRunning = speedRunning;
	readonly speedSkill = speedSkill;
	readonly keepSpeed = keepSpeed;
	readonly ensurePremium = ensurePremium;
	readonly bagItem = bagItem;
	readonly bagCount = bagCount;
	readonly premiumResurrections = premiumResurrections;
	readonly resurrectInPlace = resurrectInPlace;
	readonly ensureStock = ensureStock;
	readonly damageScroll = damageScroll;
	readonly reloadTick = reloadTick;
	readonly drinkPotions = drinkPotions;
	readonly coolingItem = coolingItem;
	// runtime-upkeep.ts: the build, gear and repairs, the pet and bag trips, the quickslots.
	readonly buildTick = buildTick;
	readonly bagsKey = bagsKey;
	readonly outfitTick = outfitTick;
	readonly townOutfit = townOutfit;
	readonly petTick = petTick;
	readonly petModeTick = petModeTick;
	readonly bagTick = bagTick;
	readonly handOver = handOver;
	readonly bagTrip = bagTrip;
	readonly topUpStock = topUpStock;
	readonly usableBuffs = usableBuffs;
	readonly quickslotLayout = quickslotLayout;
	readonly syncQuickslots = syncQuickslots;
	readonly repairBeforeLeaving = repairBeforeLeaving;
	readonly wearTick = wearTick;
	readonly weaponBroken = weaponBroken;
	readonly repairErrand = repairErrand;
	// runtime-field.ts: where the hunt stands: quest errands, widening, area moves, farm spots, patrol.
	readonly townQuests = townQuests;
	readonly questTick = questTick;
	readonly reachFor = reachFor;
	readonly widenTick = widenTick;
	readonly setReach = setReach;
	readonly thinArea = thinArea;
	readonly areaTick = areaTick;
	readonly noteAreaRate = noteAreaRate;
	readonly fadedArea = fadedArea;
	readonly leaveArea = leaveArea;
	readonly spotTick = spotTick;
	readonly farmCounters = farmCounters;
	readonly patrolTick = patrolTick;
	readonly patrolFrozen = patrolFrozen;
	// runtime-reflex.ts: deaths and recovery, the model's rules and goals, following.
	readonly deathReflex = deathReflex;
	readonly recoveryTick = recoveryTick;
	readonly requestRevive = requestRevive;
	readonly ruleView = ruleView;
	readonly runRules = runRules;
	readonly fire = fire;
	readonly checkGoals = checkGoals;
	readonly followTick = followTick;
	readonly partyMemberAt = partyMemberAt;
	// runtime-combat.ts: the hunt's fighting: targets, skills, loot, refusals, walls, attackers.
	readonly huntTick = huntTick;
	readonly buffTick = buffTick;
	readonly lootTick = lootTick;
	readonly pickTarget = pickTarget;
	readonly nearestLoot = nearestLoot;
	readonly leftForPet = leftForPet;
	readonly skillRefused = skillRefused;
	readonly answerRefusal = answerRefusal;
	readonly itemRefused = itemRefused;
	readonly benchAction = benchAction;
	readonly genericBench = genericBench;
	readonly useItem = useItem;
	readonly targetLost = targetLost;
	readonly lineBlocked = lineBlocked;
	readonly stepAround = stepAround;
	readonly wallSkipped = wallSkipped;
	readonly checkLines = checkLines;
	readonly attackers = attackers;
	readonly nearestAttacker = nearestAttacker;
	readonly escapeFrom = escapeFrom;
	readonly fireBerserk = fireBerserk;
	readonly berserkTick = berserkTick;
	readonly pressSkill = pressSkill;
	readonly currentSkill = currentSkill;
	readonly readySkill = readySkill;

	constructor( readonly deps: RuntimeDeps ) {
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

	restore( saved: Playbook ) {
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

	tick() {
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
	petPickupChosen

	The model set this pet's pickup itself: petModeTick leaves it.
	================
	*/
	petPickupChosen( gid: number ) {
		this.petModeSeen.add( gid );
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

	// ============================================================================
	// following

	setFollow( name: string, gap: number ) {
		this.follow = { name, distance: gap };
		this.followLost = false;
		this.hunt = null;
	}

	/*
	================
	fingerprint

	What a benched action waits on, as a string that changes when it
	does: the weapon and shield worn, the effects on, the learned skills.
	================
	*/
	readonly fingerprint = ( condition: string ): string => {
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
}

export function potionName( client: HeadlessClient, slot: number | undefined ): string {
	if ( slot === undefined ) return "none";
	const item = client.gameplay?.inventory?.find( i => i.slot === slot );
	return item?.codename ? `${nameForCodename( item.codename )} x${item.quantity}` : "none";
}
