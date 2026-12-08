/*
===========================================================================

travel.ts - walking to a goal across water and between towns

The route planner walks only; the Jangan river is crossed by ferry and the
towns are joined by gates (teleports.ts). A level-21 archer's fields were
all on the western bank, and the AI stayed on level-18 monsters because no
walk reached them (owner, 2026-11-28: "làm tiếp phần đi phà và dịch
chuyển"). Journeys plans one teleport on the way when the goal lies on its
far side or no walk reaches it; takeLink walks to a teleport and travels,
as sro_teleport does by hand.

===========================================================================
*/
import { closeNpc, goToNpc, recallToTown, standDown } from "./actions";
import type { Walk, Walks } from "./areas";
import type { HeadlessClient, TrackedEntity } from "./client";
import { distance, toWorld, type WorldPoint } from "./geo";
import { namesLoaded, places, refForCodename, text } from "./names";
import { type NavQuery, SEALED_NOTE, type WalkResult, walkTo } from "./nav";
import { lastNotice } from "./storage";
import { FIELD_WORLD, loadTeleports, type TeleportData, type TeleportLink, type TeleportPoint } from "./teleports";
import { noticeMark } from "./notices";
import { appointRecall } from "./recall";

// A walk to a teleport that ends this close still found it; one starting
// GATE_NEAR from where it stands needs no walk.
const GATE_REACH = 40;
const NO_GATE_NEEDED = 150;
const GATE_NEAR = 10;
// Steps around a teleport that is not in sight from beside it, north first.
export const LOOK_AROUND = [ [ 0, 30 ], [ 30, 0 ], [ 0, -30 ], [ -30, 0 ] ] as const;
export const LOOK_MS = 15000;
const SELECT_WAIT_MS = 5000;
const SELECT_ATTEMPTS = 3;
// The walk up to a ticket seller beside the teleport point.
const APPROACH_MS = 45000;
const TRAVEL_START_MS = 10000;
const TRAVEL_DONE_MS = 25000;
const ARRIVED_REACH = 60;
const CAPABILITY_TELEPORT = 0x80;
// A teleport is worth asking about first when it lands this much nearer the
// goal than the start is; a goal this close is always walked.
const ACROSS_SHARE = 0.5;
const DIRECT_ALWAYS = 400;
// Teleports asked about, each costing the planner two walks; more where no
// walk goes at all.
const LINKS_ASKED = 3;
const LINKS_STRANDED = 5;
// Two teleports: the first from this many places a walk reaches, this many
// pairs measured, and no walk between or after them longer than this.
const FIRST_SOURCES = 3;
const PAIRS_ASKED = 10;
const LAST_WALK_MOST = 3000;
// Teleports taken one after another toward one goal.
const HOPS_MOST = 3;
// A way still being worked out after PLAN_TOLD_MS is told; after
// PLAN_MOST_MS it is given up as one the route service cannot say (planWay).
const PLAN_TOLD_MS = 10000;
const PLAN_MOST_MS = 180000;
// Landmarks asked about for a walk round.
const MARKS_ASKED = 6;
// What a teleport weighs against walking (map units), and the gold kept
// beyond its fee.
const VIA_COST = 150;
const GOLD_KEPT = 5000;
// A landmark or a teleport whose walk failed is left out of plans this long.
export const SET_ASIDE_MS = 60 * 60000;
// A landmark a walk set off for is asked first this long (holdRound).
const ROUND_HOLD_MS = 15 * 60000;

export interface Via {
	readonly link: TeleportLink;
	readonly from: TeleportPoint;
	readonly to: TeleportPoint;
}

export interface Journey {
	// The units walked, both sides of a teleport together.
	readonly walk: number;
	readonly via?: Via;
	// A spot to walk to first, where no route goes straight to the goal.
	readonly round?: TeleportPoint;
}

export interface Traveller {
	readonly level: number;
	readonly gold: number;
}

// A goal's key for the plans toward it.
function goalKey( p: { x: number; y: number; } ): string {
	return `${Math.round( p.x )},${Math.round( p.y )}`;
}

export function pointName( p: TeleportPoint ): string {
	return text( p.zoneSymbol ) ?? p.codename;
}

/*
================
linkUsable

Whether who may take l now: level inside its band, the fee paid with gold
to spare, no instance or dungeon at either end. Hotan's fortress gates lead
into the fortress's own world, open in a fortress war only; taken as a
field landmark, a gate's walk stuck by its walls every ten minutes for 52
minutes (sro-94, 2026-12-01).
================
*/
// The Thieves' Den gate (teleportdata GATE_TD) is taken only when asked for
// (sro_teleport to=den): it leads one way into the thieves' town, whose
// server refuses traders and hunters, and no gate leads back out.
const DEN_GATE = "GATE_TD";

function linkUsable( data: TeleportData, l: TeleportLink, who: Traveller ): boolean {
	const from = data.points.get( l.source ), to = data.points.get( l.target );
	if ( !from?.ref || !to || from.arrival.dungeon || to.arrival.dungeon ) return false;
	if ( to.codename === DEN_GATE ) return false;
	if ( from.world !== FIELD_WORLD || to.world !== FIELD_WORLD ) return false;
	if ( l.minLevel && who.level < l.minLevel || l.maxLevel && who.level > l.maxLevel ) return false;
	return l.fee === 0 || who.gold >= l.fee + GOLD_KEPT;
}

/*
================
Journeys
================
*/
interface Candidate {
	readonly link: TeleportLink;
	readonly source: TeleportPoint;
	readonly target: TeleportPoint;
	// Straight from where it lands to the goal.
	readonly near: number;
}

export class Journeys {
	// Until when each set-aside landmark ("p" id) or teleport ("l" source>target)
	// is left out of plans.
	private readonly aside = new Map<string, number>();
	// The landmark a walk toward each goal (goalKey) set off for, and when.
	private readonly holding = new Map<string, { id: number; at: number; }>();

	constructor(
		private readonly walks: Pick<Walks, "length">,
		private readonly data: () => TeleportData = () => loadTeleports( namesLoaded() )
	) {}

	/*
	================
	setAside

	The landmark or teleport of a way whose walk failed, left out of plans
	for SET_ASIDE_MS: the walk lengths are kept on disk, so every plan from
	Hotan took the same fortress gate again, seven times in 52 minutes
	(sro-94, 2026-12-01).
	================
	*/
	setAside( way: Pick<Journey, "round" | "via">, now = Date.now() ) {
		if ( way.round ) this.aside.set( `p${way.round.id}`, now + SET_ASIDE_MS );
		if ( way.via ) this.aside.set( `l${way.via.link.source}>${way.via.link.target}`, now + SET_ASIDE_MS );
	}

	/*
	================
	holdRound / dropRound

	The landmark a walk set off for toward goal is asked first by the plans
	toward it for ROUND_HOLD_MS, until it is reached or given up: replanned
	after each fight on the way, a walk turned between two landmarks three
	times in two minutes (sro-62, 2026-12-01).
	================
	*/
	holdRound( goal: WorldPoint, mark: TeleportPoint, now = Date.now() ) {
		this.holding.set( goalKey( goal ), { id: mark.id, at: now } );
	}

	dropRound( goal: WorldPoint ) {
		this.holding.delete( goalKey( goal ) );
	}

	private isAside( key: string ): boolean {
		const until = this.aside.get( key );
		if ( until === undefined ) return false;
		if ( until > Date.now() ) return true;
		this.aside.delete( key );
		return false;
	}

	/*
	================
	plan

	The way from from to to: walked, or with one teleport; where neither
	reaches it, round by a landmark (round), by a teleport landing farther
	off, or by two (via is the first; the rest is planned again from its
	far end). Null when nothing reaches it; undefined when the route
	service cannot say.
	================
	*/
	async plan( from: WorldPoint, to: WorldPoint, who: Traveller ): Promise<Journey | null | undefined> {
		const data = this.data(), straight = distance( from, to ), tried = new Set<TeleportLink>();
		const links = data.links.filter( l =>
			linkUsable( data, l, who ) && !this.isAside( `l${l.source}>${l.target}` )
		).map( link => {
			const source = data.points.get( link.source )!, target = data.points.get( link.target )!;
			return { link, source, target, near: distance( target.arrival, to ) };
		} ).sort( ( a, b ) =>
			distance( from, a.source.arrival ) + a.near - distance( from, b.source.arrival ) - b.near
		);
		const via = async ( candidates: typeof links, asked = LINKS_ASKED ): Promise<Journey | undefined> => {
			let best: Journey | undefined;
			for ( const c of candidates.slice( 0, asked ) ) {
				tried.add( c.link );
				const first = await this.walks.length( from, c.source.arrival );
				if ( typeof first !== "number" ) continue;
				const last = await this.walks.length( c.target.arrival, to );
				if ( typeof last !== "number" ) continue;
				const walk = first + last;
				if ( !best || walk < best.walk ) {
					best = { walk, via: { link: c.link, from: c.source, to: c.target } };
				}
			}
			return best;
		};
		// The far bank first: asking a walk nobody can take costs half a minute.
		// Only a teleport with less to walk than the straight line: from a farm
		// outside Hotan the town gate's far ends were asked about, and the bag
		// trip stood 100 s before it set off (play, 2026-11-29).
		// However long what is left after it: Donwhang's gate lands 2,030 units
		// from a level-35 field, and a limit of 900 left the walk from Jangan,
		// 4,457 units that no route takes (playtest, 2026-11-30).
		if ( straight > DIRECT_ALWAYS ) {
			const found = await via(
				links.filter( c =>
					c.near < straight * ACROSS_SHARE && distance( from, c.source.arrival ) + c.near < straight
				)
			);
			if ( found ) return found;
		}
		const direct = await this.walks.length( from, to );
		if ( direct !== null ) return direct === undefined ? undefined : { walk: direct };
		const near = await via( links.filter( c => !tried.has( c.link ) && c.near <= straight ) );
		// No such teleport either: a walk round, then the teleports that land
		// farther off on the map than the walker stands now.
		return near ?? await this.roundBy( from, to, links ) ??
			await via( links.filter( c => !tried.has( c.link ) && c.near <= LAST_WALK_MOST ), LINKS_STRANDED ) ??
			await this.twoLinks( from, to, links ) ?? null;
	}

	/*
	================
	roundBy

	A walk by way of a landmark (a teleport's place), the nearest first. A
	hunting ground 206 units off on the map lay 128 m below an archer on
	the Tarim side: no search went there, but one to the North Dock 1,170
	units off did, and one from the dock on to the ground (playtest,
	2026-11-30). The landmark a walk toward the same goal set off for comes
	first (holdRound).
	================
	*/
	private async roundBy( from: WorldPoint, to: WorldPoint, links: readonly Candidate[] ) {
		const held = this.holding.get( goalKey( to ) );
		const hold = held && Date.now() - held.at < ROUND_HOLD_MS ? held.id : undefined;
		const marks = [ ...new Map( links.map( l => [ l.link.source, l.source ] ) ).values() ]
			.filter( mark => !this.isAside( `p${mark.id}` ) )
			.map( mark => ({ mark, off: distance( from, mark.arrival ), on: distance( mark.arrival, to ) }) )
			.filter( m => m.off >= NO_GATE_NEEDED && m.off <= LAST_WALK_MOST && m.on <= LAST_WALK_MOST )
			.sort( ( a, b ) =>
				Number( b.mark.id === hold ) - Number( a.mark.id === hold ) || a.off + a.on - b.off - b.on
			);
		for ( const { mark } of marks.slice( 0, MARKS_ASKED ) ) {
			const first = await this.walks.length( from, mark.arrival );
			if ( typeof first !== "number" ) continue;
			const last = await this.walks.length( mark.arrival, to );
			if ( typeof last === "number" ) return { walk: first + last, round: mark };
		}
		return undefined;
	}

	/*
	================
	twoLinks

	The way by two teleports, the shortest guess first. A hunting ground 206
	units off on the map lay 128 m below an archer on the Tarim side: a
	ferry to Hotan and the gate to Donwhang led there, nothing shorter
	(playtest, 2026-11-30).
	================
	*/
	private async twoLinks( from: WorldPoint, to: WorldPoint, links: readonly Candidate[] ) {
		const pairs: { first: Candidate; then: Candidate; lead: number; guess: number; }[] = [];
		const sources = new Set<number>();
		const nearest = [ ...links ].sort( ( a, b ) =>
			distance( from, a.source.arrival ) - distance( from, b.source.arrival )
		);
		for ( const first of nearest ) {
			if ( sources.size >= FIRST_SOURCES ) break;
			if ( sources.has( first.link.source ) ) continue;
			const lead = await this.walks.length( from, first.source.arrival );
			if ( typeof lead !== "number" ) continue;
			sources.add( first.link.source );
			for ( const f of links.filter( l => l.link.source === first.link.source ) ) {
				for ( const then of links ) {
					const between = distance( f.target.arrival, then.source.arrival );
					if (
						then.link.source === f.link.source || then.link.target === f.link.source ||
						between > LAST_WALK_MOST || then.near > LAST_WALK_MOST
					) continue;
					pairs.push( { first: f, then, lead, guess: lead + between + then.near } );
				}
			}
		}
		pairs.sort( ( a, b ) => a.guess - b.guess );
		for ( const { first, then, lead } of pairs.slice( 0, PAIRS_ASKED ) ) {
			const last = await this.walks.length( then.target.arrival, to );
			if ( typeof last !== "number" ) continue;
			const middle = await this.walks.length( first.target.arrival, then.source.arrival );
			if ( typeof middle !== "number" ) continue;
			return {
				walk: lead + middle + last,
				via: { link: first.link, from: first.source, to: first.target }
			};
		}
		return undefined;
	}

	// The journey's length as areas.ts weighs walks, a teleport costing more.
	lengthFor( who: () => Traveller ): Pick<Walks, "length"> {
		return {
			length: async ( from: WorldPoint, to: WorldPoint ): Promise<Walk> => {
				const j = await this.plan( from, to, who() );
				return j ? j.walk + (j.via ? VIA_COST : 0) : j;
			}
		};
	}
}

export function traveller( c: HeadlessClient ): Traveller {
	return {
		level: c.gameplay?.progression?.level ?? 1,
		gold: Number( c.gameplay?.progression?.gold ?? 0 )
	};
}

export function viaText( via: Via ): string {
	return `${pointName( via.from )} to ${pointName( via.to )}${via.link.fee ? ` (${via.link.fee} gold)` : ""}`;
}

/*
================
planWay

The client's journey plan, given up (undefined) the moment abort says so
or after PLAN_MOST_MS, and told when slow: a plan across the map asks the
route service for a dozen walks or more, half a minute each when one is
shut, and walk tasks stood 140 and 300 s silent, deaf to sro_hunt_stop
(playtest, 2026-11-30). The plan asked goes on, and its walks are kept.
================
*/
export async function planWay(
	c: HeadlessClient,
	from: WorldPoint,
	to: WorldPoint,
	abort?: () => boolean
): Promise<Journey | null | undefined> {
	if ( !c.journeys ) return undefined;
	let done = false, way: Journey | null | undefined;
	void c.journeys.plan( from, to, traveller( c ) ).then( j => {
		way = j;
	}, () => {
		way = undefined;
	} ).finally( () => {
		done = true;
	} );
	const over = () => done || !!abort?.();
	if ( !await c.sleepUntil( over, PLAN_TOLD_MS ) ) {
		c.note(
			"task",
			`Working out the way to (${to.x.toFixed( 0 )}, ${
				to.y.toFixed( 0 )
			}), ferries and gates included: this can take a minute`
		);
		await c.sleepUntil( over, PLAN_MOST_MS - PLAN_TOLD_MS );
	}
	return done ? way : undefined;
}

/*
================
crossToward

When the way to goal runs over a ferry or a gate (the client's journeys),
walk to it and take it first. Why that failed; undefined when nothing was
to be taken, or it was.
================
*/
export async function crossToward(
	c: HeadlessClient,
	nav: NavQuery | null,
	goal: WorldPoint,
	walkMs: number,
	abort?: () => boolean
): Promise<string | undefined> {
	const went = new Set<number>();
	for ( let hop = 0; hop < HOPS_MOST; hop++ ) {
		const here = c.localPosition()?.point;
		// A few steps need no ferry or gate: asking for one held a walk
		// beside the farm for 80 s (play, 2026-11-29).
		if ( !here || !c.journeys || distance( here, goal ) < NO_GATE_NEEDED ) return undefined;
		const journey = await planWay( c, here, goal, abort );
		if ( journey?.round && !went.has( journey.round.id ) && !abort?.() ) {
			went.add( journey.round.id );
			c.journeys.holdRound( goal, journey.round );
			c.note( "route", `No route straight there: going round by ${pointName( journey.round )}` );
			const walked = await walkTo( c, nav, journey.round.arrival, walkMs, abort );
			const sealed = await sealedOut( c, walked );
			if ( sealed ) {
				c.journeys.dropRound( goal );
				return sealed;
			}
			// Stopped by a fight (abort) or out of time, the walk on keeps to
			// this landmark; reached or shut, it is let go.
			if ( abort?.() ) return undefined;
			const reached = walked.arrived || distance( walked.at, journey.round.arrival ) <= GATE_REACH;
			if ( reached || walked.blocked ) c.journeys.dropRound( goal );
			if ( !reached ) {
				if ( walked.blocked ) setAsideNoted( c, journey, pointName( journey.round ) );
				return `walking round by ${pointName( journey.round )}: stopped at (${walked.at.x.toFixed( 0 )}, ${
					walked.at.y.toFixed( 0 )
				})${walked.note ? ` (${walked.note})` : ""}`;
			}
			continue;
		}
		// A teleport back to where one was taken from would go round.
		if ( !journey?.via || went.has( journey.via.link.target ) || abort?.() ) return undefined;
		went.add( journey.via.link.source );
		c.note( "route", `Going by ${viaText( journey.via )}` );
		const taken = await takeLink( c, nav, journey.via, walkMs, abort );
		if ( abort?.() ) return undefined;
		if ( !taken.arrived ) {
			if ( taken.shut ) setAsideNoted( c, journey, viaText( journey.via ) );
			return taken.why;
		}
		// In the farm's new town the return point moves with it (recall.ts).
		const set = await appointRecall( c, nav, goal, abort );
		if ( set ) c.note( "task", set );
	}
	return undefined;
}

/*
================
sealedOut

A walk that found the character on a floor nothing walks off (nav.ts
SEALED_NOTE): back to town by return scroll at once, and the way is not
blamed for it (Zin walked at the Karakoram gate's closed-off floor for ten
minutes, 2026-12-01). The words for the model, or undefined for any other
walk.
================
*/
async function sealedOut( c: HeadlessClient, walked: WalkResult ): Promise<string | undefined> {
	if ( walked.note !== SEALED_NOTE ) return undefined;
	if ( await recallToTown( c ) ) {
		c.note( "task", "On a closed-off floor nothing walks off: back to town by return scroll" );
		return "on a closed-off floor nothing walks off: back in town by return scroll, travel again from here";
	}
	return "on a closed-off floor nothing walks off, and no return scroll took: read one (sro_use_item) or ask the owner";
}

/*
================
setAsideNoted

The way's landmark or teleport left out of plans, and the journal told: the
walk's own notes turn over in a busy fight, and why a walk turned back east
from the Karakoram was lost (sro-94, 2026-12-01).
================
*/
function setAsideNoted( c: HeadlessClient, way: Journey, name: string ) {
	c.journeys?.setAside( way );
	c.note( "route", `${name} left out of the way plans for ${SET_ASIDE_MS / 60000} minutes: the way was shut` );
}

export interface Taken {
	readonly arrived: boolean;
	// Why not, in words.
	readonly why?: string;
	// The way itself is shut (a walk that kept getting stuck, the gate out of
	// sight, no live link, a refusal), not merely out of time or interrupted.
	readonly shut?: boolean;
	// The walk to the teleport has not got there yet.
	readonly walking?: boolean;
}

// Where the NPC that serves a teleport stands, when the world lists one.
function standOf( ref: number ): WorldPoint | undefined {
	const place = places.find( p => refForCodename( p.codename ) === ref );
	return place ? toWorld( place.regionId, place.x, place.z ) : undefined;
}

/*
================
selectGate

End any fight and select the teleport. A ferry's ticket seller stands
away from its point (24 units on the western bank) and is selected only
from beside them, as any NPC (goToNpc); a monster's selection or the
attack loop took the gate's place (playtest, 2026-11-28: the ferry back
read as having no live link).
================
*/
export async function selectGate(
	c: HeadlessClient,
	nav: NavQuery | null,
	gate: TrackedEntity,
	abort?: () => boolean
): Promise<void> {
	await standDown( c );
	if ( gate.kind === "npc" ) {
		await goToNpc( c, nav, { gid: gate.gid }, APPROACH_MS, abort );
		return;
	}
	for ( let attempt = 0; attempt < SELECT_ATTEMPTS && !abort?.(); attempt++ ) {
		await c.sleepUntil( () => !c.gameplay?.targetPending, SELECT_WAIT_MS );
		c.command( { kind: "select", gid: gate.gid } );
		const answered = await c.sleepUntil(
			() =>
				c.gameplay?.target === gate.gid && !c.gameplay?.targetPending &&
				c.gameplay?.targetCapabilities !== undefined,
			SELECT_WAIT_MS
		);
		if ( answered ) return;
	}
	throw new Error( abort?.() ? "cancelled" : `selecting ${gate.name} got no answer; try again` );
}

/*
================
takeLink

Walk to the link's teleport, select it and travel; arrived once the world
is back at the far end.
================
*/
export async function takeLink(
	c: HeadlessClient,
	nav: NavQuery | null,
	via: Via,
	walkMs: number,
	abort?: () => boolean
): Promise<Taken> {
	const { link, from, to } = via;
	closeNpc( c );
	const seen = () => c.tracked().find( e => e.raw.refObjId === from.ref );
	// A ticket seller stands beside the point and may be out of sight from
	// it (53 units at the Jangan ferry): walk to where the seller stands.
	const stand = standOf( from.ref ) ?? from.arrival;
	const here = c.localPosition()?.point;
	if ( here && !seen() && distance( here, stand ) > GATE_NEAR ) {
		const walked = await walkTo( c, nav, stand, walkMs, () => !!abort?.() || !!seen() );
		const sealed = await sealedOut( c, walked );
		if ( sealed ) return { arrived: false, why: sealed };
		if ( !seen() && !walked.arrived && distance( walked.at, stand ) > GATE_REACH ) {
			return {
				arrived: false,
				walking: true,
				shut: walked.blocked,
				why: `walking to ${pointName( from )}: stopped at (${walked.at.x.toFixed( 0 )}, ${
					walked.at.y.toFixed( 0 )
				})${walked.note ? ` (${walked.note})` : ""}`
			};
		}
	}
	// A teleport may come into sight only from a few steps off: from the
	// arrival spot at Donwhang the gate showed only 30 units north, and the
	// hunt's walk to Hotan failed twice (play, 2026-11-29).
	for ( const [dx, dy] of LOOK_AROUND ) {
		if ( seen() || abort?.() ) break;
		await walkTo(
			c,
			nav,
			{ x: stand.x + dx, y: stand.y + dy },
			Math.min( walkMs, LOOK_MS ),
			() => !!abort?.() || !!seen()
		);
	}
	if ( abort?.() ) return { arrived: false, walking: true, why: "cancelled" };
	const gate = seen();
	if ( !gate ) return { arrived: false, shut: true, why: `${pointName( from )} is not in sight from here` };
	try {
		await selectGate( c, nav, gate, abort );
	} catch ( error ) {
		return { arrived: false, why: error instanceof Error ? error.message : String( error ) };
	}
	if ( !((c.gameplay?.targetCapabilities ?? 0) & CAPABILITY_TELEPORT) ) {
		return {
			arrived: false,
			shut: true,
			why: `${pointName( from )} offers no teleport on this shard right now (no live link for it)`
		};
	}
	let travel = c.travelState().revision, notices = noticeMark( c );
	const landed = () => {
		const at = c.localPosition()?.point;
		return c.inWorld() && c.travelState().settled && !!at && distance( at, to.arrival ) < ARRIVED_REACH;
	};
	const ask = () => {
		travel = c.travelState().revision;
		notices = noticeMark( c );
		c.command( {
			kind: "travel-gate",
			gid: gate!.gid,
			type: 2,
			target: link.target,
			...(link.minLevel ? { minLevel: link.minLevel } : {})
		} );
		return c.sleepUntil(
			() => c.travelState().revision !== travel || noticeMark( c ) > notices || landed(),
			TRAVEL_START_MS
		);
	};
	let started = await ask();
	// No answer at all is asked once more: one refusal of a gate that took the
	// next character ten seconds later stopped a hunt (playtest, 2026-11-30).
	if ( !started && !abort?.() ) {
		await selectGate( c, nav, gate, abort ).catch( () => undefined );
		started = await ask();
	}
	// A reconnect across the teleport may leave the revision unchanged while
	// the character already stands at the far end.
	if ( c.travelState().revision === travel && !landed() ) {
		const why = lastNotice( c, notices );
		return {
			arrived: false,
			why: `the teleport was refused${why ? `: ${why}` : started ? "" : " (no answer: the link may not be live)"}`
		};
	}
	const arrived = await c.sleepUntil( landed, TRAVEL_DONE_MS );
	return arrived ? { arrived } : { arrived, why: `travelling to ${pointName( to )} is not over yet` };
}
