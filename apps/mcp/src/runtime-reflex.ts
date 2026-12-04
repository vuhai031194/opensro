/*
===========================================================================

runtime-reflex.ts - deaths and recovery, the model's rules and goals, following

Part of the runtime (runtime.ts), split by responsibility: each function
runs with the Runtime as its this, and the class binds it by name, so the
runtime's state stays in one place.

===========================================================================
*/
import { freeBagSlots, isReturnScroll, itemCount, potionCount, BAG_FIRST_SLOT } from "./actions";
import { BERSERK_FULL } from "./client";
import { distance, fromWorld, toWorld, type WorldPoint } from "./geo";
import { walkTo } from "./nav";
import { itemSearch } from "./names";
import { RULE_COOLDOWN_S, ruleMatches, type Rule, type RuleView } from "./rules";
import { noteKillers } from "./field-danger";
import { deathsAround, diedNear, noteTrouble, sharedTrouble, struckLately } from "./runtime-escape";
import { heldField } from "./runtime-farm";
import { diedResting, readReturn } from "./runtime-rest";
import { TRIP_TIMEOUT_MS, describeGoal, formatDuration } from "./runtime-shared";
import { crossToward } from "./travel";
import type { HuntPlan } from "./runtime";
import type { Runtime } from "./runtime";

// What the rules can see around the character.
const RULE_VIEW_RADIUS = 60;
const FOLLOW_SLACK = 2;
// The death reflex (reflexes are the runtime's, owner 2026-11-27): a
// character that dies while hunting revives in town after a moment and
// goes back to the hunt, stocking up first, when it has held that field for some
// minutes before; one it had just come to is not walked back to. A second death in the window
// revives it in town and takes the hunt to an easier area: waiting there for
// the model left two characters idle (playtest, 2026-11-30); each death
// after goes easier still (runtime-watchdog.ts moveOn), as a third that
// stayed in town left a level-51 hybrid idle (playtest, same day). A
// fifth, or a second in a hunt pinned to its place or monsters, stays in
// town for the model to rethink.
const DEATH_REVIVE_DELAY_MS = 3000;
const DEATH_REVIVE_RETRY_MS = 10000;
const DEATH_WINDOW_MS = 30 * 60000;
const DEATHS_BEFORE_EASIER = 2;
const DEATHS_BEFORE_STOPPING = 5;
// The journal's lead-up kept with each of the last DEATHS_KEPT deaths in the
// data folder (keepDeath).
const DEATH_LEAD_MS = 30000;
const DEATHS_KEPT = 5;

interface KeptDeath {
	readonly at: number;
	readonly where?: { readonly x: number; readonly y: number; };
	readonly lead: readonly string[];
}

/*
================
keepDeath

The half minute of journal before a death, written to the data folder
(deaths/<character>.json, the last DEATHS_KEPT): the journal lives in the
process, and a player's next session started a new one; the 27 s a nuker
sat at 18% HP before it died could not be read (sro-62, 2026-12-01). Once
for each death, wherever it came: during a getaway, a walk or in town too
(recoveryTick, every tick while dead).
================
*/
const keptDeath = new WeakMap<Runtime, number>();

export function keepDeath( rt: Runtime ) {
	const store = rt.deps.store;
	if ( !store ) return;
	const fell = rt.client.eventsSince( 0 ).filter( e => e.kind === "death" ).at( -1 );
	if ( !fell || keptDeath.get( rt ) === fell.seq ) return;
	keptDeath.set( rt, fell.seq );
	const now = fell.at;
	const at = rt.client.localPosition()?.point;
	const clock = ( ms: number ) => new Date( ms ).toTimeString().slice( 0, 8 );
	const lead = rt.client.eventsSince( 0 ).filter( e => now - e.at <= DEATH_LEAD_MS && e.seq <= fell.seq ).map( e =>
		`#${e.seq} ${clock( e.at )} [${e.kind}] ${e.text}`
	);
	const death: KeptDeath = {
		at: now,
		...(at ? { where: { x: Math.round( at.x ), y: Math.round( at.y ) } } : {}),
		lead
	};
	try {
		const kept = store.loadRecord<KeptDeath[]>( "deaths", rt.deps.character ) ?? [];
		store.saveRecord( "deaths", rt.deps.character, [ ...kept, death ].slice( -DEATHS_KEPT ) );
	} catch {
		// A full or locked disk loses this record, never the revival.
	}
}
// Fallen this far past the area's radius: a death on the way there.
const ON_THE_WAY_SLACK = 60;
// No revival where the character fell with a live monster this near: it
// died again seconds after standing up among them (playtest, 2026-11-30).
const CORPSE_CLEAR = 20;
// The rebirth command's town choice (the in-place one is 2).
const REBIRTH_IN_TOWN = 1;
const REBIRTH_IN_PLACE = 2;
// The rule actions that still run while the character is dead.
const DEAD_RULE_ACTIONS: ReadonlySet<string> = new Set( [ "revive", "notify", "logout" ] );
const RESURRECT_WAIT_MS = 6000;
const FOLLOW_GAP_MS = 1200;

// ============================================================================
// death

/*
================
deathReflex

A death in the middle of a hunt. Unless the playbook revives on its
own (a revive rule), the character revives and goes back to a field it has
held before (runtime-farm.ts heldField), else to an easier one; the second death
in DEATH_WINDOW_MS, or the second in one area within the hour, moves the
hunt to an easier area, and the third stays in
town and asks the model for a safer plan.
================
*/
export function deathReflex( this: Runtime, plan: HuntPlan ) {
	const now = Date.now();
	// A death lifts what was held against the skills: the refusal may have
	// come with it, before the client knew the character was dead.
	this.bench.forget( "skill:" );
	keepDeath( this );
	this.deathTimes = [ ...this.deathTimes.filter( t => now - t < DEATH_WINDOW_MS ), now ];
	if ( this.rules.some( r => r.enabled !== false && r.do.action === "revive" ) ) return;
	if ( diedResting( this ) ) {
		this.recovery = { plan: null, diedAt: now, askedAt: 0 };
		return;
	}
	const area = `(${plan.center.x.toFixed( 0 )}, ${plan.center.y.toFixed( 0 )})`;
	const pinned = !!plan.stay || !!plan.targets?.length;
	// Fallen on the way, not in the area: the way leads through what killed
	// it, so the spot is kept as a danger and the area is left. Two archers
	// died six minutes apart on one walk to one field, the first going back
	// the same way (playtest, 2026-11-30).
	const fell = this.client.localPosition()?.point;
	const away = fell && distance( fell, plan.center ) > plan.radius + ON_THE_WAY_SLACK ? fell : undefined;
	const onTheWay = !pinned && !!away;
	// The way to a pinned area too: its spot warns everyone, and a second
	// death by it stops the hunt instead of a third walk that way (sro-94,
	// 2026-11-30: one archer died twice at one dock 26 minutes apart).
	const sameWay = pinned && away && diedNear( this, away, now ) ? away : undefined;
	// Died in this area before within the hour, this character: not walked
	// back to once more. One archer went back to Mt. Roc after each of three
	// deaths in an evening, more than DEATH_WINDOW_MS apart (sro-94,
	// 2026-12-01). Asked before this death is noted.
	const mine = sharedTrouble( this ).filter( s => s.who === this.deps.character );
	const diedHere = !pinned && !away && deathsAround( mine, plan.center, plan.radius, now ).length > 0;
	if ( away ) noteTrouble( this, away, "death" );
	// Fallen in the area: the others' area moves keep away from it for a while,
	// packs of ordinary monsters too (Earth Ghosts, playtest 2026-11-30).
	else if ( fell && !pinned ) noteTrouble( this, plan.center, "death" );
	// A ranked monster striking at the death: every character leaves that
	// species alone for a while (runtime-escape.ts deadlySpecies).
	const striking = new Set( [ ...this.attackers(), ...struckLately( this, now ) ] );
	for ( const e of this.client.tracked() ) {
		if ( fell && e.rank && striking.has( e.gid ) ) noteTrouble( this, fell, "deadly", e.raw.refObjId );
	}
	if ( fell ) noteKillers( this, fell, this.client.tracked().filter( e => striking.has( e.gid ) ) );
	// Fallen while leaving the area (a costly one, a stuck one): it is not
	// gone back to. One was sent back to an area just judged at 9 potions a
	// minute (playtest, 2026-12-01).
	const leaving = !pinned && (!!this.unsticking || this.watch.moving);
	// Twelve seconds after it came a level-79 bow was dead, and on its way back
	// four seconds later (play, 2026-12-04).
	const newcomer = !pinned && !away && !heldField( this, plan.center );
	const again = this.deathTimes.length >= DEATHS_BEFORE_EASIER || onTheWay || leaving || diedHere || newcomer;
	if ( sameWay ) {
		this.recovery = { plan: null, diedAt: now, askedAt: 0 };
		this.client.note(
			"hunt-stopped",
			`Died again near (${sameWay.x.toFixed( 0 )}, ${
				sameWay.y.toFixed( 0 )
			}) on the way to ${area}: something there kills (sro_uniques may name it). Reviving in town and staying there: choose another area, or another way there.`
		);
		return;
	}
	if ( this.deathTimes.length >= DEATHS_BEFORE_STOPPING || again && pinned ) {
		this.recovery = { plan: null, diedAt: now, askedAt: 0 };
		this.client.note(
			"hunt-stopped",
			`Died ${this.deathTimes.length} times in ${
				DEATH_WINDOW_MS / 60000
			} minutes hunting around ${area}: reviving in town and staying there. Choose a safer area or plan (sro_guide topic=hunt, sro_facts topic=exp).`
		);
		return;
	}
	this.recovery = { plan, diedAt: now, askedAt: 0, easier: again };
	this.client.note(
		"task",
		onTheWay && away ?
			`Died on the way to ${area} at (${away.x.toFixed( 0 )}, ${
				away.y.toFixed( 0 )
			}): reviving in town, then hunting another area, away from that spot (sro_hunt_stop cancels)` :
			newcomer && this.deathTimes.length < DEATHS_BEFORE_EASIER && !leaving && !diedHere ?
			`Died in a field not held before, ${area}: reviving in town, then hunting one it knows or an easier one (sro_hunt_stop cancels)` :
			again ?
			`Died again hunting around ${area}: reviving in town, then hunting an easier area (sro_hunt_stop cancels)` :
			`Died hunting around ${area}: reviving, then stocking up and going back (sro_hunt_stop cancels)`
	);
}

/*
================
crowdedCorpse

Whether a live monster stands where the character fell.
================
*/
function crowdedCorpse( rt: Runtime ): boolean {
	const here = rt.client.localPosition()?.point;
	return !!here &&
		rt.client.tracked().some( e => e.kind === "monster" && e.hp !== 0 && distance( here, e.pos ) <= CORPSE_CLEAR );
}

/*
================
recoveryTick

Dead: ask for the revival in town (again if the corpse was not yet
settled). Alive again: once the travel to town has settled, go back to
the interrupted hunt, if there is one.
================
*/
export function recoveryTick( this: Runtime ) {
	const r = this.recovery, c = this.client, now = Date.now();
	if ( c.isDead() ) keepDeath( this );
	if ( !r ) return;
	if ( c.isDead() ) {
		if ( now - r.diedAt < DEATH_REVIVE_DELAY_MS ) return;
		// A death on the way back to a hunt revives where it fell when it
		// can (a scroll refunds EXP too) and nothing waits there; a second
		// death goes to town.
		if ( r.scrollAt === undefined && r.plan ) {
			r.scrollAt = !r.easier && !crowdedCorpse( this ) && this.resurrectInPlace() ? now : 0;
			if ( r.scrollAt ) return;
		}
		if ( r.scrollAt && now - r.scrollAt < RESURRECT_WAIT_MS ) return;
		this.requestRevive( "town" );
		return;
	}
	if ( !c.travelState().settled || !c.localPosition() ) return;
	this.recovery = null;
	if ( !r.plan || this.task ) return;
	if ( !r.easier ) {
		this.startHunt( r.plan );
		return;
	}
	this.watch.reason = "character died";
	this.watch.wanted = true;
	void this.moveOn( r.plan, true );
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
export function requestRevive( this: Runtime, where: "town" | "here" ): string | null {
	if ( !this.client.isDead() ) return "You are alive.";
	const now = Date.now();
	if ( now - this.lastReviveAt < DEATH_REVIVE_RETRY_MS ) return "A revival is already on its way.";
	this.client.command( { kind: "rebirth", choice: where === "here" ? REBIRTH_IN_PLACE : REBIRTH_IN_TOWN } );
	this.lastReviveAt = now;
	return null;
}

// ============================================================================
// rules

export function ruleView( this: Runtime, events: ReadonlySet<string> ): RuleView {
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

export function runRules( this: Runtime, events: ReadonlySet<string> ) {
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
export function fire( this: Runtime, rule: Rule ) {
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
			if ( item && isReturnScroll( item.codename ) ) readReturn( this, item.slot );
			else if ( item ) this.useItem( item.slot );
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

export function checkGoals( this: Runtime ) {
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

export function followTick( this: Runtime, f: { name: string; distance: number; } ) {
	const c = this.client, now = Date.now();
	if ( now - this.lastFollowAt < FOLLOW_GAP_MS ) return;
	const here = c.localPosition();
	const leader = c.tracked().find( e => e.kind === "player" && e.name.toLowerCase() === f.name.toLowerCase() );
	if ( !here || !leader ) {
		// Out of sight but in the party: the party roster still says
		// where the leader is, so walk there along a route (playtest,
		// 2026-11-27: a support could not find its leader at all), by the
		// ferries and gates the leader took: a follower walked 2,600 units
		// through monsters after a leader that had gone to Jangan by gate
		// (playtest, 2026-11-30).
		const far = this.partyMemberAt( f.name );
		if ( here && far && distance( here.point, far ) > f.distance + FOLLOW_SLACK ) {
			const goal = far;
			const started = this.runTask(
				`walk toward ${f.name}`,
				async () => {
					const crossed = await crossToward(
						c,
						this.deps.nav,
						goal,
						TRIP_TIMEOUT_MS,
						() => this.taskAborted
					);
					if ( crossed ) return crossed;
					const r = await walkTo( c, this.deps.nav, goal, TRIP_TIMEOUT_MS, () => this.taskAborted );
					return r.arrived ? "arrived" : `stopped at (${r.at.x.toFixed( 0 )}, ${r.at.y.toFixed( 0 )})`;
				},
				false
			);
			if ( started ) {
				c.note(
					"follow",
					`${f.name} is out of sight: walking toward them at (${far.x.toFixed( 0 )}, ${far.y.toFixed( 0 )})`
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
export function partyMemberAt( this: Runtime, name: string ): WorldPoint | undefined {
	const member = (this.client.gameplay?.social?.members ?? []).find( m =>
		m.name.toLowerCase() === name.toLowerCase()
	);
	if ( !member || !member.region || !Number.isFinite( member.x ) || !Number.isFinite( member.z ) ) {
		return undefined;
	}
	return toWorld( member.region, member.x, member.z );
}
