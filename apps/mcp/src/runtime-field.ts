/*
===========================================================================

runtime-field.ts - where the hunt stands: quest errands, widening, area moves, farm spots, patrol

Part of the runtime (runtime.ts), split by responsibility: each function
runs with the Runtime as its this, and the class binds it by name, so the
runtime's state stays in one place.

===========================================================================
*/
import { savedBuild } from "./growth";
import { INT_SPAN, type IntFarm, intWindow, judgeKills, newIntFarm } from "./int-farm";
import { inTown, placePoints, recallToTown, walkOrigin } from "./actions";
import { areaLevel, betterArea } from "./areas";
import type { HeadlessClient } from "./client";
import { farmWindow, type FarmWindow, PLAIN_WINDOW } from "./farm";
import { traveller, viaText } from "./travel";
import { fmtPoint } from "./context";
import { loadAtlas } from "./tools-guide";
import { distance, fromWorld, type WorldPoint } from "./geo";
import { autoQuests, questHunt, questMayMove } from "./quest-duty";
import { walkTo } from "./nav";
import { recordSpot, SPOT_MONSTERS_BELOW, spotRate, spotsFor, spotText } from "./spots";
import { noteTrouble, seatHunt } from "./runtime-escape";
import { TICK_MS, TRIP_TIMEOUT_MS, workingPlan } from "./runtime-shared";
import type { HuntPlan } from "./runtime";
import type { HuntState, FarmCounters, AreaSample } from "./runtime-shared";
import type { Runtime } from "./runtime";

// The server shows a character only the monsters in its neighbouring
// interest blocks, which can be as little as ~60 units in some
// directions. A hunt that sees nothing patrols its area to find more.
const PATROL_IDLE_MS = 1000;
const PATROL_POINTS = 6;
const PATROL_RING = 0.7;
const PATROL_REACHED = 4;
// One click carries the mover at most 25 units (see nav.ts).
const PATROL_STEP = 22;
// A ring point not approached for this long is skipped (a wall, a cliff).
const PATROL_STUCK_MS = 6000;
// A patrol that has not moved PATROL_MOVED in PATROL_FROZEN_MS is frozen
// (patrolFrozen): it walks the route back to the area's centre, and a
// second freeze at one centre within PATROL_REFREEZE_MS moves the hunt to
// another area (leaveStuckArea) (playtest, 2026-11-27: "patrolling" for three
// minutes on one spot, with no event, until the model moved the centre;
// owner, 2026-11-28: standing idle is to be handled at once).
// A gap of PATROL_GAP_MS between patrol ticks (a pickup, a buff) starts
// the measure again.
const PATROL_MOVED = 5;
const PATROL_FROZEN_MS = 8000;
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
// A field found thin is left sooner after the last move than that.
const THIN_MOVE_GAP_MS = 5 * 60000;
// A pinned hunt stuck in its patrol shifts its centre by this share of its
// radius, at least this far.
const SHIFT_SHARE = 0.35;
const SHIFT_LEAST = 30;
// Levels gained since the last move shorten that gap: at a high EXP rate a
// character outgrows an area in minutes.
const LEVELS_PER_MOVE = 3;
// Give-ups without damage that mean the ground itself blocks the shots.
const NO_DAMAGE_LEAVE = 3;
const NO_DAMAGE_WINDOW_MS = 5 * 60000;
const NO_DAMAGE_SPAN = 150;
const noDamage = new WeakMap<Runtime, { readonly where: WorldPoint; readonly at: number; }[]>();
// A hunt told to stay is spoken of from this many levels over its monsters,
// and a resumed one lets go of stay only from STAY_DROPPED_BEHIND: a player's
// own stay at a paying field is kept through the first of those levels.
const STAY_OUTGROWN = 6;
const STAY_DROPPED_BEHIND = 10;
// An outgrown field is kept while it still pays PAYS_SHARE of the best rate
// known and its monsters are under FAR_OUTGROWN levels below.
const PAYS_SHARE = 0.9;
const FAR_OUTGROWN = 6;
// Spots measured within this many levels are compared with the field now.
const PAYS_LEVEL_BAND = 3;
// A field with this many kills a minute is not thin, however it was judged.
const BUSY_KILLS = 10;
const LEVELLED_MOVE_GAP_MS = 2 * 60000;
// A fading area (fadedArea): the rate over this many one-minute samples,
// under this share of the best; centres this close are one area.
const RATE_SAMPLES = 5;
const FADED_SHARE = 0.45;
const SAME_AREA = 40;
// A walk from the field this many times the walk from town goes by town.
const DETOUR_WORTH_RECALL = 1.5;
const QUEST_CHECK_MS = 60000;

// The walk an outgrown field is worth leaving for: OUTGROWN_WALK_FLOOR, and
// OUTGROWN_WALK_STEP more for each level its monsters are under beyond two.
const OUTGROWN_WALK_FLOOR = 400;
const OUTGROWN_WALK_STEP = 300;
// Monsters this many levels under pay 0.4 of the EXP a kill or less
// (sro_facts exp.level-gap): any way out is worth it.
const DEEP_UNDER = 7;

/*
================
outgrownWalk

How far to walk for better monsters than ones under levels under the
mark. At x100 EXP a character passed its new field's levels on the way:
twenty of thirty-seven minutes went into walks of 1,500 to 3,100 units to
fields one to five levels better (playtest, 2026-11-30).
================
*/
export function outgrownWalk( under: number ): number {
	return Math.max( OUTGROWN_WALK_FLOOR, Math.round( (under - 2) * OUTGROWN_WALK_STEP ) );
}

const intFarms = new WeakMap<Runtime, IntFarm>();

function intFarmOf( rt: Runtime ): IntFarm {
	const farm = intFarms.get( rt ) ?? newIntFarm();
	intFarms.set( rt, farm );
	return farm;
}

/*
================
judgeIntFarm

A full-INT build's ceiling by its latest kills (int-farm.ts), a change
told.
================
*/
function judgeIntFarm( rt: Runtime, level: number ) {
	if ( savedBuild( rt.deps.store, rt.deps.character )?.stats !== "int" ) return;
	const c = rt.client;
	const why = judgeKills( intFarmOf( rt ), c.normalKills ?? [], c.normalKillCount ?? 0, level );
	if ( why ) c.note( "hunt", why );
}

/*
================
areaOutgrown / farmWindowNow

Whether an area's monsters are too weak: SPOT_MONSTERS_BELOW levels under
the character, or, with the Sun set, not above it at all.
================
*/
export function areaOutgrown( level: number, mean: number, window: FarmWindow ): boolean {
	// Capped: left too, when its monsters average above the ceiling.
	if ( window.capped ) {
		const ceiling = level + window.above;
		return mean > ceiling + 0.5 || ceiling - mean >= INT_SPAN;
	}
	return window.above > PLAIN_WINDOW.above ? mean < level + 1 : level - mean >= SPOT_MONSTERS_BELOW;
}

export function farmWindowNow( this: Runtime, level: number ): FarmWindow {
	if ( savedBuild( this.deps.store, this.deps.character )?.stats === "int" ) {
		return intWindow( intFarmOf( this ).step );
	}
	return farmWindow( this.client.gameplay?.inventory ?? [], level, this.deathTimes, Date.now(), this.scares );
}

function sampleRate( samples: readonly AreaSample[] ): number {
	const minutes = samples.reduce( ( sum, s ) => sum + s.minutes, 0 );
	return minutes > 0 ? samples.reduce( ( sum, s ) => sum + s.exp, 0 ) / minutes : 0;
}

/*
================
townQuests

Before a hunt leaves town: the quests' errand at once, so the walk out
is not walked back for it a minute later. The plan returned is the one
to walk to (a quest may move the area); the running task resumes it.
================
*/
export async function townQuests( this: Runtime, plan: HuntPlan ): Promise<HuntPlan> {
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
		if ( step.area && questMayMove( plan ) ) c.note( "hunt", `Quest ${step.area.quest}: hunting at its monsters` );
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
export function questTick( this: Runtime, h: HuntState, now: number ) {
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
		} else if ( step.area && questMayMove( h.plan ) ) {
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
reachFor

The search radius a hunt starts with: the plan's, or what a thin area
widened it to before at the same centre (a supply trip, a hold).
================
*/
export function reachFor( this: Runtime, plan: HuntPlan, returnTo: HuntPlan | null ): number {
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
export function widenTick( this: Runtime, h: HuntState, now: number, level: number ): boolean {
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
				`few monsters here (no target ${Math.round( share * 100 )}% of the last ${WIDEN_WINDOW_MS / 60000} min)`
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
export function setReach( this: Runtime, h: HuntState, reach: number, now: number, why: string ) {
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
else tell the model once to choose another area. A hunt that may move
itself is not asked about within THIN_MOVE_GAP_MS of the last move, and
is looked at again the next window: told once and refused for the gap, a
field gave a kill in ten seconds of patrolling for half an hour (play,
2026-11-29). True when the hunt moved.
================
*/
export function thinArea( this: Runtime, h: HuntState, level: number ): boolean {
	if ( h.thinTold ) return false;
	const auto = !h.plan.stay && !h.plan.targets.length;
	const minutes = Math.max( (Date.now() - h.startedAt) / 60000, 1 );
	const rate = (this.client.expGained - h.expAtStart) / minutes;
	const kills = (this.client.kills - h.killsAtStart) / minutes;
	const here = h.plan.center;
	const spot = h.plan.stay ?
		undefined :
		spotsFor( this.spots, level ).find( p =>
			// Not back to a spot it fled or could not leave.
			this.stuckCentres.every( s => Math.hypot( p.x - s.x, p.y - s.y ) > SPOT_FAR_ENOUGH ) &&
			Math.hypot( p.x - here.x, p.y - here.y ) > SPOT_FAR_ENOUGH &&
			Math.hypot( p.x - here.x, p.y - here.y ) <= SPOT_MOVE_MAX && spotRate( p ) > 0 &&
			spotRate( p ) >= SPOT_BETTER * rate
		);
	// "Thin" at 14 kills a minute left a busy field after two (playtest,
	// 2026-11-30).
	if ( kills >= BUSY_KILLS ) return false;
	if ( !spot && auto && Date.now() - this.areaMovedAt < THIN_MOVE_GAP_MS ) return false;
	h.thinTold = true;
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
export function areaTick( this: Runtime, h: HuntState, now: number, level: number ) {
	if ( h.returnTo || this.task || this.questing || this.held() ) return;
	// Still here: the others' area choice keeps seeing this field as held.
	seatHunt( this, h.plan.center, h.plan.radius );
	// A few levels since the last check do not wait for the clock.
	const levelled = this.areaCheckedLevel > 0 && level - this.areaCheckedLevel >= LEVELS_PER_MOVE;
	if ( now < this.areaCheckAt && !levelled ) return;
	this.areaCheckAt = now + AREA_CHECK_MS;
	this.areaCheckedLevel = level;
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
export function noteAreaRate( this: Runtime, center: WorldPoint, minutes: number, exp: number ) {
	const r = this.areaRate;
	if ( !r || Math.hypot( r.x - center.x, r.y - center.y ) > SAME_AREA ) {
		this.areaRate = { x: center.x, y: center.y, samples: [ { minutes, exp } ], best: 0 };
		return;
	}
	r.samples = [ ...r.samples, { minutes, exp } ].slice( -RATE_SAMPLES );
	if ( r.samples.length === RATE_SAMPLES ) r.best = Math.max( r.best, sampleRate( r.samples ) );
}

export function fadedArea( this: Runtime, center: WorldPoint ): string | undefined {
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
stillPays

Whether a field is worth keeping though outgrown: its EXP a minute now
against the best known, its own or another spot's. Levels alone said
nothing of that: one archer was moved from a field giving 1.5 million EXP a
minute to fields giving 1.0, another while tigers still gave a level every
two minutes (playtest, 2026-11-30).
================
*/
export function stillPays( below: number, now: number | undefined, best: number ): boolean {
	return below < FAR_OUTGROWN && now !== undefined && now > 0 && best > 0 && now >= PAYS_SHARE * best;
}

/*
================
paysStill

stillPays for the field at center, from the samples measured there and the
spots recorded within PAYS_LEVEL_BAND levels. Unmeasured: no.
================
*/
export function paysStill( this: Runtime, center: WorldPoint, level: number, below: number ): boolean {
	const r = this.areaRate;
	if ( !r || r.samples.length < RATE_SAMPLES || Math.hypot( r.x - center.x, r.y - center.y ) > SAME_AREA ) {
		return false;
	}
	const others = this.spots.filter( p =>
		Math.abs( p.level - level ) <= PAYS_LEVEL_BAND && Math.hypot( p.x - center.x, p.y - center.y ) > SPOT_FAR_ENOUGH
	).map( spotRate );
	return stillPays( below, sampleRate( r.samples ), Math.max( r.best, ...others ) );
}

/*
================
stayOutgrown

What to say of a hunt told to stay whose monsters are far under the
character, or undefined. The choice stands; it is only said aloud: a saved
plan with stay held a level-14 archer on level-1 monsters for 18 minutes,
each resume bringing it back (playtest, 2026-11-30).
================
*/
export function stayOutgrown( level: number, mean: number ): string | undefined {
	if ( level - mean < STAY_OUTGROWN ) return undefined;
	return `This hunt is told to stay, but its monsters average level ${
		Math.round( mean )
	} and you are level ${level}: little EXP here. Start another with sro_hunt_start (center from sro_guide topic=hunt), without stay and without resume`;
}

/*
================
resumedPlan

A saved plan as resume takes it up: its stay is dropped when its monsters
are far under the character by now (stayOutgrown), since the choice was
made at another level, or by the quests that once moved such a plan. The
note says so; undefined when the plan is taken as saved.
================
*/
export async function resumedPlan(
	c: HeadlessClient,
	plan: HuntPlan,
	level: number
): Promise<{ plan: HuntPlan; note?: string; }> {
	if ( !plan.stay || plan.targets.length ) return { plan };
	try {
		const mean = areaLevel( await loadAtlas( c ), plan.center, plan.radius );
		if ( mean === undefined || level - mean < STAY_DROPPED_BEHIND ) return { plan };
		return {
			plan: { ...plan, stay: false },
			note: `Its monsters average level ${
				Math.round( mean )
			} and you are level ${level}, so stay is dropped: the hunt moves itself to a better area`
		};
	} catch {
		// No atlas: nothing to judge by.
		return { plan };
	}
}

/*
================
warnStay

stayOutgrown's alert, once for each area and level band.
================
*/
export async function warnStay( this: Runtime, h: HuntState, level: number ) {
	const key = `${Math.round( h.plan.center.x )},${Math.round( h.plan.center.y )}:${
		Math.floor( level / STAY_OUTGROWN )
	}`;
	if ( this.stayWarned === key ) return;
	try {
		const mean = areaLevel( await loadAtlas( this.client ), h.plan.center, h.reach );
		const words = mean === undefined ? undefined : stayOutgrown( level, mean );
		if ( !words || this.hunt !== h || this.stayWarned === key ) return;
		this.stayWarned = key;
		this.client.note( "alert", words );
	} catch ( error ) {
		this.client.note( "hunt", `Area check: ${error instanceof Error ? error.message : String( error )}` );
	}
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
export async function leaveArea( this: Runtime, h: HuntState, level: number, thin?: string ) {
	const started = Date.now();
	judgeIntFarm( this, level );
	if ( h.plan.stay ) void this.warnStay( h, level );
	const outgrown = this.areaMovedLevel > 0 && level - this.areaMovedLevel >= LEVELS_PER_MOVE;
	if (
		this.areaSearching || h.plan.stay || h.plan.targets.length ||
		started - this.areaMovedAt <
			(outgrown ? LEVELLED_MOVE_GAP_MS : thin ? THIN_MOVE_GAP_MS : AREA_MOVE_GAP_MS)
	) return;
	this.areaSearching = true;
	try {
		const atlas = await loadAtlas( this.client );
		const mean = areaLevel( atlas, h.plan.center, h.reach );
		const window = this.farmWindowNow( level );
		if ( !thin && (mean === undefined || !areaOutgrown( level, mean, window )) ) return;
		// An area above a capped ceiling is left however well it pays.
		const tooHigh = !!window.capped && mean !== undefined && mean > level + window.above;
		if ( !thin && !tooHigh && mean !== undefined && this.paysStill( h.plan.center, level, level - mean ) ) return;
		if ( this.deps.quests && await this.questDuty.holds( this.deps.quests, h.plan.center ) ) {
			// Told it was looking for another area, the model heard nothing
			// more (playtest, 2026-11-29).
			if ( thin ) this.client.note( "hunt", `${thin}: a running quest's monsters keep the hunt here` );
			return;
		}
		const origin = walkOrigin( this.client, this.home );
		if ( !origin ) return;
		const walks = this.journeys.lengthFor( () => traveller( this.client ) );
		// A thin field, one above a capped ceiling, or one DEEP_UNDER or more
		// under the character (a kill pays 0.4 of its EXP or less) is left
		// however far, gates included: a level-45 INT character stayed on
		// level 37, at a quarter of the EXP, as nothing was within 1,800 units
		// (playtest, 2026-11-30).
		const deep = mean !== undefined && level - mean >= DEEP_UNDER;
		const maxWalk = thin || tooHigh || deep || mean === undefined ?
			undefined :
			outgrownWalk( level + (window.capped ? window.above : 0) - mean );
		const found = await betterArea( atlas, {
			level,
			origin,
			current: h.plan.center,
			supply: placePoints( "Herbalist" ),
			...this.areaCaution(),
			window,
			maxWalk,
			// Outgrown, the next field must hold stronger monsters: a level-38
			// INT character left level 33 for 27, a tenth of the EXP a kill
			// (playtest, 2026-11-30).
			better: thin || tooHigh ? undefined : mean
		}, walks );
		// The search takes a while: the hunt it was for may be gone.
		if ( this.hunt !== h || this.task || this.held() ) return;
		const why = thin ??
			`Monsters here average level ${Math.round( mean! )}, you are level ${level}${
				window.capped ? ` and farm up to ${level + window.above}` : ""
			}`;
		this.areaMovedAt = Date.now();
		this.areaMovedLevel = level;
		if ( !found ) {
			this.client.note(
				"hunt",
				maxWalk === undefined ?
					`${why}: no better area within reach (ferries and gates included), so the hunt stays here` :
					`${why}: no better area within a walk of ${maxWalk} units, so the hunt stays here until one is worth a longer walk`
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
export function spotTick( this: Runtime, h: HuntState, now: number, deaths = 0 ) {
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
export function farmCounters( this: Runtime, now: number ): FarmCounters {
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
export function patrolTick( this: Runtime, h: HuntState, here: WorldPoint, height: number, now: number ) {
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
service's way back to the area's centre, where the hunt starts again (or
where the walk ends, still inside the area); frozen again soon after, the
hunt leaves the area (leaveStuckArea).
True when it took over.
================
*/
export function patrolFrozen( this: Runtime, h: HuntState, here: WorldPoint, now: number ): boolean {
	// Standing still while the next area is looked for.
	if ( this.unsticking === h ) return true;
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
	// A walk that sticks here too means the spot cannot be left (trappedAt).
	this.stuckAt = here;
	if ( again ) {
		c.note( "stuck", `Patrol stuck again at ${where} for ${seconds} s` );
		void this.leaveStuckArea( h );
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
			// Still inside the area, the hunt goes on from here: a failed walk
			// back stopped it 45 units from the centre (playtest, 2026-11-30).
			if ( distance( r.at, centre ) > PATROL_STEP && distance( r.at, centre ) <= plan.radius ) {
				return `stopped at (${r.at.x.toFixed( 0 )}, ${r.at.y.toFixed( 0 )})${
					r.note ? ` (${r.note})` : ""
				}, inside the area: hunting on from here`;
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
shiftCentre

A pinned hunt (stay, targets) stuck in its patrol moves its centre a
quarter turn around within the area instead of stopping: a stay hunt was
stopped by two stuck patrols and stood idle (play, 2026-11-29). Four
shifts come back round to where it began.
================
*/
export function shiftCentre( this: Runtime, h: HuntState, why: string ) {
	const turn = (this.centreShifts++ % 4) * Math.PI / 2;
	const step = Math.max( SHIFT_LEAST, h.plan.radius * SHIFT_SHARE );
	const center = {
		...h.plan.center,
		x: h.plan.center.x + Math.cos( turn ) * step,
		y: h.plan.center.y + Math.sin( turn ) * step
	};
	const pinned = !!h.plan.stay || h.plan.targets.length > 0;
	this.client.note(
		"hunt",
		`${why[0]!.toUpperCase()}${why.slice( 1 )}: ${pinned ? "the area is pinned, so " : ""}its centre moves to ${
			fmtPoint( center )
		}`
	);
	this.startHunt( { ...h.plan, center } );
}

/*
================
leaveDeadGround

NO_DAMAGE_LEAVE give-ups without damage about one place within
NO_DAMAGE_WINDOW_MS: the ground there blocks shots without saying so, and
the hunt leaves it for the session. One walled field cost an archer fifteen
minutes and caught another the next round (playtest, 2026-11-30). A pinned
hunt is left where it was put.
================
*/
export function leaveDeadGround( rt: Runtime, h: HuntState, here: WorldPoint, now: number ) {
	const near = (noDamage.get( rt ) ?? []).filter( n =>
		now - n.at < NO_DAMAGE_WINDOW_MS && distance( n.where, here ) <= NO_DAMAGE_SPAN
	);
	near.push( { where: here, at: now } );
	noDamage.set( rt, near );
	if ( near.length < NO_DAMAGE_LEAVE || h.plan.stay || h.plan.targets.length || rt.unsticking ) return;
	noDamage.delete( rt );
	// Every place it stalled stays out of the next area search, not only the
	// centre: the field was wider than one area.
	rt.stuckCentres.push( ...near.map( n => n.where ) );
	rt.client.note( "hunt", `${near.length} targets took no damage around here: leaving the area` );
	void rt.leaveStuckArea( h );
}

/*
================
leaveStuckArea

A patrol frozen twice at one centre: the area walls the character in.
Move the hunt to another area a walk reaches, away from every centre that
stuck since the start. A pinned plan (stay, targets), an unknown level or
no area found moves the centre within the area instead (shiftCentre): a
stopped hunt left the character idle for four hours (play, 2026-11-28),
and two archers stopped this way within two minutes, waiting for the
model (playtest, 2026-11-30).
================
*/
export async function leaveStuckArea( this: Runtime, h: HuntState ): Promise<void> {
	const centre = h.plan.center;
	const stuck = `the patrol around (${centre.x.toFixed( 0 )}, ${centre.y.toFixed( 0 )}) keeps getting stuck`;
	const stop = () =>
		this.stopHunt( `${stuck}: choose another centre on open ground (sro_guide topic=hunt), then sro_hunt_start` );
	const level = this.client.gameplay?.progression?.level;
	if ( h.plan.stay || h.plan.targets.length || !level ) return this.shiftCentre( h, stuck );
	this.unsticking = h;
	noteTrouble( this, centre, "stuck" );
	try {
		const atlas = await loadAtlas( this.client );
		const origin = walkOrigin( this.client, this.home );
		const found = origin && await betterArea( atlas, {
			level,
			origin,
			current: centre,
			supply: placePoints( "Herbalist" ),
			...this.areaCaution(),
			window: this.farmWindowNow( level )
		}, this.journeys.lengthFor( () => traveller( this.client ) ) );
		// The search takes a while: the hunt it was for may be gone.
		if ( this.hunt !== h || this.task || this.held() ) return;
		if ( !found ) return this.shiftCentre( h, `${stuck} and no other area is found` );
		const { area } = found;
		this.areaMovedAt = Date.now();
		this.client.note(
			"hunt",
			`${stuck[0].toUpperCase()}${stuck.slice( 1 )}: moving the hunt to ${
				fmtPoint( area.center )
			}, monsters Lv ${area.minLevel}-${area.maxLevel}`
		);
		this.startHunt( { ...h.plan, center: area.center, radius: area.radius } );
	} catch ( error ) {
		this.client.note( "hunt", `Area check: ${error instanceof Error ? error.message : String( error )}` );
		if ( this.hunt === h ) stop();
	} finally {
		if ( this.unsticking === h ) this.unsticking = null;
	}
}
