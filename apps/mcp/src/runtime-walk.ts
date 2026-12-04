/*
===========================================================================

runtime-walk.ts - starting a hunt, errands and the walks to an area, defence on the way

Part of the runtime (runtime.ts), split by responsibility: each function
runs with the Runtime as its this, and the class binds it by name, so the
runtime's state stays in one place.

===========================================================================
*/
import { forgetNoWay, noteNoWay, noWayThere } from "./no-way";
import { endRest } from "./runtime-rest";
import { closeNpc, holdsReturnScroll, inTown, potionCount, recallToTown } from "./actions";
import type { TrackedEntity } from "./client";
import { readyAttackPet } from "./attack-pet";
import { fallingFast, noteFled, noteTrouble, seatHunt, struckLately } from "./runtime-escape";
import { crossToward } from "./travel";
import { appointRecall } from "./recall";
import { fmtPoint } from "./context";
import { distance, type WorldPoint } from "./geo";
import { noteTrap, reverseToSpot } from "./reverse";
import { savedBuild } from "./growth";
import { mountOf, ride, RIDE_AGAIN_MS, RIDE_MIN_WALK, RIDING } from "./mount";
import { SEALED_NOTE, walkTo } from "./nav";
import { nameForSkill } from "./names";
import { LEAVE_TOWN_DEFAULT, TRIP_TIMEOUT_MS, WALK_TASK, workingPlan } from "./runtime-shared";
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
// On a walk, attackers no higher than the character and of no rank are
// walked through while HP stays above WALK_FIGHT_HP of the maximum (the
// potions drunk on the move): at 0.7 a cloth INT walk stopped for nearly
// every monster (playtest, 2026-11-30). Under it, tooHurtToFight.
const WALK_FIGHT_HP = 0.4;
// A live monster within CHASE_RADIUS still striking CHASE_MS after its first
// hit on a walk (hits at most CHASE_GAP_MS apart) follows the walk: walking
// on only drinks potions. A level-84 archer walked back to its field for 95 s
// under the hits of monsters under its level, drank potions at 44% and 47%
// HP and died there (sro-94, 2026-11-30). The radius is the hunt's own
// self-defence reach (runtime-combat.ts SELF_DEFENCE_RADIUS), so the fight
// that follows answers it.
const CHASE_MS = 6000;
const CHASE_GAP_MS = 4000;
const CHASE_RADIUS = 25;
const chases = new WeakMap<Runtime, Map<number, { first: number; last: number; }>>();
// Defences on the way: PACK_DEFENCES within PACK_WINDOW_MS, PACK_SPAN
// apart at most, are a pack the route runs through (packOnTheWay).
const PACK_DEFENCES = 3;
const PACK_WINDOW_MS = 150000;
const PACK_SPAN = 100;
// Struck again this soon after one counted is the same fight: three "fights"
// in four seconds sent a hunt elsewhere (play, 2026-12-03).
const PACK_APART_MS = 8000;
// A fight on the way counts toward a pack only when it costs: HP under
// PACK_HURT_PCT, or an attacker ranked or at most WALL_UNDER levels under
// the character. Level 27-30 monsters "held the way" of a level-39 blade
// three times, each a return scroll and a gate back (playtest,
// 2026-11-30). Hurt, the character goes by return scroll; else the hunt
// moves on from where it stands.
const PACK_HURT_PCT = 60;
const PACK_UNDER = 5;
// Counting a wall takes nearer ones: a level-68 archer at full HP, killing level
// 61 to 63 in a few casts, was sent to another area after three such fights in
// 11 s (play, 2026-12-03).
const WALL_UNDER = 4;
// Unhurt among unranked monsters this many levels of its own, the way is a
// field: the hunt stays there (fieldOnTheWay).
const PACK_FIELD_LEVELS = 3;
const FIELD_WINDOW_MS = 3 * 60000;
const FIELD_INT_BELOW = 8;
const fieldFights = new WeakMap<Runtime, { at: number; to: WorldPoint; }[]>();
const defencesOf = new WeakMap<Runtime, { at: number; where: WorldPoint; }[]>();
// A walk to an area that got nowhere goes on in HOPS short walks of HOP map
// units toward it: by hand such hops passed at once where the one long route
// paced a corner (play, 2026-11-29).
const HOP = 80;
const HOPS = 5;
const HOP_MS = 30000;
// An errand or a walk back that failed is tried once more after
// RETRY_PAUSE_MS, while the bag holds a usual trip's HP potions (mayRetry).
const RETRY_PAUSE_MS = 2000;
const RETRY_POTIONS = LEAVE_TOWN_DEFAULT.quantity;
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
	endRest( this );
	this.watch.wanted = true;
	const here = this.client.localPosition()?.point;
	// Walked back to only when well outside: a pinned hunt of radius 111
	// walked "to the hunting area" from inside its field again and again,
	// into the guards there (sro-94, 2026-12-01).
	if (
		approach && here && distance( here, plan.center ) > plan.radius + Math.max( APPROACH_SLACK, plan.radius / 2 )
	) {
		this.lastPlan = plan;
		this.save();
		if ( noWayThere( this, plan ) ) return;
		// Taken as the walk begins: three characters chose one field in six
		// minutes, each while another was on its way there (play, 2026-12-04).
		seatHunt( this, plan.center, plan.radius, true );
		const stock = this.leaveTownStock();
		// A walk the character was walled in on: the reverse return would
		// lead straight back there.
		let walledIn = false;
		// The shopping is done once: a retry of a failed walk bought the pills
		// again (play, 2026-11-29).
		let due = stock;
		const buying = stock?.item === "cure-pill" ? "cure pills" : "potions";
		this.runTask(
			stock ? `stock up on ${buying}, then ${WALK_TASK}` : WALK_TASK,
			async () => {
				// Short of potions is no reason to stay in town: say so and go.
				if ( due ) {
					const { npc, item, quantity } = due;
					try {
						this.client.note( "task", await this.restockTrip( npc, item, quantity ) );
						due = null;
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
				if ( inTown( this.client ) ) {
					// This town serves the farm: deaths come back here.
					const set = await appointRecall( this.client, this.deps.nav, plan.center, () => this.taskAborted );
					if ( set ) this.client.note( "task", set );
					// Back to a farm the last recall left: by reverse return.
					if ( !walledIn ) await reverseToSpot( this.client, plan.center, 0, this.dangers );
				}
				const r = await this.walkToArea( plan );
				if ( this.taskAborted ) return "cancelled";
				if ( r.attacked ) {
					this.defendPending = true;
					return "attacked on the way: fighting back first";
				}
				if ( !r.reached ) {
					// No route leads off this spot: only a return scroll does
					// (Earth Ghost Canyon, play, 2026-11-29: idle until moved
					// by hand). The task's retry walks out from town.
					// A closed-off floor holds the character in town as well.
					if ( this.trappedAt( r.at, r.note ) && (r.note === SEALED_NOTE || !inTown( this.client )) ) {
						walledIn = true;
						// Before the scroll: a walk started meanwhile reads no
						// reverse return back in (reverse.ts noteTrap).
						noteTrap( this.client, r.at );
						if ( await recallToTown( this.client ) ) {
							this.client.note( "task", "Walled in: back to town by return scroll" );
						}
					}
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
		patrolSeenAt: 0,
		stall: null
	};
	void this.ensurePremium().then( () => this.ensureStock() ).then( () => readyAttackPet( this, false ) );
	// A fight on the way is no plan of its own: the plan to resume, to
	// save and to come back to stays the one it interrupted (playtest,
	// 2026-11-27: a radius-15 fight became the saved hunt, and the
	// character patrolled that empty ring after the next errand).
	this.lastPlan = returnTo ?? plan;
	if ( !returnTo ) this.hunted = plan;
	this.follow = null;
	this.save();
	if ( returnTo ) return;
	seatHunt( this, plan.center, plan.radius, true );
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

// The route service's answer for a spot nothing leads off (nav.ts), a
// closed-off floor (SEALED_NOTE) among them.
const NO_ROUTE = /^no route \((?:blocked|sealed)\)/;
// What an errand fails with while the character changes hands (client.ts),
// and how long it may take to be back.
const NOT_IN_WORLD = /^Not in the world/;
const AWAY_WAIT_MS = 60000;
// Struck on the way this hurt, the character goes to town (tooHurtToFight)
// and sets out again from HEALED_PCT, or after HEAL_WAIT_MS.
const HURT_PCT = 40;
const HEALED_PCT = 80;
const HEAL_WAIT_MS = 60000;
const HURT_TRIP_GAP_MS = 2 * 60000;
const HURT_ABOVE = 3;
const hurtTripAt = new WeakMap<Runtime, number>();
// Errands the hunt can do without: each is tried again at its next check.
const OPTIONAL_ERRANDS: ReadonlySet<string> = new Set( [ "wear stored gear", "quests" ] );
// A Magic POP draw too, asked for by the model, which hears why it failed:
// one left a sword user standing until the model noticed (playtest,
// 2026-11-30).
const DRAW = /^gacha degree /;
// A walk that ran out of time while still moving (nav.ts TIMED_OUT), and
// how often in a row it is simply walked on.
const TIMED_OUT = /time limit reached while still walking/;
const TIMED_OUT_MOST = 3;
const walkTimeouts = new WeakMap<Runtime, number>();
// A walk or patrol stuck again this near the last place one stuck is trapped.
const STUCK_FOR_GOOD = /^kept getting stuck/;
const TRAPPED_NEAR = 20;

/*
================
trappedAt

Whether a failed walk says the character cannot leave this spot: no route
from it, or stuck again where it stuck before (Ravine of Death, play,
2026-11-29: every move failed at one spot, the patrol with them). The spot
is remembered.
================
*/
export function trappedAt( this: Runtime, at: WorldPoint, note: string | undefined ): boolean {
	if ( NO_ROUTE.test( note ?? "" ) ) return true;
	if ( !STUCK_FOR_GOOD.test( note ?? "" ) ) return false;
	const before = this.stuckAt;
	this.stuckAt = at;
	return !!before && distance( before, at ) <= TRAPPED_NEAR;
}

/*
================
mayRetry

Whether a failed errand or walk back may be tried once more (owner,
2026-11-28: a town trip stuck at a gate once left the hunt stopped and the
character idle). Not without potions for the way: walking back short of
them killed characters (playtest, 2026-11-27).
================
*/
function mayRetry( rt: Runtime ): boolean {
	return !rt.taskAborted && !rt.holds.size && rt.client.inWorld() && !rt.client.isDead() &&
		potionCount( rt.client, "hp" ) >= RETRY_POTIONS;
}

/*
================
runTask

Run a long errand in the background. The hunt it interrupts resumes
afterwards, back at its centre, unless the errand itself ended it. A
failed errand with a hunt to go back to is tried once more (mayRetry), and
so is the walk back. One the hunt can do without (OPTIONAL_ERRANDS) never
leaves it waiting while the potions for the way are held: a failed fetch
of stored gear left an archer standing in town (playtest, 2026-11-29).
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
	// This errand's own record: nothing that replaces this.task takes the way
	// back with it.
	const mine = { name, startedAt: Date.now(), plan };
	this.task = mine;
	this.taskAborted = false;
	this.client.note( "task", `${name} started` );
	void (async () => {
		// away: it failed because the character was not there to act (a
		// lost link, a hold while the owner has the controls).
		let failed = false, away = false;
		// The record of the walk back, and whether it ended by saying why the
		// hunt waits.
		let back: Runtime["task"] = null, waits = false;
		// Why the last attempt failed: a walk out of time is no stuck way.
		let failWhy = "";
		for ( let attempt = 1;; attempt++ ) {
			try {
				const summary = await work();
				this.client.note( "task-done", `${name}: ${summary}` );
				failed = false;
				walkTimeouts.delete( this );
			} catch ( error ) {
				failed = true;
				const why = error instanceof Error ? error.message : String( error );
				failWhy = why;
				if ( walkTask && mine.plan ) noteNoWay( this, mine.plan, why );
				away = !this.client.inWorld() || this.holds.size > 0 || NOT_IN_WORLD.test( why );
				if ( !away ) closeNpc( this.client );
				this.client.note( "task-failed", `${name} failed: ${why}` );
			}
			if ( !failed || attempt > 1 || !mine.plan || !mayRetry( this ) ) break;
			await this.client.sleepUntil( () => this.taskAborted, RETRY_PAUSE_MS );
			if ( !mayRetry( this ) ) break;
			this.client.note( "task", `${name}: trying once more` );
		}
		if ( failed && !away && mine.plan && (OPTIONAL_ERRANDS.has( name ) || DRAW.test( name )) && mayRetry( this ) ) {
			this.client.note(
				"hunt",
				DRAW.test( name ) ?
					`${name} can wait: hunting on; sro_gacha again once the cause above is fixed` :
					`${name} can wait: hunting on, it is tried again later`
			);
			failed = false;
		}
		// Back to work after an errand that did its job. One that failed twice,
		// or short of potions (none bought, an NPC unreached), is the model's to
		// rethink:
		// walking back to the hunt without what it went for killed
		// characters (playtest, 2026-11-27). Under a hold the plan waits
		// for the release instead.
		try {
			// The errand may have moved the area it leads back to (townQuests).
			const plan = mine.plan ?? null;
			if ( this.taskAborted ) {
				// Cancelled: the character stays where the walk stopped.
			} else if ( plan && this.holds.size ) this.resumePlan = plan;
			else if ( plan && away ) {
				// Back in the world, the hunt goes on: opening the window
				// stopped it for good (play, 2026-11-29).
				this.client.note( "hunt", `${name} was interrupted: hunting again once back in the world` );
				await this.client.sleepUntil( () => this.client.inWorld() || this.taskAborted, AWAY_WAIT_MS );
				failed = false;
				if ( this.holds.size ) this.resumePlan = plan;
			} else if ( failed && plan ) {
				// A walk that failed is not tried again by resume: resume goes
				// to the area hunted before (playtest, 2026-11-28: the same
				// failing walk started again).
				const before = walkTask ? this.hunted : undefined;
				this.lastPlan = before ?? plan;
				// No way there: area moves keep away from it, sro_guide says so,
				// and the hunt takes another area at once. A ravine 206 units off
				// on the map was picked again and again, walked for ten minutes
				// each time, and a failed walk left the character idle until the
				// model looked (playtest, 2026-11-30).
				const unpinned = walkTask && !plan.stay && !plan.targets.length;
				// Out of time while still walking (a ferry's walk has its own
				// limit) is no stuck way: the walk goes on, up to TIMED_OUT_MOST
				// times in a row (playtest, 2026-11-30), to an area the model
				// chose too: a far one took several sro_hunt_start calls (sro-94,
				// 2026-11-30).
				const timedOut = walkTask && TIMED_OUT.test( failWhy ) &&
					(walkTimeouts.get( this ) ?? 0) < TIMED_OUT_MOST;
				walkTimeouts.set( this, timedOut ? (walkTimeouts.get( this ) ?? 0) + 1 : 0 );
				if ( unpinned && !timedOut ) noteTrouble( this, plan.center, "stuck" );
				this.save();
				if ( timedOut ) {
					this.client.note( "hunt", `${name}: out of time but still walking: walking on` );
					this.startHunt( plan );
				} else if ( unpinned ) {
					this.client.note(
						"hunt",
						`${name} failed: the way to ${fmtPoint( plan.center )} is kept as stuck; another area next`
					);
					this.watch.wanted = true;
					this.watch.reason = "the walk there failed";
					void this.moveOn( plan, true );
				} else {this.client.note(
						"hunt-stopped",
						before && before !== plan ?
							`${name} failed, so the hunt waits here: sro_hunt_start resume=true goes back to ${
								fmtPoint( before.center )
							}, or start another area` :
							`${name} failed, so the hunt waits here: fix it, then sro_hunt_start resume=true`
					);}
			} else if ( plan && this.defendPending ) {
				this.defendPending = false;
				// This errand is over: a trip the defence starts (a pack on the
				// way, too hurt to fight) must find no task left, or it is
				// refused and the walk goes back into the pack. One walk restarted
				// eight times in 13 s (playtest, 2026-11-30).
				if ( this.task === mine ) this.task = null;
				this.startDefence( plan );
			} else if ( plan && this.client.inWorld() && !this.client.isDead() ) {
				back = { name: "walk back to the hunting area", startedAt: Date.now() };
				this.task = back;
				await reverseToSpot( this.client, plan.center, mine.startedAt, this.dangers );
				let r = await this.walkToArea( plan );
				if ( !r.reached && !r.attacked && mayRetry( this ) ) {
					this.client.note( "task", "walk back to the hunting area: trying once more" );
					r = await this.walkToArea( plan );
				}
				if ( this.taskAborted ) return;
				if ( r.attacked ) {
					if ( this.task === back ) this.task = null;
					this.startDefence( plan );
				} else if ( r.reached ) this.startHunt( plan, false );
				else if ( !plan.stay && !plan.targets.length ) {
					// A free hunt goes on elsewhere: waiting for the model left
					// characters idle (owner: idle is a fault, 2026-11-30).
					waits = true;
					if ( this.task === back ) this.task = null;
					this.client.note(
						"hunt",
						`Could not get back to the hunting area: stopped at (${r.at.x.toFixed( 0 )}, ${
							r.at.y.toFixed( 0 )
						}): another area next`
					);
					this.watch.wanted = true;
					this.watch.reason = "the walk back failed";
					void this.moveOn( plan, true );
				} else {
					waits = true;
					this.client.note(
						"hunt-stopped",
						`Could not get back to the hunting area: stopped at (${r.at.x.toFixed( 0 )}, ${
							r.at.y.toFixed( 0 )
						})${r.note ? ` (${r.note})` : ""}`
					);
				}
			}
		} catch ( error ) {
			// The way back can be cut by a hold or a lost connection.
			waits = true;
			if ( plan && this.holds.size ) this.resumePlan ??= plan;
			this.client.note(
				"hunt-stopped",
				`Could not get back to the hunting area: ${error instanceof Error ? error.message : String( error )}`
			);
		} finally {
			if ( this.task === mine || this.task === back ) this.task = null;
		}
		// A hunt this errand interrupted, that nothing took up and nothing
		// explains, is taken up again at once: one stood idle a minute after
		// the Fire Shield was raised, with no word why (play, 2026-11-29).
		const lost = !failed && !waits && !this.taskAborted && !this.task && !this.hunt && !this.holds.size &&
			!this.defendPending && this.client.inWorld() && !this.client.isDead();
		// The area the errand's own search chose (moveOn afterTask).
		const after = this.watch.after;
		this.watch.after = undefined;
		if ( lost && (mine.plan || after) ) {
			if ( mine.plan ) this.client.note( "hunt", `Nothing took the hunt up again after ${name}: starting it` );
			this.startHunt( after ?? mine.plan! );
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
	let best = Infinity, hopped = false;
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
	// A long walk is ridden (mount.ts); the hunt gets off to fight.
	// Refused after a fight, or lost to a monster, the mount is asked again on
	// the way: 1,056 units were walked for a fight 10 s before them, and 600
	// after a giant killed one (playtest, 2026-12-03).
	let rideAt = 0;
	const mountDue = () =>
		RIDING && !mountOf( c ) && Date.now() >= rideAt && distance( where(), plan.center ) >= RIDE_MIN_WALK;
	for ( let walk = 0;; walk++ ) {
		if ( mountDue() && !this.taskAborted ) {
			const foot = await ride( c, distance( where(), plan.center ), this.mallUsable() );
			if ( foot && !rideAt ) c.note( "task", `Walking, not riding: ${foot}` );
			rideAt = Date.now() + RIDE_AGAIN_MS;
		}
		const r = await walkTo(
			c,
			this.deps.nav,
			plan.center,
			TRIP_TIMEOUT_MS,
			() => this.taskAborted || inside() || this.walkThreat() || mountDue()
		);
		const left = distance( r.at, plan.center );
		if ( left <= plan.radius + APPROACH_SLACK ) return { reached: true, attacked: false, at: r.at };
		if ( !this.taskAborted && !c.isDead() && this.walkThreat() ) {
			return { reached: false, attacked: true, at: r.at };
		}
		if ( mountDue() && !r.blocked && !this.taskAborted && !c.isDead() ) {
			walk--;
			continue;
		}
		if ( !hopped && !this.taskAborted && !c.isDead() && (r.blocked || left > best - AREA_WALK_PROGRESS) ) {
			hopped = true;
			if ( await this.hopToward( plan.center ) ) continue;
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
hopToward

Short walks toward goal, one after another while each arrives. True when
the character got nearer by them.
================
*/
export async function hopToward( this: Runtime, goal: WorldPoint ): Promise<boolean> {
	const c = this.client, from = c.localPosition()?.point;
	if ( !from || distance( from, goal ) <= HOP ) return false;
	c.note( "task", `The long way got nowhere: going toward ${fmtPoint( goal )} in short walks` );
	for ( let hop = 0; hop < HOPS && !this.taskAborted && !c.isDead() && !this.walkThreat(); hop++ ) {
		const at = c.localPosition()?.point;
		if ( !at ) break;
		const share = Math.min( 1, HOP / Math.max( distance( at, goal ), 1 ) );
		const next = { x: at.x + (goal.x - at.x) * share, y: at.y + (goal.y - at.y) * share };
		const r = await walkTo( c, this.deps.nav, next, HOP_MS, () => this.taskAborted || this.walkThreat() );
		if ( !r.arrived ) break;
	}
	const now = c.localPosition()?.point;
	return !!now && distance( now, goal ) < distance( from, goal ) - HOP / 2;
}

/*
================
underAttack

HP fell within HIT_RECENT_MS and a live monster that can be fought stands
within DEFEND_RADIUS. One left for a wall (walledUntil) does not count: a
walk past monsters behind a ledge stopped for them every second and never
moved, while potions ran down (play, 2026-11-29).
================
*/
export function underAttack( this: Runtime ): boolean {
	const now = Date.now();
	if ( now - this.hitAt > HIT_RECENT_MS ) return false;
	const here = this.client.localPosition()?.point;
	return !!here &&
		this.client.tracked().some( e =>
			e.kind === "monster" && e.hp !== 0 && distance( e.pos, here ) <= DEFEND_RADIUS &&
			(this.walledUntil.get( e.gid ) ?? 0) <= now
		);
}

/*
================
walkThreat

Whether an attack stops a walk to the hunting area: always with HP under
WALK_FIGHT_HP, falling fast (fallingFast) or for a monster that follows the
walk (chasedBy), else only for an attacker above the character's level or
ranked. Stopping for every weak monster made a short walk take minutes
(playtest, 2026-11-28); stopping for tigers a few levels under stopped
one walk some eight times, 9 minutes barely moving (playtest,
2026-11-30).
================
*/
export function walkThreat( this: Runtime ): boolean {
	// Both take a sample on every call, struck or not.
	const now = Date.now(), chased = chasedBy( this, now ), fast = fallingFast( this, now );
	if ( chased && now - this.hitAt <= HIT_RECENT_MS ) return true;
	if ( !this.underAttack() ) return false;
	const c = this.client, me = c.localVitals(), level = c.gameplay?.progression?.level;
	if ( fast || !level || !me?.maxHp || (me.hp ?? me.maxHp) / me.maxHp < WALK_FIGHT_HP ) return true;
	// Who struck: open casts, strikes lately or chasing, else the monsters near
	// (strikingNow). Stopped whenever no cast was open, a level-25 archer's walk
	// stopped 21 times for tigers eleven levels under it, HP never under 72%
	// (sro-62, 2026-12-01).
	const here = c.localPosition()?.point;
	if ( !here ) return true;
	const striking = strikingNow( this, here, now );
	return c.tracked().some( e => striking.has( e.gid ) && (!!e.rank || (e.level ?? level + 1) > level) );
}

/*
================
chasedBy

Whether a live monster within CHASE_RADIUS has struck the character for
CHASE_MS, its hits no more than CHASE_GAP_MS apart. Each call notes the
monsters striking now (attackers) and forgets those gone quiet. One of no
rank PACK_UNDER levels or more under the character is walked away from
while HP holds at PACK_HURT_PCT: a level-39 glaive stopped 24 times in 14
minutes for monsters nine levels under it, along 650 units of a valley
(sro-62, 2026-12-01). Lower HP, HP falling fast or WALK_FIGHT_HP still
stop the walk (walkThreat).
================
*/
function chasedBy( rt: Runtime, now: number ): boolean {
	const seen = chases.get( rt ) ?? new Map<number, { first: number; last: number; }>();
	chases.set( rt, seen );
	for ( const [gid, s] of seen ) if ( now - s.last > CHASE_GAP_MS ) seen.delete( gid );
	for ( const gid of rt.attackers() ) {
		const s = seen.get( gid );
		if ( s ) s.last = now;
		else seen.set( gid, { first: now, last: now } );
	}
	const here = rt.client.localPosition()?.point, level = rt.client.gameplay?.progression?.level;
	const outrun = ( e: TrackedEntity ) =>
		!e.rank && !!level && e.level !== undefined && e.level <= level - PACK_UNDER &&
		hpPercent( rt ) >= PACK_HURT_PCT;
	return !!here && rt.client.tracked().some( e => {
		const s = seen.get( e.gid );
		return !!s && now - s.first >= CHASE_MS && e.kind === "monster" && e.hp !== 0 &&
			distance( e.pos, here ) <= CHASE_RADIUS && (rt.walledUntil.get( e.gid ) ?? 0) <= now && !outrun( e );
	} );
}

/*
================
tooHurtToFight

Struck on the way with HP under HURT_PCT and a return scroll held: back to
town to heal, then on to the plan, instead of a fight there. An archer
walked, defended and walked again under a quarter of its HP for half a
minute and died; no retreat watches a walk (playtest, 2026-11-30). True
when the trip to town began.

The place is noted as fled: healed in four seconds, a level-39 archer read
the reverse return back among the same level-46 monsters and died ten
seconds later (play, 2026-12-03). Struck by monsters HURT_ABOVE levels over
it or ranked ones, the hunt goes to another area, unless the plan is pinned.
================
*/
function tooHurtToFight( rt: Runtime, plan: HuntPlan, here: WorldPoint ): boolean {
	const me = rt.client.localVitals();
	if ( !me?.maxHp || me.hp === undefined || me.hp * 100 >= me.maxHp * HURT_PCT || inTown( rt.client ) ) {
		return false;
	}
	// Once in a while only: a scroll that does not take must not stop the
	// character defending itself.
	if ( !holdsReturnScroll( rt.client ) || Date.now() - (hurtTripAt.get( rt ) ?? -Infinity) < HURT_TRIP_GAP_MS ) {
		return false;
	}
	hurtTripAt.set( rt, Date.now() );
	const level = rt.client.gameplay?.progression?.level ?? 0, striking = strikingNow( rt, here, Date.now() );
	const away = !plan.stay && !plan.targets.length &&
		rt.client.tracked().some( e => striking.has( e.gid ) && (!!e.rank || (e.level ?? 0) >= level + HURT_ABOVE) );
	noteFled( rt, here );
	rt.client.note(
		"hunt",
		`Attacked on the way under ${HURT_PCT}% HP: back to town to heal first${
			away ? ", then another area: strong monsters hold this way" : ""
		}`
	);
	if ( away ) {
		noteTrouble( rt, here, "pack" );
		rt.watch.wanted = true;
		rt.watch.reason = "monsters on the way";
	}
	return rt.runTask(
		"back to town: too hurt to fight on the way",
		async () => {
			if ( !await recallToTown( rt.client ) ) return "the return scroll did not take: going on";
			await rt.client.sleepUntil( () => {
				const now = rt.client.localVitals();
				return rt.taskAborted || !!now?.maxHp && (now.hp ?? 0) * 100 >= now.maxHp * HEALED_PCT;
			}, HEAL_WAIT_MS );
			// Its search starts the hunt once this errand ends.
			if ( away ) void rt.moveOn( plan, true, true );
			return away ? "in town and healed; another area next" : "in town and healed";
		},
		!away,
		away ? undefined : plan
	);
}

/*
================
packOnTheWay

Struck PACK_DEFENCES times about one spot on the way to the plan's area:
the route runs through a pack, and each walk on after a fight went back
into it, six times in two minutes until an archer died there (playtest,
2026-11-30). The spot is shared as a risky one (runtime-escape.ts
areaCaution), the character goes to town by return scroll when hurt and
holding one, and the hunt moves to another area. True when it took over.
================
*/
function hpPercent( rt: Runtime ): number {
	const me = rt.client.localVitals();
	return me?.maxHp ? ((me.hp ?? me.maxHp) / me.maxHp) * 100 : 100;
}

/*
================
fieldOnTheWay

Monsters the plan would hunt anyway (none ranked, of the levels the build
farms, of its targets when it names any) striking a character still unhurt
on the way: a field, not a wall. A pinned plan's centre moves there too. PACK_DEFENCES such
fights on one walk to one area within FIELD_WINDOW_MS, wherever along it,
and the hunt stays where it stands: a level-38 glaive was stopped 25 times
in 15 minutes along one way and around a dock, never three at one spot,
and hunted once in 20 minutes (playtest, 2026-12-01). True when it took
over; such a fight is never counted toward a pack.
================
*/
function fieldOnTheWay(
	rt: Runtime,
	plan: HuntPlan,
	here: WorldPoint,
	now: number,
	level: number,
	striking: ReadonlySet<number>
): boolean {
	// The monsters the plan would hunt anyway: of its named targets when it
	// names any, and of the levels the build farms (a full INT farms down to
	// FIELD_INT_BELOW under). A pinned INT archer walked 45 minutes through
	// its own plan's species, 7 levels under it (sro-94, 2026-12-01).
	const foes = rt.client.tracked().filter( e => striking.has( e.gid ) );
	const below = savedBuild( rt.deps.store, rt.deps.character )?.stats === "int" ? FIELD_INT_BELOW : PACK_FIELD_LEVELS;
	const want = plan.targets.map( t => t.toLowerCase() );
	const hunted = ( e: TrackedEntity ) =>
		!e.rank && e.level !== undefined && e.level <= level + PACK_FIELD_LEVELS && e.level >= level - below &&
		(!want.length || want.some( w => e.search.includes( w ) ));
	const field = foes.length > 0 && hpPercent( rt ) >= PACK_HURT_PCT && foes.every( hunted );
	if ( !field || inTown( rt.client ) ) return false;
	const fights = (fieldFights.get( rt ) ?? []).filter( f =>
		now - f.at < FIELD_WINDOW_MS && distance( f.to, plan.center ) < 1
	);
	fights.push( { at: now, to: plan.center } );
	fieldFights.set( rt, fights );
	if ( fights.length < PACK_DEFENCES ) return false;
	fieldFights.delete( rt );
	defencesOf.delete( rt );
	rt.client.note(
		"hunt",
		`Monsters of your level struck ${fights.length} times on the way to ${
			fmtPoint( plan.center )
		}: hunting here, around ${fmtPoint( here )}, instead`
	);
	rt.startHunt( { ...plan, center: here } );
	return true;
}

/*
================
strikingNow

The monsters behind a fight on the way: open casts at the character, those
struck lately or chasing the walk, else the live monsters the fight will take
on. The hit that stops a walk may be over by then (attackers holds open casts
only), and a walk stops on lost HP with no attacker known: four fights with
Tuyết Yêu in two minutes read no foes, and a field the plan would hunt never
counted (sro-62, 2026-12-01).
================
*/
function strikingNow( rt: Runtime, here: WorldPoint, now: number ): Set<number> {
	const chasing = [ ...(chases.get( rt ) ?? []) ].filter( ( [, s] ) => now - s.last <= CHASE_GAP_MS );
	const struck = new Set( [ ...rt.attackers(), ...struckLately( rt, now ), ...chasing.map( ( [gid] ) => gid ) ] );
	if ( struck.size ) return struck;
	return new Set(
		rt.client.tracked().filter( e =>
			e.kind === "monster" && e.hp !== 0 && distance( e.pos, here ) <= DEFEND_RADIUS
		)
			.map( e => e.gid )
	);
}

// A hunt somebody orders begins its way anew: the fights before it, on another
// way, counted against it and dropped the order (play, 2026-12-03).
export function newWay( rt: Runtime ) {
	forgetNoWay( rt );
	defencesOf.delete( rt );
	fieldFights.delete( rt );
}

function packOnTheWay( rt: Runtime, plan: HuntPlan, here: WorldPoint ): boolean {
	const now = Date.now(), level = rt.client.gameplay?.progression?.level ?? 0;
	const striking = strikingNow( rt, here, now );
	if ( fieldOnTheWay( rt, plan, here, now, level, striking ) ) return true;
	const strong = rt.client.tracked().some( e =>
		striking.has( e.gid ) && (!!e.rank || (e.level ?? level) >= level - WALL_UNDER)
	);
	if ( !strong && hpPercent( rt ) >= PACK_HURT_PCT ) return false;
	const near = (defencesOf.get( rt ) ?? []).filter( d =>
		now - d.at < PACK_WINDOW_MS && distance( d.where, here ) <= PACK_SPAN
	);
	if ( near.length && now - near.at( -1 )!.at < PACK_APART_MS ) return false;
	near.push( { at: now, where: here } );
	defencesOf.set( rt, near );
	if ( near.length < PACK_DEFENCES || plan.stay || plan.targets.length || inTown( rt.client ) ) return false;
	defencesOf.delete( rt );
	noteTrouble( rt, here, "pack" );
	rt.client.note(
		"hunt",
		`Attacked ${near.length} times around ${fmtPoint( here )} on the way to ${
			fmtPoint( plan.center )
		}: monsters hold the way, so the hunt goes to another area`
	);
	rt.watch.wanted = true;
	rt.watch.reason = "monsters on the way";
	return rt.runTask(
		"away from monsters on the way",
		async () => {
			const hurt = hpPercent( rt ) < PACK_HURT_PCT;
			const back = hurt && holdsReturnScroll( rt.client ) && await recallToTown( rt.client );
			// Its search starts the hunt once this errand ends.
			void rt.moveOn( plan, true, true );
			return back ?
				"back in town by return scroll; another area next" :
				hurt ?
				"no return scroll: another area next" :
				"another area next, from here";
		},
		false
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
export function startDefence( this: Runtime, plan: HuntPlan ) {
	const here = this.client.localPosition()?.point;
	if ( !here || this.client.isDead() ) return;
	if ( packOnTheWay( this, plan, here ) || tooHurtToFight( this, plan, here ) ) return;
	this.client.note( "hunt", "Attacked on the way: fighting back, then walking on" );
	this.startHunt( defenceHunt( plan, here ), false, plan );
}

// The hunt for a moment of whatever is around here.
export function defenceHunt( plan: HuntPlan, here: WorldPoint ): HuntPlan {
	return {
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
	};
}
