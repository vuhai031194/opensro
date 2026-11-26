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
	potionCount,
	potionSlot,
	repairAll,
	restock,
	BAG_FIRST_SLOT
} from "./actions";
import type { HeadlessClient, TrackedEntity } from "./client";
import { distance, fromWorld, type WorldPoint } from "./geo";
import { type NavQuery, walkTo } from "./nav";
import { itemSearch, nameForCodename, skillSearch } from "./names";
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
// Drops land a moment after the kill: look for them before the next fight.
const DROP_SETTLE_MS = 1500;
const TARGET_TIMEOUT_MS = 45000;
// Another player this close to a monster is taken to be fighting it.
const CONTESTED_RADIUS = 6;
// What the rules can see around the character.
const RULE_VIEW_RADIUS = 60;
const TRIP_TIMEOUT_MS = 240000;
const FOLLOW_SLACK = 2;
// A hunt that starts (or drifts) farther than this outside its area walks
// back along a server route first, as a task.
const APPROACH_SLACK = 30;
// Leaving for a hunt with fewer HP potions than this, the character
// first buys some at the Herbalist: a player stocks up before leaving
// town, not after walking out (the playbook's restock rule, when it has
// one, says what and how many).
const LEAVE_TOWN_MIN_POTIONS = 5;
const LEAVE_TOWN_DEFAULT = { npc: "Herbalist", item: "hp-potion", quantity: 20 } as const;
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
	task: { name: string; startedAt: number; } | null = null;
	lastPlan: HuntPlan | null = null;
	private hunt: HuntState | null = null;
	private timer: ReturnType<typeof setInterval> | null = null;
	private lastHpPotionAt = 0;
	private lastMpPotionAt = 0;
	private warnedNoHpPotion = false;
	private readonly ruleFiredAt = new Map<string, number>();
	private eventCursor = 0;
	private lastFollowAt = 0;
	private followLost = false;
	private readonly client: HeadlessClient;
	private readonly holds = new Set<string>();
	private resumePlan: HuntPlan | null = null;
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
		const here = this.client.localPosition()?.point;
		if ( approach && here && distance( here, plan.center ) > plan.radius + APPROACH_SLACK ) {
			this.lastPlan = plan;
			this.save();
			const stock = this.leaveTownStock();
			this.runTask(
				stock ? "stock up on potions, then walk to the hunting area" : "walk to the hunting area",
				async () => {
					if ( stock ) {
						const bought = await restock(
							this.client,
							this.deps.nav,
							stock.npc,
							stock.item,
							stock.quantity
						);
						this.client.note( "task", bought );
					}
					const r = await walkTo( this.client, this.deps.nav, plan.center, TRIP_TIMEOUT_MS );
					if ( !r.arrived ) {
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
		this.hunt = {
			plan,
			startedAt: Date.now(),
			killsAtStart: this.client.kills,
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
	quantity), or the cheapest HP potion the Herbalist sells.
	================
	*/
	private leaveTownStock(): { npc: string; item: string; quantity: number; } | null {
		if ( potionCount( this.client, "hp" ) >= LEAVE_TOWN_MIN_POTIONS ) return null;
		for ( const rule of this.rules ) {
			const act = rule.do;
			if ( rule.enabled !== false && act.action === "restock" ) {
				return { npc: act.npc, item: act.item, quantity: act.quantity };
			}
		}
		return { ...LEAVE_TOWN_DEFAULT };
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
		if ( plan.skills.length ) return plan.skills;
		const g = this.client.gameplay;
		const learned = g?.skills ?? [];
		const key = learned.join( "," );
		if ( key === this.autoRotationKey ) return this.autoRotation;
		const known = new Set( learned );
		this.autoRotation = (g?.skillCatalog ?? [])
			.filter( s =>
				known.has( s.id ) && s.trainable && !s.passive && s.targetRequired && !s.targetSelf &&
				!s.groundTarget
			)
			.sort( ( a, b ) => b.level - a.level )
			.map( s => s.id );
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
		this.task = { name, startedAt: Date.now() };
		this.client.note( "task", `${name} started` );
		void (async () => {
			try {
				const summary = await work();
				this.client.note( "task-done", `${name}: ${summary}` );
			} catch ( error ) {
				closeNpc( this.client );
				this.client.note(
					"task-failed",
					`${name} failed: ${error instanceof Error ? error.message : String( error )}`
				);
			}
			// Back to work either way: a failed errand is the model's to
			// rethink, not a reason for the character to stand in town.
			// Under a hold the plan waits for the release instead.
			try {
				if ( plan && this.holds.size ) this.resumePlan = plan;
				else if ( plan && this.client.inWorld() && !this.client.isDead() ) {
					const r = await walkTo( this.client, this.deps.nav, plan.center, TRIP_TIMEOUT_MS );
					if ( distance( r.at, plan.center ) <= plan.radius + APPROACH_SLACK ) this.startHunt( plan, false );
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
		this.eventCursor = c.lastEventSeq();
		this.checkGoals();
		if ( !this.task ) this.runRules( new Set( fresh.map( e => e.kind ) ) );
		if ( c.isDead() ) {
			if ( this.hunt ) this.stopHunt( "character died" );
			return;
		}
		this.drinkPotions();
		if ( this.task ) return;
		if ( this.hunt ) this.huntTick( this.hunt );
		else if ( this.follow ) this.followTick( this.follow );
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
			case "restock":
				this.runTask(
					`restock ${act.item}`,
					() => restock( c, this.deps.nav, act.npc, act.item, act.quantity, TRIP_TIMEOUT_MS )
				);
				return;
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
					return `${npc.name} repaired everything for ${cost} gold`;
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
				if ( c.isDead() ) c.command( { kind: "rebirth", choice: act.where === "here" ? 2 : 1 } );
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
				c.command( { kind: "skill", skillId: skill, gid: target.gid } );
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
		const missing = h.plan.buffs.filter( id => !active.has( id ) );
		const ready = this.readySkill( missing );
		if ( ready === undefined ) return false;
		this.client.command( { kind: "skill", skillId: ready } );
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
			const d = distance( e.pos, here );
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
	readySkill( rotation: readonly number[] ): number | undefined {
		const g = this.client.gameplay;
		if ( !g ) return undefined;
		const learned = new Set( g.skills ?? [] );
		const now = this.client.simTimeMs;
		const cooling = new Set(
			(g.skillCooldowns ?? []).filter( cd => cd.startedAtMs + cd.durationMs > now ).map( cd => cd.skill )
		);
		const mp = this.client.localVitals()?.mp ?? Infinity;
		for ( const id of rotation ) {
			if ( !learned.has( id ) || cooling.has( id ) ) continue;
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
