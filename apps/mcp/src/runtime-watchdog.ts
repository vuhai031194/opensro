/*
===========================================================================

runtime-watchdog.ts - a character that should be hunting never just stands

A stuck patrol, an escape, a second death, an empty purse or a failed
errand each stopped the hunt and left the character where it was until the
model looked; once for over four hours (owner, 2026-11-28: standing
without attacking or walking is a fault). While a hunt is wanted the
runtime checks that something changes: it starts the hunt again (in
another area when the last one threw the character out), gives up an
errand that changes nothing, and leaves an area that pays nothing. Only a
deliberate stop (sro_hunt_stop, a rule, a time or level limit) ends the
wish; the model's own walk is given longer.

===========================================================================
*/
import { inTown, placePoints, walkOrigin } from "./actions";
import { betterArea } from "./areas";
import { fightsGiants } from "./builds";
import { distance, type WorldPoint } from "./geo";
import { savedBuild } from "./growth";
import { npcOpen } from "./nav";
import { paidMore } from "./runtime-farm";
import { restDefence } from "./runtime-rest";
import { type HuntState, WALK_TASK, WALKED_REASON } from "./runtime-shared";
import { spotText } from "./spots";
import type { HuntPlan, Runtime } from "./runtime";
import { loadAtlas } from "./tools-guide";
import { traveller } from "./travel";

// This long with nothing changing is acted on: with no hunt, task or follow,
// and after the model walked the character somewhere itself.
const IDLE_ACT_MS = 60000;
const WALKED_ACT_MS = 5 * 60000;
// A character in the world with no hunt ever started, or none stopped on
// purpose, hunts on its own after this long (autoStart).
const AUTO_START_MS = 3 * 60000;
// How far around the hunt looks while the next area is searched.
const MEANWHILE_RADIUS = 60;
// sro_hunt_start's defaults, for a hunt the runtime starts itself.
const AUTO_RADIUS = 80;
const AUTO_LOOT_RADIUS = 25;
const AUTO_LEVELS_ABOVE = 3;
// After an escape the next area is chosen at once: the saved one is where the
// strong attacker waits.
const ESCAPED_ACT_MS = 5000;
const ESCAPED_REASON = /^escaping /;
// A restart that did not help is tried again later each time, up to this.
const BACKOFF_MAX_MS = 10 * 60000;
// The restarts in a row after which the model is told.
const TRIES_BEFORE_ALERT = 3;
// An errand that changes nothing for this long is given up; a hunt that
// neither kills nor gains for this long leaves its area.
const TASK_STALL_MS = 3 * 60000;
const HUNT_STALL_MS = 4 * 60000;
// A character that stays within this of where it was is going nowhere: a walk
// that jittered a few units for four minutes read as moving (play,
// 2026-11-29).
const ROAM = 30;
// A death sends the character to monsters this many levels easier, for
// each death in the window after the first (runtime-reflex.ts).
const EASIER_LEVELS = 2;
// Stops somebody asked for: the hunt is no longer wanted.
const REST_REASONS = /^(asked to stop|time limit|reached level|rule )/;
// Stops that say the area itself threw the character out.
const DIED_REASON = /^character died|^Died /;
const AWAY_REASON = /getting stuck|^escaping |^character died|^Died /;

export interface Watch {
	// A hunt was started and nobody asked for it to end.
	wanted: boolean;
	// Why the last hunt stopped.
	reason: string;
	// What the character showed at its last change, where it was, and when.
	pulse: string;
	at: { x: number; y: number; } | null;
	since: number;
	// The kills and EXP at the hunt's last gain, and when.
	gain: string;
	gainAt: number;
	// Restarts in a row that brought no gain.
	tries: number;
	moving: boolean;
	// The area an errand's search chose while the errand still ran: its
	// hunt starts when the errand ends (runtime-walk.ts runTask).
	after?: HuntPlan;
}

export function newWatch(): Watch {
	return { wanted: false, reason: "", pulse: "", at: null, since: 0, gain: "", gainAt: 0, tries: 0, moving: false };
}

/*
================
noteStop

Every stop says why (runtime stopHunt): whether the hunt is still wanted.
================
*/
export function noteStop( w: Watch, reason: string ) {
	w.reason = reason;
	if ( REST_REASONS.test( reason ) ) w.wanted = false;
	w.since = 0;
}

/*
================
pulseOf

What changes while the character gets anything done: what it has killed
and gained, its gold and its bag. Where it is counts apart (ROAM).
================
*/
function pulseOf( rt: Runtime ): string {
	const c = rt.client, p = c.gameplay?.progression;
	const bag = (c.gameplay?.inventory ?? []).reduce( ( sum, i ) => sum + i.quantity + i.slot, 0 );
	return `${c.kills}|${c.expGained}|${p?.gold ?? ""}|${bag}`;
}

// The errand the watch saw last.
const watchedTask = new WeakMap<Runtime, Runtime["task"]>();

// The plan whose next area is looked for, and the hunt that fills the wait.
const searched = new WeakMap<Runtime, HuntPlan>();
const meanwhile = new WeakMap<Runtime, HuntState>();

/*
================
huntMeanwhile

While the next area is looked for, the character in the field hunts where it
stands: one stood two minutes among monsters beating its pet, the search still
at work (play, 2026-12-03; owner: idle is a fault). Not where it just died. True
when that hunt began; moveOn ends it with the area found.
================
*/
function huntMeanwhile( rt: Runtime ): boolean {
	const here = rt.client.localPosition()?.point, plan = searched.get( rt ), kept = rt.lastPlan;
	if (
		!here || !plan || DIED_REASON.test( rt.watch.reason ) || rt.hunt || rt.task || rt.recovery || rt.held() ||
		rt.client.isDead() || inTown( rt.client )
	) return false;
	rt.startHunt( { ...plan, center: here, radius: MEANWHILE_RADIUS, targets: [], stay: true } );
	if ( !rt.hunt ) return false;
	meanwhile.set( rt, rt.hunt );
	// The plan to resume, and to save, stays the one the search is for.
	rt.lastPlan = kept;
	rt.save();
	return true;
}

/*
================
watchdogTick

True when it took the character (an errand given up, a hunt moved or
started again).
================
*/
export function watchdogTick( this: Runtime, now: number ): boolean {
	if ( restDefence( this, now ) ) return true;
	const w = this.watch, c = this.client;
	const pulse = pulseOf( this ), here = c.localPosition()?.point;
	const roamed = !!here && (!w.at || Math.hypot( here.x - w.at.x, here.y - w.at.y ) > ROAM);
	if ( pulse !== w.pulse || roamed || !w.since ) {
		w.pulse = pulse;
		w.at = here ? { x: here.x, y: here.y } : null;
		w.since = now;
	}
	// An errand's time is its own: one begun after minutes of standing was given
	// up the same second (play, 2026-12-03).
	if ( this.task !== watchedTask.get( this ) ) {
		watchedTask.set( this, this.task );
		if ( this.task ) w.since = now;
	}
	const gain = `${c.kills}|${c.expGained}`;
	const gained = gain !== w.gain;
	if ( gained || !this.hunt ) {
		if ( gained && w.gain && this.hunt ) w.tries = 0;
		w.gain = gain;
		w.gainAt = now;
	}
	if ( autoStart( this, now ) ) return true;
	if ( w.moving && w.wanted && huntMeanwhile( this ) ) return true;
	if ( !w.wanted || w.moving || this.recovery || this.follow || this.held() || waitingForPartner( this, now ) ) {
		return false;
	}
	// A shop open with no errand: somebody is trading, for a while. A shop
	// left flagged open after a sale silenced the watch through a walk that
	// paced a corner for 17 minutes (play, 2026-11-29).
	if ( npcOpen( c ) && !this.task && now - w.since < WALKED_ACT_MS ) return false;
	if ( this.task ) {
		if ( now - w.since < TASK_STALL_MS || this.taskAborted ) return false;
		w.since = now;
		c.note( "stuck", `${this.task.name} changed nothing for ${TASK_STALL_MS / 60000} minutes: giving it up` );
		// A walk to the area that goes nowhere is not walked again: another
		// area next (Donwhang west of the oasis, play, 2026-11-29).
		if ( this.task.name.endsWith( WALK_TASK ) && this.task.plan ) {
			this.stuckCentres.push( this.task.plan.center );
			w.reason = "the walk keeps getting stuck";
		}
		this.cancelTask( "no progress" );
		return true;
	}
	const h = this.hunt;
	if ( h ) return this.stalledHunt( h, now );
	const wait = WALKED_REASON.test( w.reason ) ?
		WALKED_ACT_MS :
		ESCAPED_REASON.test( w.reason ) ?
		ESCAPED_ACT_MS :
		IDLE_ACT_MS;
	const backoff = Math.max( wait, Math.min( BACKOFF_MAX_MS, wait * 2 ** w.tries ) );
	const plan = this.lastPlan;
	if ( !plan || now - w.since < backoff ) return false;
	w.tries++;
	w.since = now;
	c.note(
		"hunt",
		`Standing idle${w.reason ? ` since: ${w.reason}` : ""}. Hunting again (sro_hunt_stop to rest)${
			w.tries >= TRIES_BEFORE_ALERT ? `; ${w.tries} restarts without a kill, this needs your attention` : ""
		}`
	);
	if ( AWAY_REASON.test( w.reason ) ) void this.moveOn( plan );
	else this.startHunt( plan );
	return true;
}

/*
================
stalledHunt

A hunt with no kill and no EXP for HUNT_STALL_MS leaves its area, unless
the plan pins it there or the character is resting.
================
*/
export function stalledHunt( this: Runtime, h: HuntState, now: number ): boolean {
	const w = this.watch;
	if ( h.resting || h.returnTo || h.plan.stay || h.plan.targets.length || now - w.gainAt < HUNT_STALL_MS ) {
		return false;
	}
	w.gainAt = now;
	this.client.note(
		"stuck",
		`No kill for ${HUNT_STALL_MS / 60000} minutes: leaving the area around (${h.plan.center.x.toFixed( 0 )}, ${
			h.plan.center.y.toFixed( 0 )
		})`
	);
	void this.leaveStuckArea( h );
	return true;
}

/*
================
autoStart

A character in the world that no one set hunting, nor stopped on purpose,
starts after AUTO_START_MS idle: the best area for its level a walk
reaches (moveOn). Players' own AIs stood idle 38 of 42 minutes, the model
having ended its turn (telemetry, 2026-11-30); the owner wants every
character to train on with no model at all.
================
*/
function autoStart( rt: Runtime, now: number ): boolean {
	const w = rt.watch, c = rt.client, here = c.localPosition()?.point;
	if (
		w.wanted || REST_REASONS.test( w.reason ) || rt.hunting() || rt.task || w.moving || rt.recovery || rt.follow ||
		rt.held() || waitingForPartner( rt, now ) || !here || !c.inWorld() || c.isDead() ||
		now - w.since < AUTO_START_MS
	) return false;
	w.since = now;
	w.wanted = true;
	w.reason = "started on its own";
	c.note(
		"hunt",
		`Idle for ${
			AUTO_START_MS / 60000
		} minutes with no plan: hunting the best area for the level on its own (sro_hunt_stop to rest)`
	);
	void rt.moveOn( rt.lastPlan ?? autoPlan( rt, here ), true );
	return true;
}

// A partner allowed (sro_party allow) is not in the party yet: the model
// set the meeting, and the idle restart walked one off it (playtest,
// 2026-11-30). Waited for PARTNER_WAIT_MS of idle at most: a partner may
// have left the game.
const PARTNER_WAIT_MS = 10 * 60000;

function waitingForPartner( rt: Runtime, now: number ): boolean {
	const c = rt.client, members = c.gameplay?.social?.members ?? [];
	return now - rt.watch.since < PARTNER_WAIT_MS &&
		[ ...(c.partners ?? []) ].some( name => !members.some( m => m.name?.toLowerCase() === name ) );
}

// The plan sro_hunt_start makes with no arguments, centred at here.
export function autoPlan( rt: Runtime, here: WorldPoint ): HuntPlan {
	return {
		targets: [],
		avoid: [],
		radius: AUTO_RADIUS,
		center: here,
		skills: [],
		buffs: [],
		loot: true,
		lootRadius: AUTO_LOOT_RADIUS,
		maxLevelAbove: AUTO_LEVELS_ABOVE,
		ranks: fightsGiants( savedBuild( rt.deps.store, rt.deps.character ) ) ?
			[ "champion", "giant", "party giant" ] :
			[ "champion" ],
		avoidContested: true,
		stay: false
	};
}

/*
================
idleSummary

What a runtime with no hunt is doing, for the status: an area search
read "idle", and the model resumed the area just left, into the pack
that held its way (playtest, 2026-11-30).
================
*/
export function idleSummary( rt: Runtime ): string {
	if ( rt.follow ) return `following ${rt.follow.name}`;
	return rt.watch.moving ? "choosing the next area (the hunt starts by itself)" : "idle";
}

/*
================
moveOn

Start the hunt again somewhere else a walk reaches, after a death a field of its
own that paid, else an easier one;
the old plan when no other area is found or the atlas cannot be read. One
that must move (mustMove: the old area killed twice) and finds nothing
easier looks once more at its own level with every trouble spot only
lowering a field's score; with still nothing, it goes back rather than
wait: two characters stood in town after a death (playtest, 2026-11-30;
owner: idle is a fault).
================
*/
// afterTask: asked from inside an errand, the hunt starts once it ends.
export async function moveOn( this: Runtime, plan: HuntPlan, mustMove = false, afterTask = false ): Promise<void> {
	const w = this.watch, level = this.client.gameplay?.progression?.level;
	w.moving = true;
	searched.set( this, plan );
	let next = plan;
	try {
		const origin = walkOrigin( this.client, this.home );
		if ( level && origin && !plan.stay && !plan.targets.length ) {
			this.stuckCentres.push( plan.center );
			const atlas = await loadAtlas( this.client ), caution = this.areaCaution();
			const walks = this.journeys.lengthFor( () => traveller( this.client ) );
			const known = DIED_REASON.test( w.reason ) ?
				paidMore( this, plan.center, level, 0, { safe: true } ) :
				undefined;
			const window = this.farmWindowNow( level );
			// The window of a beaten character is already the easier one.
			const down = DIED_REASON.test( w.reason ) && !window.beaten ?
				EASIER_LEVELS * Math.max( 1, this.deathTimes.length - 1 ) :
				0;
			const query = {
				level: Math.max( 1, level - down ),
				origin,
				current: plan.center,
				supply: placePoints( "Herbalist" ),
				...caution,
				window,
				// The character stands, or fights where it stands, until the answer.
				quick: true
			};
			let found = known ? undefined : await betterArea( atlas, query, walks );
			if ( !found && !known && mustMove ) {
				found = await betterArea( atlas, {
					...query,
					level,
					window: window.beaten ? window : undefined,
					avoid: [],
					fled: [],
					shun: new Set<number>(),
					risky: [ ...caution.risky, ...caution.avoid, ...caution.fled ]
				}, walks );
			}
			if ( known ) {
				this.client.note( "hunt", `Back to a spot of yours that paid, ${spotText( known )}` );
				next = { ...plan, center: { x: known.x, y: known.y, dungeon: false }, radius: known.radius };
			} else if ( found && distance( found.area.center, plan.center ) > 0 ) {
				next = { ...plan, center: found.area.center, radius: found.area.radius };
			}
		}
	} catch ( error ) {
		this.client.note( "hunt", `Area check: ${error instanceof Error ? error.message : String( error )}` );
	} finally {
		w.moving = false;
		const waiting = meanwhile.get( this );
		meanwhile.delete( this );
		// The errand that asked for the search (packOnTheWay) still runs:
		// it starts the hunt as it ends, not never.
		if ( afterTask && this.task && !this.hunt && w.wanted ) w.after = next;
		// The search takes a while: the model may have acted meanwhile.
		if ( w.wanted && (!this.hunt || this.hunt === waiting) && !this.task && !this.held() ) {
			if ( mustMove && next === plan ) {
				this.client.note(
					"hunt",
					"No other area was found within reach: back to the last one (sro_hunt_start names another)"
				);
			}
			this.startHunt( next );
		}
	}
}
