/*
===========================================================================

runtime-escape.ts - getting out of a fight that is being lost

A strong monster that drains HP is kited, as a full-INT character plays it
(owner, 2026-11-29): Snow Shield up, a freeze or frostbite on it, a
Lightning dash or a walk away, a rest until HP is back, then the fight
again. One that keeps winning is left behind. The return to town is the
last resort: every one cost the walk back to the field.

Part of the runtime (runtime.ts), split by responsibility: each function
runs with the Runtime as its this, and the class binds it by name.

===========================================================================
*/
import { heldField } from "./runtime-farm";
import type { TrackedEntity } from "./client";
import { distance, distanceToSegment, fromWorld, toWorld, type WorldPoint } from "./geo";
import { fightsGiants, sturdy } from "./builds";
import { savedBuild } from "./growth";
import type { Runtime } from "./runtime";
import { wornGearCasts } from "./runtime-control";
import { holdsInstantReturn } from "./actions";
import { noteKillers, RETREATS_MOST, stillKills, tooManyRetreats } from "./field-danger";
import { type HuntState, type Kite, SNOW_SHIELD, workingPlan } from "./runtime-shared";
import type { TroubleSpot } from "./store";

// A far stronger attacker is kited from this share of HP, and fought again
// from RECOVERED_HP_PCT.
const KITE_HP_PCT = 50;
const RECOVERED_HP_PCT = 85;
// A kite lasts this long at least before HP back ends it: a level-58 nuker's
// kites of a giant ended in "HP back" 0 to 1 s after each began, at 32%,
// 61% and 26% HP, and the giant killed it (sro-62, 2026-12-01).
const KITE_SETTLE_MS = 3000;
// Under this the dash goes before the freeze, and under LAST_RESORT_PCT
// with neither ready only the return to town is left.
const DASH_FIRST_PCT = 25;
const LAST_RESORT_PCT = 15;
// With the instant return scroll the last resort comes sooner, HP falling fast:
// under CROWD_LOST_PCT with a crowd striking, SINGLE_LOST_PCT with one. Four stone
// soldiers took a level-90 bow from 77% to 25% in two seconds, and it died six
// seconds later, two potions and a freeze on, the scroll unread (play, 2026-12-04).
const CROWD_LOST_PCT = 35;
const SINGLE_LOST_PCT = 20;
// A monster fought this many rounds with no ground gained on it is left.
const KITE_ROUNDS = 3;
// A blow counts this long: between two casts of its own a monster is in no
// cast in flight, and one fell from 79% to 10% HP before the kite (play,
// 2026-11-29).
const STRUCK_MS = 4000;
// Still chased after this long, nothing here shakes it off: it is fought
// where it stands from STAND_HP_PCT up, and fled to town only under that
// (one at 44% sent the character home, play 2026-11-29).
const KITE_MAX_MS = 45000;
const STAND_HP_PCT = 35;
// A kite still under STAND_HP_PCT this long is not working: the return to
// town, before it is a death. The count is the character's (a kite begun
// again, or a new hunt, does not restart it) and lapses after
// KITE_UNSEEN_MS without a kite looking. Once begun, only HP back over
// KITE_HP_PCT ends it, not a potion's lift over STAND_HP_PCT for a moment:
// a level-86 nuker leaving a giant went from 19% to dead in 18 s, HP
// bobbing with the potions, and no flee to town began (sro-94, 2026-12-01).
const KITE_FAILING_MS = 10000;
const KITE_UNSEEN_MS = 5000;
const kiteLow = new WeakMap<Runtime, { readonly since: number; readonly seen: number; }>();

/*
================
kiteFailing

Whether the kites of this character have held HP under STAND_HP_PCT for
KITE_FAILING_MS, not counting a lift short of KITE_HP_PCT.
================
*/
export function kiteFailing( rt: Runtime, pct: number, now: number ): boolean {
	const held = kiteLow.get( rt );
	const live = held && now - held.seen <= KITE_UNSEEN_MS ? held : undefined;
	if ( pct >= (live ? KITE_HP_PCT : STAND_HP_PCT) ) {
		kiteLow.delete( rt );
		return false;
	}
	const since = live?.since ?? now;
	kiteLow.set( rt, { since, seen: now } );
	return now - since >= KITE_FAILING_MS;
}
// A sturdy build (builds.ts fightsGiants) kites a giant only under this.
const LOSING_HP_PCT = 35;
// A monster left is remembered this long, in case it follows (followedBack).
const LEFT_MEMORY_MS = 10 * 60000;
interface Left {
	readonly at: number;
	followed: boolean;
	// Left because it brought HP low: never fought again (escapeFrom).
	forGood?: boolean;
}
// A monster that struck lately this near keeps a rest from starting
// (chasedNear).
const CHASER_NEAR = 60;
const leftMonsters = new WeakMap<Runtime, Map<number, Left>>();
const GIANT_RANKS: ReadonlySet<string> = new Set( [ "giant", "party giant" ] );
// HP under this share for this long while struck: a retreat (swarmed).
const SWARM_HP_PCT = 35;
const SWARM_LOW_MS = 6000;
// Getting clear of a crowd, this many still striking: it is not fought
// again, whatever HP reads (kiteTick).
const SWARM_CROWD = 2;
// Since when HP has been that low, across hunts: each fight on the way is a
// new hunt of a few seconds, and a count held by the hunt never reached six.
const lowHpSince = new WeakMap<Runtime, number>();
// Nearer than this, in world units, it is still on the character.
const CLEAR_DISTANCE = 20;
// A cast takes this long; a walk order is not repeated sooner than that.
const KITE_ACT_MS = 1200;
const KITE_WALK_MS = 1500;
// Where a step back aims, and how far another monster still counts.
const STEP_BACK = 30;
const THREAT_CAP = 40;
// Moved less than this since the last order, that way is blocked.
const MOVED = 3;
const DASHES_BLOCKED = 2;
// The ways away tried, as turns from straight away, the best first.
const TURNS_DEG = [ 0, 35, -35, 70, -70, 110, -110 ];
// A dash is aimed by a pick ray: level and far above the ground it meets
// nothing, and the destination is then straight along it (position-skill.ts).
const DASH_RAY = 900;
const DASH_RAY_HEIGHT = 10000;
const ESCAPE_RANKS: ReadonlySet<string> = new Set( [ "giant", "party giant", "unique", "titan" ] );
const DANGER_KEPT_MS = 6 * 60 * 60000;
export const DANGERS_KEPT = 12;
const SHUN_AFTER = 2;
// A monster left behind is not fought back for this long.
const LEFT_MS = 60000;
// HP falling so fast that at the rate of the last FAST_WINDOW_MS (over
// FAST_SPAN_MS at least) it is gone within FAST_ZERO_MS starts the escape at
// once, whatever the line: a giant and its pack took a blade from 30% to dead
// with the kite begun at 11%, and two giant archers a 1,230-HP nuker in 9 s
// with no low-HP step between (playtest, 2026-11-30).
const FAST_WINDOW_MS = 3000;
const FAST_SPAN_MS = 800;
const FAST_ZERO_MS = 8000;
const hpSeen = new WeakMap<Runtime, { at: number; hp: number; }[]>();
// The monsters that struck within STRUCK_LATELY_MS, kept past the hunt's
// end: a death read no attackers once the casts were gone, and the giant
// archers that killed a nuker went unrecorded and killed a glaive two
// minutes later (playtest, 2026-11-30).
const STRUCK_LATELY_MS = 10000;
const struckAt = new WeakMap<Runtime, Map<number, number>>();
// A death within DIED_AGAIN_NEAR of another of the last DEATHS_RECENT_MS,
// anyone's, on the way to a pinned area: that way kills (diedNear).
const DIED_AGAIN_NEAR = 150;
// A unique's region centre in its local decimetres (geo.ts toWorld; the
// feed gives only the region, tools-uniques.ts).
const REGION_CENTRE = 960;

export { getAway } from "./runtime-getaway";

type Position = NonNullable<ReturnType<Runtime["client"]["localPosition"]>>;

/*
================
recentDangers

The places fled from that still count: a strong monster waited at one spot
through three restarts, and the hunt went back each time (play,
2026-11-29).
================
*/
export function recentDangers<T extends { readonly at: number; }>( dangers: readonly T[], now: number ): T[] {
	return dangers.filter( d => now - d.at < DANGER_KEPT_MS );
}

/*
================
areaCaution

What an area search keeps away from: the spots that stuck, the places fled
from, and the species fled from SHUN_AFTER times (Penon Fighter giants
drove three escapes in an hour, play 2026-11-29). A pack met on the way,
anyone's, only lowers the score of the fields by it (risky): packs roam
and respawn, and 52 of them walled off the fields near Donwhang (playtest,
2026-11-30).
================
*/
export function areaCaution( this: Runtime ) {
	const own = recentDangers( this.dangers, Date.now() );
	const times = new Map<number, number>();
	for ( const d of own ) if ( d.species && !d.level ) times.set( d.species, (times.get( d.species ) ?? 0) + 1 );
	const level = this.client.gameplay?.progression?.level ?? 0;
	// A ranked species that killed any character lately is shunned too.
	const shun = new Set( [
		...[ ...times ].filter( ( [, n] ) => n >= SHUN_AFTER ).map( ( [species] ) => species ),
		...deadlySpecies( this ),
		...own.filter( d => stillKills( d, level, Date.now() ) ).map( d => d.species! )
	] );
	const shared = mergeTrouble( sharedTrouble( this ) );
	// Packs, and the shared board's spots no second account confirms, only
	// lower a field's score (shared-board.ts).
	const risky = [ ...shared.filter( s => s.kind === "pack" ), ...doubtfulTrouble( this ) ];
	// The other characters' trouble counts as this one's own.
	const others = shared.filter( s => s.who !== this.deps.character && s.kind !== "pack" );
	const fled = [ ...own, ...others.filter( s => s.kind !== "stuck" ), ...strongUniques( this ) ];
	const avoid = [ ...this.stuckCentres, ...others.map( s => ({ x: s.x, y: s.y, dungeon: false }) ) ];
	// The fields the other characters hunt now: shared, they thin out.
	let crowd: { x: number; y: number; radius: number; }[] = [];
	try {
		crowd = this.deps.store?.otherHunts( this.deps.character ) ?? [];
	} catch {
		// Unreadable: no one else is known to hunt anywhere.
	}
	return { avoid, fled, shun, crowd, risky };
}

/*
================
deathsAround

The deaths of the last DEATHS_RECENT_MS within DEATHS_NEAR past radius of
center, unmerged: each one counts.
================
*/
const DEATHS_RECENT_MS = 60 * 60000;
const DEATHS_NEAR = 50;

/*
================
strongUniques

The region centres of the uniques alive now (the server's unique status
feed) of the character's level or above: places fled from for an area
search. Demon Shaitan (level 90) was alive in Mt. Roc when a level-84
archer died twice at one spot on the way there (sro-94, 2026-11-30). One
under the character is sro-elite's call.
================
*/
function strongUniques( rt: Runtime ): { x: number; y: number; at: number; }[] {
	const level = rt.client.gameplay?.progression?.level, rows = rt.client.gameplay?.uniqueStatus?.rows ?? [];
	if ( !level ) return [];
	const now = Date.now();
	return rows.filter( r => r.alive && r.level >= level ).map( r => {
		const at = toWorld( r.regionId, REGION_CENTRE, REGION_CENTRE );
		return { x: at.x, y: at.y, at: now };
	} );
}

/*
================
diedNear

Whether anyone died within DIED_AGAIN_NEAR of at in the last
DEATHS_RECENT_MS (the shared trouble spots, this character's own too).
Asked before the new death is noted.
================
*/
export function diedNear( rt: Runtime, at: { x: number; y: number; }, now: number ): boolean {
	return sharedTrouble( rt ).some( s =>
		s.kind === "death" && now - s.at < DEATHS_RECENT_MS && Math.hypot( s.x - at.x, s.y - at.y ) <= DIED_AGAIN_NEAR
	);
}

export function deathsAround(
	spots: readonly TroubleSpot[],
	center: { x: number; y: number; },
	radius: number,
	now: number
): TroubleSpot[] {
	return spots.filter( s =>
		s.kind === "death" && now - s.at < DEATHS_RECENT_MS &&
		Math.hypot( s.x - center.x, s.y - center.y ) <= radius + DEATHS_NEAR
	);
}

/*
================
mergeTrouble

Spots of one kind (and species) found by one character within
TROUBLE_MERGE of each other read as one, at the latest time: most of the
87 spots written in two hours were the same few places (playtest,
2026-11-30).
================
*/
const TROUBLE_MERGE = 80;

export function mergeTrouble( spots: readonly TroubleSpot[] ): TroubleSpot[] {
	const merged: TroubleSpot[] = [];
	for ( const s of spots ) {
		const i = merged.findIndex( m =>
			m.kind === s.kind && m.who === s.who && m.species === s.species &&
			Math.hypot( m.x - s.x, m.y - s.y ) <= TROUBLE_MERGE
		);
		if ( i < 0 ) merged.push( s );
		else if ( s.at > merged[i]!.at ) merged[i] = s;
	}
	return merged;
}

/*
================
seatHunt

Write where this character hunts, for the others' area choice (store.ts
otherHunts); again at most every SEAT_EVERY_MS while it stays.
================
*/
const SEAT_EVERY_MS = 5 * 60000;
const seatedAt = new WeakMap<Runtime, number>();

export function seatHunt( rt: Runtime, centre: { x: number; y: number; }, radius: number, force = false ) {
	const now = Date.now();
	if ( !force && now - (seatedAt.get( rt ) ?? 0) < SEAT_EVERY_MS ) return;
	seatedAt.set( rt, now );
	try {
		const seat = { x: centre.x, y: centre.y, radius, at: now };
		rt.deps.store?.saveRecord( "hunts", rt.deps.character, seat );
		rt.deps.store?.shareSeat( seat, outdoors( rt ) );
	} catch {
		// A seat not written: the others only crowd in.
	}
}

// Whether the character stands outdoors: only such spots leave this
// machine (shared-board.ts). Unknown is not outdoors.
function outdoors( rt: Runtime ): boolean {
	try {
		const at = rt.client.localPosition()?.point;
		return !!at && !at.dungeon;
	} catch {
		return false;
	}
}

/*
================
noteTrouble / sharedTrouble

A place found deadly (a death, a pack across a route) or impassable (a
patrol or a walk that stuck): kept by this character, and written for
every character on the shard (store.ts troubleSpots). The shared file is
read at most every SHARED_READ_MS.
================
*/
export function noteTrouble(
	rt: Runtime,
	at: { x: number; y: number; },
	kind: "death" | "pack" | "stuck" | "deadly",
	species?: number
) {
	const now = Date.now(), x = Math.round( at.x ), y = Math.round( at.y );
	// A pack is only risky, from the shared file (areaCaution).
	if ( kind === "death" || kind === "deadly" ) {
		rt.dangers = [ ...recentDangers( rt.dangers, now ), { x, y, at: now, species } ];
	}
	if ( kind !== "pack" ) rt.stuckCentres.push( { x: at.x, y: at.y, dungeon: false } );
	try {
		rt.deps.store?.addTroubleSpot( { x, y, at: now, kind, who: rt.deps.character, species }, outdoors( rt ) );
		sharedRead.delete( rt );
	} catch {
		// A shared file that cannot be written warns no one else; this one still knows.
	}
}

// A place left hurt on the way to a hunt: no reverse return goes back there,
// and no field by it is chosen, for now.
export function noteFled( rt: Runtime, at: { x: number; y: number; } ) {
	const now = Date.now();
	rt.dangers = [ ...recentDangers( rt.dangers, now ), { x: Math.round( at.x ), y: Math.round( at.y ), at: now } ]
		.slice( -DANGERS_KEPT );
}

/*
================
deadlySpecies

The ranked species that killed a character on this shard within the
shared spots' time: the hunt leaves them alone. A giant spider burst a
hybrid from 27% to dead in four seconds, past every line that leaves a
fight, after it had taken another to 5% (playtest, 2026-11-30).
================
*/
export function deadlySpecies( rt: Runtime ): Set<number> {
	return new Set( sharedTrouble( rt ).filter( s => s.kind === "deadly" && s.species ).map( s => s.species! ) );
}

/*
================
shunnedOnTheWay

Whether a live ranked monster the hunt leaves alone (a rank out of its
plan, or a deadly species) stands within PATROL_SHUN of the walk from
from to to: a patrol that walks by one pulls it in. The ring went on
walking whatever stood on it (sro-94, 2026-12-01, after a level-85 archer
died on patrol at Mt. Roc with a giant Antelope by).
================
*/
const PATROL_SHUN = 30;

export function shunnedOnTheWay(
	rt: Runtime,
	h: HuntState,
	from: { x: number; y: number; },
	to: { x: number; y: number; }
): boolean {
	const deadly = deadlySpecies( rt );
	return rt.client.tracked().some( e =>
		e.kind === "monster" && e.hp !== 0 && !!e.rank &&
		(!h.plan.ranks.includes( e.rank ) || deadly.has( e.raw.refObjId )) &&
		distanceToSegment( e.pos, from, to ) <= PATROL_SHUN
	);
}

const SHARED_READ_MS = 60000;
const sharedRead = new WeakMap<Runtime, { at: number; spots: TroubleSpot[]; doubtful: TroubleSpot[]; }>();

/*
================
sharedTrouble / doubtfulTrouble

The trouble every character can trust: this machine's own spots, and the
shared board's (by set) where a second account reports the same kind
within TROUBLE_MERGE, or this machine has any spot there. One account
alone could otherwise shut every field to every AI (sro-62 review,
2026-11-30); its spots are doubtful, and only lower a field's score.
================
*/
export function sharedTrouble( rt: Runtime ): TroubleSpot[] {
	return readTrouble( rt ).spots;
}

export function doubtfulTrouble( rt: Runtime ): TroubleSpot[] {
	return readTrouble( rt ).doubtful;
}

export function trustTrouble( spots: readonly TroubleSpot[] ): { spots: TroubleSpot[]; doubtful: TroubleSpot[]; } {
	const near = ( a: TroubleSpot, b: TroubleSpot ) => Math.hypot( a.x - b.x, a.y - b.y ) <= TROUBLE_MERGE;
	const local = spots.filter( s => !s.by );
	const trusted: TroubleSpot[] = [ ...local ], doubtful: TroubleSpot[] = [];
	for ( const s of spots ) {
		if ( !s.by ) continue;
		const agreed = local.some( l => near( l, s ) ) ||
			spots.some( o => o.by && o.by !== s.by && o.kind === s.kind && near( o, s ) );
		(agreed ? trusted : doubtful).push( s );
	}
	return { spots: trusted, doubtful };
}

function readTrouble( rt: Runtime ): { spots: TroubleSpot[]; doubtful: TroubleSpot[]; } {
	const now = Date.now(), held = sharedRead.get( rt );
	if ( held && now - held.at < SHARED_READ_MS ) return held;
	let all: TroubleSpot[] = [];
	try {
		all = rt.deps.store?.troubleSpots( now ) ?? [];
	} catch {
		// Unreadable: nobody else's trouble is known this minute.
	}
	const read = { at: now, ...trustTrouble( all ) };
	sharedRead.set( rt, read );
	return read;
}

/*
================
waysAway

Directions to get away from a foe, the best first: straight away from it,
or turned, whichever ends farthest from every monster around.
================
*/
export function waysAway(
	me: WorldPoint,
	foe: WorldPoint,
	others: readonly WorldPoint[],
	step: number
): { x: number; y: number; }[] {
	const straight = Math.atan2( me.y - foe.y, me.x - foe.x );
	return TURNS_DEG.map( turn => {
		const angle = straight + turn * Math.PI / 180;
		const way = { x: Math.cos( angle ), y: Math.sin( angle ) };
		const end = { x: me.x + way.x * step, y: me.y + way.y * step, dungeon: me.dungeon };
		const room = Math.min( THREAT_CAP, ...[ foe, ...others ].map( t => distance( end, t ) ) );
		return { way, score: room - Math.abs( turn ) / 20 };
	} ).sort( ( a, b ) => b.score - a.score ).map( w => w.way );
}

/*
================
learnedLines

The learned active skills a filter picks that the worn gear can cast, the
later line and level first.
================
*/
function learnedLines( rt: Runtime, wanted: ( row: { name: string; groundTarget?: boolean; } ) => boolean ) {
	const g = rt.client.gameplay, learned = new Set( g?.skills ?? [] );
	return (g?.skillCatalog ?? [])
		.filter( s => learned.has( s.id ) && !s.passive && wanted( s ) && wornGearCasts( s, g?.inventory ?? [] ) )
		.sort( ( a, b ) => b.name.localeCompare( a.name ) )
		.map( s => s.id );
}

/*
================
raiseShield

Snow Shield, which pays damage with MP, cast when none is on and one is
ready. True when it was pressed.
================
*/
function raiseShield( rt: Runtime ): boolean {
	const shields = learnedLines( rt, s => SNOW_SHIELD.test( s.name ) );
	const on = (rt.client.gameplay?.buffSlots ?? []).some( s =>
		s.state === "active" && shields.includes( s.effect.skill )
	);
	const ready = on ? undefined : rt.readySkill( shields );
	if ( ready === undefined ) return false;
	rt.pressSkill( ready );
	return true;
}

/*
================
rememberDanger

A monster that was too much: no place to come back to for now, nor after a
restart, and one more scare for the farm window.
================
*/
function rememberDanger( rt: Runtime, foe: TrackedEntity ) {
	rt.scares.push( Date.now() );
	rt.stuckCentres.push( foe.pos );
	rt.dangers = [ ...recentDangers( rt.dangers, Date.now() ), {
		x: Math.round( foe.pos.x ),
		y: Math.round( foe.pos.y ),
		at: Date.now(),
		species: foe.raw?.refObjId
	} ].slice( -DANGERS_KEPT );
	rt.save();
}

/*
================
threatTick

Before anything else a hunt does: go on with a kite, or start one against
a strong monster that struck of late. True when it holds the character.
================
*/
export function threatTick(
	this: Runtime,
	h: HuntState,
	all: readonly TrackedEntity[],
	here: Position,
	level: number,
	now: number
): boolean {
	const struck = h.struck ??= new Map(), lately = struckAt.get( this ) ?? new Map<number, number>();
	struckAt.set( this, lately );
	for ( const gid of this.attackers() ) {
		struck.set( gid, now );
		lately.set( gid, now );
	}
	const fast = fallingFast( this, now );
	if ( h.kite ) return this.kiteTick( h, all, here, level, now );
	const recent = all.filter( e => e.hp !== 0 && now - (struck.get( e.gid ) ?? -Infinity) < STRUCK_MS );
	return recent.some( e => this.escapeFrom( e, level, fast ) ) || swarmed( this, h, recent, here, now, fast );
}

/*
================
chasedNear

Whether a live monster of struck (the ones that struck lately) stands
within CHASER_NEAR: no rest while it does, though it was left or walled.
================
*/
export function chasedNear( rt: Runtime, struck: ReadonlySet<number> ): boolean {
	if ( !struck.size ) return false;
	const here = rt.client.localPosition()?.point;
	return !!here &&
		rt.client.tracked().some( e =>
			struck.has( e.gid ) && e.kind === "monster" && e.hp !== 0 && distance( e.pos, here ) <= CHASER_NEAR
		);
}

// The monsters that struck within STRUCK_LATELY_MS of now.
export function struckLately( rt: Runtime, now: number ): Set<number> {
	return new Set(
		[ ...(struckAt.get( rt ) ?? []) ].filter( ( [, at] ) => now - at < STRUCK_LATELY_MS ).map( ( [gid] ) => gid )
	);
}

/*
================
fallingFast

Whether HP, at the rate it fell over the last FAST_WINDOW_MS, is gone
within FAST_ZERO_MS. Each call adds a sample.
================
*/
export function fallingFast( rt: Runtime, now: number ): boolean {
	const hp = rt.client.localVitals()?.hp;
	if ( hp === undefined ) return false;
	const seen = [ ...(hpSeen.get( rt ) ?? []).filter( s => now - s.at <= FAST_WINDOW_MS ), { at: now, hp } ];
	hpSeen.set( rt, seen );
	const first = seen[0]!, lost = first.hp - hp, span = now - first.at;
	return lost > 0 && span >= FAST_SPAN_MS && hp / (lost / span) < FAST_ZERO_MS;
}

/*
================
swarmed

HP held low while monsters of any strength strike, or falling fast under
two or more: get clear of them all and recover (a kite of the nearest). A level-20 archer drank thirteen
potions for twenty seconds under 35% among ordinary monsters and died
there (playtest, 2026-11-30): kiting began only against a far stronger one.
True when the retreat began.
================
*/
function swarmed(
	rt: Runtime,
	h: HuntState,
	attacking: readonly TrackedEntity[],
	here: Position,
	now: number,
	fast = false
): boolean {
	const me = rt.client.localVitals();
	const foes = attacking.filter( e => e.kind === "monster" );
	const rushed = fast && foes.length > 1;
	if (
		!me?.maxHp || me.hp === undefined || me.hp * 100 >= me.maxHp * SWARM_HP_PCT && !rushed || rt.client.isDead()
	) {
		lowHpSince.delete( rt );
		return false;
	}
	const since = lowHpSince.get( rt ) ?? now;
	lowHpSince.set( rt, since );
	if ( now - since < SWARM_LOW_MS && !rushed || !foes.length ) return false;
	const nearest = foes.reduce( ( a, b ) => distance( here.point, a.pos ) <= distance( here.point, b.pos ) ? a : b );
	lowHpSince.delete( rt );
	h.kite = {
		gid: nearest.gid,
		since: Date.now(),
		leaving: false,
		actAt: 0,
		orderAt: 0,
		from: here.point,
		turned: 0,
		swarm: true
	};
	h.target = 0;
	h.patrolling = false;
	// A scare keeps the hunt off higher monsters for a while (farm.ts).
	rt.scares.push( Date.now() );
	// Rushed, the retreat starts at once and at any HP: "under 35% for 6 s"
	// misread a fall from full HP in six seconds as a slow drain (sro-94,
	// 2026-12-01).
	const pct = Math.round( (me.hp / me.maxHp) * 100 ), many = `${foes.length} monster${foes.length > 1 ? "s" : ""}`;
	rt.client.note(
		"hunt",
		now - since < SWARM_LOW_MS ?
			`HP falling fast (${pct}%) with ${many} striking: getting clear to recover` :
			`HP under ${SWARM_HP_PCT}% for ${SWARM_LOW_MS / 1000} s with ${many} striking: getting clear to recover`
	);
	rt.fireBerserk( "getting clear of a crowd" );
	if ( tooManyRetreats( rt, h, now ) ) {
		noteKillers( rt, here.point, foes );
		rt.client.note( "hunt", `${RETREATS_MOST} retreats in two minutes here: this field is too much, leaving it` );
		fleeToTown( rt, h, nearest );
	}
	return true;
}

/*
================
followedBack

Whether a monster this character got away from has come after it: left
within LEFT_MEMORY_MS and attacking now. It may be targeted again. A giant
that followed was left seven times in three minutes, with 6 kills in 140 s;
fought, it died (playtest, 2026-11-30).
================
*/
function followedBack( rt: Runtime, h: HuntState, attacker: TrackedEntity ): boolean {
	const row = leftMonsters.get( rt )?.get( attacker.gid );
	if ( !row ) return false;
	if ( Date.now() - row.at > LEFT_MEMORY_MS ) {
		leftMonsters.get( rt )!.delete( attacker.gid );
		return false;
	}
	if ( !row.followed ) {
		if ( !rt.attackers().has( attacker.gid ) ) return false;
		row.followed = true;
		rt.client.note( "hunt", `${attacker.name} came after the character: fighting it instead of leaving it again` );
	}
	h.skipped.delete( attacker.gid );
	rt.walledUntil.delete( attacker.gid );
	return true;
}

/*
================
leftAtOnce

Whether a monster of the escape ranks is got away from once and left:
every one the player's own plan did not choose, by its rank or by name
(owner, 2026-11-30: while levelling, dodge a giant once and leave it; two
minutes of kiting gave 2 kills where 16 were usual). A fight on the way adds
the ranks itself, so the plan it hands back to is the one asked. A saved
build (builds.ts fightsGiants) leaves no giant at once.
================
*/
function leftAtOnce( h: HuntState, attacker: TrackedEntity, takesGiants: boolean ): boolean {
	if ( !attacker.rank || !ESCAPE_RANKS.has( attacker.rank ) || takesGiants && GIANT_RANKS.has( attacker.rank ) ) {
		return false;
	}
	const chosen = h.returnTo ?? h.plan;
	const name = attacker.name.toLowerCase();
	return !chosen.ranks?.includes( attacker.rank ) &&
		!chosen.targets?.some( t => name.includes( t.toLowerCase() ) );
}

/*
================
escapeFrom

An attacker far too strong while HP runs low, or falls fast: kite it
(kiteTick). True when the kite began.
================
*/
export function escapeFrom( this: Runtime, attacker: TrackedEntity, level: number, fast = false ): boolean {
	const h = this.hunt, me = this.client.localVitals(), here = this.client.localPosition();
	if ( !h || h.kite || !here || !me?.maxHp ) return false;
	const pct = ((me.hp ?? me.maxHp) / me.maxHp) * 100;
	// Left for good (it brought HP low) and striking again: no second round,
	// away to town. A blade fought a giant four levels over it four times,
	// left it at 18%, sat down to rest with it near, and died (playtest,
	// 2026-11-30).
	const row = leftMonsters.get( this )?.get( attacker.gid );
	if ( row?.forGood && Date.now() - row.at < LEFT_MEMORY_MS && this.attackers().has( attacker.gid ) ) {
		fleeToTown( this, h, attacker );
		return true;
	}
	// Left once and striking again: it cannot be left, so it is fought.
	const followed = followedBack( this, h, attacker );
	const build = savedBuild( this.deps.store, this.deps.character );
	// A sturdy build fights a giant on until the fight is being lost.
	const losing = sturdy( build ) && !!attacker.rank && GIANT_RANKS.has( attacker.rank ) ?
		LOSING_HP_PCT :
		KITE_HP_PCT;
	// Stunned by a giant in a field it has not held before: away as soon as it can
	// move. A level-90 bow came out of five seconds of it, shot on to 55%, was
	// stunned again and dead nine seconds later (play, 2026-12-04).
	const dazed = !!attacker.rank && GIANT_RANKS.has( attacker.rank ) && stunned( this ) &&
		!heldField( this, (h.returnTo ?? h.plan).center );
	if ( pct >= losing && !fast && !dazed ) return false;
	const tooStrong = (!!attacker.rank && ESCAPE_RANKS.has( attacker.rank )) ||
		(attacker.level ?? 0) >= level + this.strongGap( level );
	if ( !tooStrong ) return false;
	// A round that finds it more hurt than the last one gained ground: such
	// a monster is fought to the end.
	const last = (h.kites ??= new Map()).get( attacker.gid );
	const gained = last?.hp !== undefined && attacker.hp !== undefined && attacker.hp < last.hp;
	const rounds = last && !gained ? last.rounds + 1 : 1;
	h.kites.set( attacker.gid, { rounds, hp: attacker.hp } );
	const leaving = !followed &&
		(dazed || rounds > KITE_ROUNDS || h.skipped.has( attacker.gid ) ||
			leftAtOnce( h, attacker, fightsGiants( build ) ));
	h.kite = {
		gid: attacker.gid,
		since: Date.now(),
		leaving,
		actAt: 0,
		orderAt: 0,
		from: here.point,
		turned: 0
	};
	h.target = 0;
	h.patrolling = false;
	if ( leaving ) {
		rememberDanger( this, attacker );
		h.skipped.add( attacker.gid );
		const left = leftMonsters.get( this ) ?? new Map<number, Left>();
		leftMonsters.set( this, left.set( attacker.gid, { at: Date.now(), followed: false } ) );
	}
	this.client.note(
		"hunt",
		`${leaving ? "Leaving" : "Kiting"} ${attacker.rank ? `${attacker.rank} ` : ""}${attacker.name} at ${
			Math.round( pct )
		}% HP: holding it and getting clear`
	);
	if ( !leaving && pct < DASH_FIRST_PCT ) leaveForGood( this, h, h.kite, attacker, pct );
	this.fireBerserk( `getting clear of ${attacker.name}` );
	return true;
}

// Stunned: the native abnormal bit 14.
const STUN_BIT = 0x4000;
function stunned( rt: Runtime ): boolean {
	const me = rt.client.localGid();
	return ((rt.client.gameplay?.vitals?.find( v => v.gid === me )?.abnormal ?? 0) & STUN_BIT) !== 0;
}

/*
================
leaveForGood

Brought this low by it, a foe is not fought again: one potion took a level-82
archer from 5% to "HP back", straight into the stunning giant that killed it
(playtest, 2026-11-30). Judged as the kite begins too: at 21% a potion had HP
over the line by the next look, and the same giant killed (play, 2026-12-03).
================
*/
function leaveForGood( rt: Runtime, h: HuntState, kite: Kite, foe: TrackedEntity, pct: number ): Kite {
	rememberDanger( rt, foe );
	h.skipped.add( foe.gid );
	const left = leftMonsters.get( rt ) ?? new Map<number, Left>();
	leftMonsters.set( rt, left.set( foe.gid, { at: Date.now(), followed: false, forGood: true } ) );
	rt.client.note( "hunt", `${foe.name} brought HP to ${Math.round( pct )}%: leaving it for good` );
	return h.kite = { ...kite, leaving: true };
}

/*
================
fleeToTown

The last resort: stop the hunt and get away (a return scroll, else the
walk to the nearest Herbalist's town).
================
*/
function fleeToTown( rt: Runtime, h: HuntState, foe: TrackedEntity ) {
	const plan = workingPlan( h );
	if ( !h.kite?.leaving ) rememberDanger( rt, foe );
	h.kite = undefined;
	rt.stopHunt( `escaping ${foe.rank ? `${foe.rank} ` : ""}${foe.name}: nothing here shakes it off` );
	rt.lastPlan = plan;
	rt.runTask( `get away from ${foe.name}`, () => rt.getAway(), false );
}

/*
================
fightAgain

End the kite and take the foe on again.
================
*/
function fightAgain( rt: Runtime, h: HuntState, foe: TrackedEntity, now: number, why: string ) {
	h.kite = undefined;
	h.skipped.delete( foe.gid );
	h.target = foe.gid;
	h.targetSince = h.lastAttackAt = now;
	rt.client.note( "hunt", `${why}: fighting ${foe.name} again` );
	rt.client.command( { kind: "select", gid: foe.gid } );
	rt.client.command( { kind: "attack", gid: foe.gid } );
}

/*
================
getClear

One step of getting away: a dash when one is ready, else a walk. A way
that moved the character nowhere is not tried again.
================
*/
function getClear(
	rt: Runtime,
	kite: Kite,
	here: Position,
	foe: TrackedEntity,
	all: readonly TrackedEntity[],
	dash: number | undefined,
	now: number
) {
	const dashing = () => dash !== undefined && kite.turned < DASHES_BLOCKED && !here.point.dungeon;
	if ( !dashing() && now - kite.orderAt < KITE_WALK_MS ) return;
	if ( kite.orderAt && distance( here.point, kite.from ) < MOVED ) kite.turned++;
	const others = all.filter( e => e.kind === "monster" && e.hp !== 0 && e.gid !== foe.gid ).map( e => e.pos );
	const ways = waysAway( here.point, foe.pos, others, STEP_BACK );
	const way = ways[kite.turned % ways.length]!;
	kite.from = here.point;
	kite.orderAt = now;
	// A dash the ground keeps refusing gives way to the walk.
	if ( dashing() ) {
		rt.pressSkill( dash!, undefined, {
			originRegion: here.regionId,
			ray: {
				start: [ here.wire.x, here.wire.y + DASH_RAY_HEIGHT, here.wire.z ],
				delta: [ way.x * DASH_RAY, 0, way.y * DASH_RAY ]
			},
			terrainDepth: null
		} );
		kite.actAt = now;
		return;
	}
	const to = { x: here.point.x + way.x * STEP_BACK, y: here.point.y + way.y * STEP_BACK };
	rt.client.command( { kind: "move", destination: fromWorld( to.x, to.y, here.height ) } );
}

/*
================
kiteTick

One decision of a kite: shield, hold, dash or walk while the foe is on the
character; rest once clear, and fight it again with HP back. True while the
kite holds the character.
================
*/
export function kiteTick(
	this: Runtime,
	h: HuntState,
	all: readonly TrackedEntity[],
	here: Position,
	level: number,
	now: number
): boolean {
	let kite = h.kite;
	const me = this.client.localVitals();
	if ( !kite || !me?.maxHp ) return false;
	h.kitedAt = now;
	const foeGid = kite.gid, foe = all.find( e => e.gid === foeGid );
	if ( !foe || foe.hp === 0 || this.client.isDead() ) {
		h.kite = undefined;
		return false;
	}
	const pct = ((me.hp ?? me.maxHp) / me.maxHp) * 100;
	// Struck within STRUCK_MS, by monsters still alive (escapeTick notes each
	// open cast in h.struck): between its swings a monster has no cast open,
	// and three bees still on a nuker read as none, "HP back" three seconds
	// into getting clear, then four struck and it died (sro-62, 2026-12-01).
	const alive = new Set( all.filter( e => e.hp !== 0 ).map( e => e.gid ) );
	const struck = [ ...(h.struck ?? []) ].filter( ( [gid, at] ) => now - at < STRUCK_MS && alive.has( gid ) );
	const striking = new Set( [ ...this.attackers(), ...struck.map( ( [gid] ) => gid ) ] );
	const chased = (kite.swarm ? striking.size > 0 : striking.has( foe.gid )) ||
		distance( here.point, foe.pos ) < CLEAR_DISTANCE;
	const dash = this.readySkill( learnedLines( this, s => !!s.groundTarget ) );
	const stuckWithIt = chased && now - kite.since > KITE_MAX_MS;
	const cornered = chased && pct < LAST_RESORT_PCT && dash === undefined &&
		this.readySkill( this.controlSkills() ) === undefined;
	// Among a pack a kite held a hybrid under 35% for 44 s until it died: it
	// waited for 15% with nothing ready, or for 45 s (playtest, 2026-11-30).
	// Chased or not: one held HP at 12 to 30 percent for 77 s, resting and
	// kiting by turns, to the death.
	const failing = kiteFailing( this, pct, now );
	const lost = chased && pct < (striking.size >= SWARM_CROWD ? CROWD_LOST_PCT : SINGLE_LOST_PCT) &&
		fallingFast( this, now ) && holdsInstantReturn( this.client );
	if ( lost ) noteKillers( this, here.point, all.filter( e => striking.has( e.gid ) ) );
	if ( lost || cornered || failing || stuckWithIt && pct < STAND_HP_PCT ) {
		fleeToTown( this, h, foe );
		return true;
	}
	if ( !kite.leaving && !kite.swarm && pct < STAND_HP_PCT ) kite = leaveForGood( this, h, kite, foe, pct );
	// A crowd still striking is not fought again, however full HP reads, and
	// one that cannot be shaken off is left by return scroll: five Royal
	// Guards took an archer from "HP back" to 12% in two seconds, twice, to
	// the death (sro-94, 2026-12-01).
	const crowd = !!kite.swarm && striking.size >= SWARM_CROWD;
	if ( crowd && stuckWithIt ) {
		fleeToTown( this, h, foe );
		return true;
	}
	const recovered = pct >= RECOVERED_HP_PCT && now - kite.since >= KITE_SETTLE_MS;
	if ( !crowd && (stuckWithIt || chased && !kite.leaving && recovered) ) {
		fightAgain( this, h, foe, now, stuckWithIt ? `Still on it at ${Math.round( pct )}% HP` : "HP back" );
		return true;
	}
	if ( now - kite.actAt < KITE_ACT_MS ) return true;
	if ( raiseShield( this ) ) {
		kite.actAt = now;
		return true;
	}
	if ( chased ) {
		const hold = !(dash !== undefined && pct < DASH_FIRST_PCT) && this.controlTick( h, foe, level, now );
		// A cast stops the walk: the next order does not count it as blocked.
		if ( hold ) [kite.actAt, kite.orderAt] = [ now, 0 ];
		else getClear( this, kite, here, foe, all, dash, now );
		return true;
	}
	// Clear of it. Whatever else strikes meanwhile is fought where it stands.
	const other = this.nearestAttacker( all, here.point );
	if ( other && other.gid !== foe.gid ) {
		const skill = this.readySkill( this.attackSkills( h.plan ) );
		if ( skill !== undefined ) this.pressSkill( skill, other.gid );
		else this.client.command( { kind: "attack", gid: other.gid } );
		kite.actAt = now;
		return true;
	}
	if ( kite.leaving ) {
		h.kite = undefined;
		this.walledUntil.set( foe.gid, now + LEFT_MS );
		this.client.note( "hunt", `Clear of ${foe.name}: leaving it behind` );
		return false;
	}
	if ( recovered && !crowd ) fightAgain( this, h, foe, now, "HP back" );
	return true;
}
