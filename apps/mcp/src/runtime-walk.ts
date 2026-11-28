/*
===========================================================================

runtime-walk.ts - starting a hunt, errands and the walks to an area, defence on the way

Part of the runtime (runtime.ts), split by responsibility: each function
runs with the Runtime as its this, and the class binds it by name, so the
runtime's state stays in one place.

===========================================================================
*/
import { closeNpc, inTown, potionCount } from "./actions";
import { crossToward } from "./travel";
import { fmtPoint } from "./context";
import { distance, type WorldPoint } from "./geo";
import { reverseToSpot } from "./reverse";
import { savedBuild } from "./growth";
import { walkTo } from "./nav";
import { nameForSkill } from "./names";
import { TRIP_TIMEOUT_MS, WALK_TASK, workingPlan } from "./runtime-shared";
import type { HuntPlan } from "./runtime";
import type { Runtime } from "./runtime";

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
// On a walk, attackers this many levels or more under the character are
// walked through while HP stays above WALK_FIGHT_HP of the maximum.
const WALK_IGNORE_BELOW = 4;
const WALK_FIGHT_HP = 0.7;
// The imbues (skill codenames *_GIGONGTA_*), and the element each element
// mastery imbues with (guide.ts MASTERY: cold 273, lightning 274, fire 275).
const IMBUE = /_(FIRE|COLD|LIGHTNING)_GIGONGTA_/;
const IMBUE_ELEMENTS: Readonly<Record<number, string>> = { 273: "COLD", 274: "LIGHTNING", 275: "FIRE" };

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
export function oneImbue( this: Runtime, plan: HuntPlan ): HuntPlan {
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
export function startHunt( this: Runtime, request: HuntPlan, approach = true, returnTo: HuntPlan | null = null ) {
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

// ============================================================================
// tasks

/*
================
runTask

Run a long errand in the background. The hunt it interrupts resumes
afterwards, back at its centre, unless the errand itself ended it.
================
*/
export function runTask(
	this: Runtime,
	name: string,
	work: () => Promise<string>,
	resumeHunt = true,
	after: HuntPlan | null = null
): boolean {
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
				`Could not get back to the hunting area: ${error instanceof Error ? error.message : String( error )}`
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
export async function walkToArea( this: Runtime, plan: HuntPlan ): Promise<{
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
export function underAttack( this: Runtime ): boolean {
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
export function walkThreat( this: Runtime ): boolean {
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
export function startDefence( this: Runtime, plan: HuntPlan ) {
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
