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
import { closeNpc, goToNpc, standDown } from "./actions";
import type { Walk, Walks } from "./areas";
import type { HeadlessClient, TrackedEntity } from "./client";
import { distance, toWorld, type WorldPoint } from "./geo";
import { namesLoaded, places, refForCodename, text } from "./names";
import { type NavQuery, walkTo } from "./nav";
import { lastNotice } from "./storage";
import { loadTeleports, type TeleportData, type TeleportLink, type TeleportPoint } from "./teleports";
import { noticeMark } from "./notices";
import { appointRecall } from "./recall";

// A walk to a teleport that ends this close still found it; one starting
// GATE_NEAR from where it stands needs no walk.
const GATE_REACH = 40;
const NO_GATE_NEEDED = 150;
const GATE_NEAR = 10;
// Steps around a teleport that is not in sight from beside it, north first.
const LOOK_AROUND = [ [ 0, 30 ], [ 30, 0 ], [ 0, -30 ], [ -30, 0 ] ] as const;
const LOOK_MS = 15000;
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
// Teleports asked about, each costing the planner two walks.
const LINKS_ASKED = 3;
// What a teleport weighs against walking (map units), and the gold kept
// beyond its fee.
const VIA_COST = 150;
const GOLD_KEPT = 5000;

export interface Via {
	readonly link: TeleportLink;
	readonly from: TeleportPoint;
	readonly to: TeleportPoint;
}

export interface Journey {
	// The units walked, both sides of a teleport together.
	readonly walk: number;
	readonly via?: Via;
}

export interface Traveller {
	readonly level: number;
	readonly gold: number;
}

export function pointName( p: TeleportPoint ): string {
	return text( p.zoneSymbol ) ?? p.codename;
}

/*
================
linkUsable

Whether who may take l now: level inside its band, the fee paid with gold
to spare, no instance or dungeon at either end.
================
*/
function linkUsable( data: TeleportData, l: TeleportLink, who: Traveller ): boolean {
	const from = data.points.get( l.source ), to = data.points.get( l.target );
	if ( !from?.ref || !to || from.arrival.dungeon || to.arrival.dungeon ) return false;
	if ( l.minLevel && who.level < l.minLevel || l.maxLevel && who.level > l.maxLevel ) return false;
	return l.fee === 0 || who.gold >= l.fee + GOLD_KEPT;
}

/*
================
Journeys
================
*/
export class Journeys {
	constructor(
		private readonly walks: Pick<Walks, "length">,
		private readonly data: () => TeleportData = () => loadTeleports( namesLoaded() )
	) {}

	/*
	================
	plan

	The way from from to to: walked, or with one teleport. Null when
	neither reaches it; undefined when the route service cannot say.
	================
	*/
	async plan( from: WorldPoint, to: WorldPoint, who: Traveller ): Promise<Journey | null | undefined> {
		const data = this.data(), straight = distance( from, to ), tried = new Set<TeleportLink>();
		const links = data.links.filter( l => linkUsable( data, l, who ) ).map( link => {
			const source = data.points.get( link.source )!, target = data.points.get( link.target )!;
			return { link, source, target, near: distance( target.arrival, to ) };
		} ).sort( ( a, b ) =>
			distance( from, a.source.arrival ) + a.near - distance( from, b.source.arrival ) - b.near
		);
		const via = async ( candidates: typeof links ): Promise<Journey | undefined> => {
			let best: Journey | undefined;
			for ( const c of candidates.slice( 0, LINKS_ASKED ) ) {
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
		return await via( links.filter( c => !tried.has( c.link ) && c.near <= straight ) ) ?? null;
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
	const here = c.localPosition()?.point;
	// A few steps need no ferry or gate: asking for one held a walk beside
	// the farm for 80 s (play, 2026-11-29).
	if ( !here || !c.journeys || distance( here, goal ) < NO_GATE_NEEDED ) return undefined;
	const journey = await c.journeys.plan( here, goal, traveller( c ) );
	if ( !journey?.via || abort?.() ) return undefined;
	c.note( "task", `Going by ${viaText( journey.via )}` );
	const taken = await takeLink( c, nav, journey.via, walkMs, abort );
	if ( taken.arrived && !abort?.() ) {
		// In the farm's new town the return point moves with it (recall.ts).
		const set = await appointRecall( c, nav, goal, abort );
		if ( set ) c.note( "task", set );
	}
	return taken.arrived || abort?.() ? undefined : taken.why;
}

export interface Taken {
	readonly arrived: boolean;
	// Why not, in words.
	readonly why?: string;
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
		if ( !seen() && !walked.arrived && distance( walked.at, stand ) > GATE_REACH ) {
			return {
				arrived: false,
				walking: true,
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
	if ( !gate ) return { arrived: false, why: `${pointName( from )} is not in sight from here` };
	try {
		await selectGate( c, nav, gate, abort );
	} catch ( error ) {
		return { arrived: false, why: error instanceof Error ? error.message : String( error ) };
	}
	if ( !((c.gameplay?.targetCapabilities ?? 0) & CAPABILITY_TELEPORT) ) {
		return {
			arrived: false,
			why: `${pointName( from )} offers no teleport on this shard right now (no live link for it)`
		};
	}
	const travel = c.travelState().revision, notices = noticeMark( c );
	const landed = () => {
		const at = c.localPosition()?.point;
		return c.inWorld() && c.travelState().settled && !!at && distance( at, to.arrival ) < ARRIVED_REACH;
	};
	c.command( {
		kind: "travel-gate",
		gid: gate.gid,
		type: 2,
		target: link.target,
		...(link.minLevel ? { minLevel: link.minLevel } : {})
	} );
	const started = await c.sleepUntil(
		() => c.travelState().revision !== travel || noticeMark( c ) > notices || landed(),
		TRAVEL_START_MS
	);
	// A player's window re-joins across the teleport, so the revision may read
	// unchanged while the character already stands at the far end.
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
