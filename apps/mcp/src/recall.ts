/*
===========================================================================

recall.ts - the return point follows the town the farm belongs to

A death or a return scroll goes to the appointed town, Jangan until another
is appointed (server action/rebirth.go). A character farming by a new town
was sent back to the old one and paid the teleport again (owner,
2026-11-29): in the town that serves the farm, the return point is set at
its teleport gate.

===========================================================================
*/
import { closeNpc } from "./actions";
import type { HeadlessClient } from "./client";
import { distance, type WorldPoint } from "./geo";
import { namesLoaded } from "./names";
import { type NavQuery, walkTo } from "./nav";
import { noticeMark, noticesSince } from "./notices";
import { loadTeleports } from "./teleports";
import { LOOK_AROUND, LOOK_MS, selectGate } from "./travel";

// The gate's service bit for "designate as return point"
// (server NpcTalkFlagRecallPoint).
const CAPABILITY_RECALL = 0x40;
const APPOINTED_NOTICE = "UIIT_MSG_STATE_REBIRTH_POINT_APPOINT";
// A gate this near belongs to the town the character stands in.
const GATE_SIGHT = 300;
// A town's own gate, the one that keeps the return point; the soldiers who
// send people about the town do not (GATE_NPC_CH_SOLDIER_EM1).
const TOWN_GATE = /^GATE_[A-Z]{2}$/;
// With no return point known, a town this near the farm serves it.
const SERVES_WITHIN = 3000;
// A town must be this much nearer the farm than the appointed one.
const NEARER_BY = 300;
const ANSWER_MS = 5000;

const appointed = new WeakMap<HeadlessClient, WorldPoint>();

export function appointedPoint( c: HeadlessClient ): WorldPoint | undefined {
	return appointed.get( c );
}

export function restoreAppointed( c: HeadlessClient, point: WorldPoint ) {
	appointed.set( c, point );
}

/*
================
townServes

Whether the town at here should be the return point for a farm at goal.
================
*/
export function townServes( goal: WorldPoint, here: WorldPoint, known: WorldPoint | undefined ): boolean {
	const away = distance( goal, here );
	return known ? away + NEARER_BY < distance( goal, known ) : away < SERVES_WITHIN;
}

/*
================
appointRecall

Set the return point at the gate in sight when its town serves the farm at
goal. What was done, in words; undefined when there was nothing to do.
================
*/
export async function appointRecall(
	c: HeadlessClient,
	nav: NavQuery | null,
	goal: WorldPoint,
	abort?: () => boolean
): Promise<string | undefined> {
	const here = c.localPosition()?.point;
	if ( !here || !townServes( goal, here, appointedPoint( c ) ) ) return undefined;
	const points = [ ...loadTeleports( namesLoaded() ).points.values() ]
		.filter( p => p.ref && TOWN_GATE.test( p.codename ) );
	const gates = new Set( points.map( p => p.ref ) );
	const seen = () =>
		c.tracked()
			.filter( e => gates.has( e.raw.refObjId as number ) && distance( e.pos, here ) <= GATE_SIGHT )
			.sort( ( a, b ) => distance( a.pos, here ) - distance( b.pos, here ) )[0];
	// From where a teleport lands at Donwhang its gate shows only some steps
	// north: the return point stayed at Jangan (play, 2026-12-03).
	const landing = points.filter( p => distance( p.arrival, here ) <= GATE_SIGHT )
		.sort( ( a, b ) => distance( a.arrival, here ) - distance( b.arrival, here ) )[0]?.arrival;
	for ( const [dx, dy] of landing ? LOOK_AROUND : [] ) {
		if ( seen() || abort?.() ) break;
		const at = { x: landing!.x + dx, y: landing!.y + dy };
		await walkTo( c, nav, at, LOOK_MS, () => !!abort?.() || !!seen() );
	}
	if ( abort?.() ) return undefined;
	const gate = seen();
	// A ferry pier or a camp has no gate of its own: nothing to set, nothing to say.
	if ( !gate ) return landing && "Return point not set: no teleport gate of this town is in sight";
	try {
		await selectGate( c, nav, gate, abort );
	} catch ( error ) {
		return `Return point not set: ${error instanceof Error ? error.message : String( error )}`;
	}
	if ( abort?.() || !((c.gameplay?.targetCapabilities ?? 0) & CAPABILITY_RECALL) ) {
		closeNpc( c );
		return abort?.() ? undefined : `Return point not set: ${gate.name} does not offer it`;
	}
	const mark = noticeMark( c );
	c.command( { kind: "recall-appoint", gid: gate.gid } );
	const done = await c.sleepUntil(
		() => noticesSince( c, mark ).some( n => (n as { key?: string; }).key === APPOINTED_NOTICE ),
		ANSWER_MS
	);
	closeNpc( c );
	if ( !done ) return `Return point not set: ${gate.name} did not answer`;
	appointed.set( c, here );
	return `Return point set at ${gate.name}: deaths and return scrolls come back to this town`;
}
