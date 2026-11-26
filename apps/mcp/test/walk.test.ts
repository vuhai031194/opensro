/*
===========================================================================

walk.test.ts - walking that arrives, and hunts that use the skills learned

The walk is driven against a scripted mover that behaves as the live one
does: a click ends a few units short of where it was aimed, and the pose
is published only when the click ends. The hunt's automatic rotation is
read from a scripted skill catalogue. No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { HeadlessClient } from "../src/client";
import { fromWorld, toWorld, type WirePose } from "../src/geo";
import { walkTo, type NavQuery } from "../src/nav";
import { ChatGuard } from "../src/policy";
import { Runtime, type HuntPlan } from "../src/runtime";

// A click carries the mover this share of the way, then it stops.
const CLICK_REACH = 0.8;
const CLICK_MS = 300;

/*
================
scriptedMover

A client whose own position jumps at the end of each click, CLICK_REACH
of the way to where the click aimed (or all of it when that is close).
================
*/
function scriptedMover( start: { x: number; y: number; } ) {
	let at = { ...start }, moving = false, clicks = 0;
	const client = {
		entities: new Map(),
		gameplay: { moving: false } as { moving: boolean; },
		simTimeMs: 0,
		localEntity: () => ({ runSpeed: 50 }),
		localPosition() {
			return { point: { ...at, dungeon: false }, regionId: 0, height: 0, wire: fromWorld( at.x, at.y, 0 ) };
		},
		command( command: { kind: string; destination?: WirePose; } ) {
			if ( command.kind !== "move" || !command.destination ) return 0;
			clicks++;
			const to = toWorld( command.destination.regionId, command.destination.x, command.destination.z );
			moving = true;
			client.gameplay.moving = true;
			setTimeout( () => {
				const dx = to.x - at.x, dy = to.y - at.y, left = Math.hypot( dx, dy );
				const share = left <= 3 ? 1 : CLICK_REACH;
				at = { x: at.x + dx * share, y: at.y + dy * share };
				moving = false;
				client.gameplay.moving = moving;
			}, CLICK_MS );
			return clicks;
		}
	};
	return { client: client as unknown as HeadlessClient, clicks: () => clicks };
}

/*
================
oneLegRoutes

A route service that answers every route with a straight leg to the goal.
================
*/
function oneLegRoutes() {
	let routes = 0;
	const nav = {
		available: () => true,
		async ask( request: { op: string; to?: { region: number; x: number; y: number; z: number; }; } ) {
			if ( request.op === "height" ) return { id: 0, ok: true, height: 0 };
			routes++;
			return { id: 0, ok: true, status: "ready", points: [ request.to ] };
		}
	};
	return { nav: nav as unknown as NavQuery, routes: () => routes };
}

test("Clicks that stop short of their aim still walk the leg, with no replanning", async () => {
	const { client, clicks } = scriptedMover( { x: 6300, y: 1140 } );
	const { nav, routes } = oneLegRoutes();
	const result = await walkTo( client, nav, { x: 6250, y: 1140 }, 30000 );
	assert.equal( result.arrived, true );
	assert.ok( Math.abs( result.at.x - 6250 ) <= 2.5 );
	assert.equal( routes(), 1, "one plan: a short click is headway, not a stall" );
	assert.ok( clicks() >= 3, "the leg took several re-aimed clicks" );
});

test("A hunt without a skill list fights with the attack skills learned, strongest first", () => {
	const row = ( id: number, level: number, extra: Record<string, unknown> = {} ) => ({
		id,
		level,
		name: `S${id}`,
		group: 0,
		spCost: 1,
		cooldownMs: 0,
		trainable: true,
		targetRequired: true,
		...extra
	});
	const client = {
		gameplay: {
			skills: [ 1, 10, 20, 30, 50 ],
			skillCatalog: [
				row( 1, 1, { trainable: false } ),
				row( 10, 3 ),
				row( 20, 5, { passive: true } ),
				row( 30, 7 ),
				row( 40, 9 ),
				row( 50, 4, { targetRequired: false, targetSelf: true } )
			]
		},
		lastEventSeq: () => 0
	};
	const rt = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: null,
		character: "Tester"
	} );
	const plan = { skills: [] as number[] } as unknown as HuntPlan;
	assert.deepEqual( rt.attackSkills( plan ), [ 30, 10 ] );
	assert.deepEqual( rt.attackSkills( { ...plan, skills: [ 10 ] } ), [ 10 ] );
	// A newly learned skill joins the rotation.
	client.gameplay.skills.push( 40 );
	assert.deepEqual( rt.attackSkills( plan ), [ 40, 30, 10 ] );
});
