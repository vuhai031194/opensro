/*
===========================================================================

patrol-step.test.ts - a patrol does not click where it would be shut in

No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { NavAnswer } from "../src/nav";
import { patrolStep } from "../src/patrol-step";
import type { Runtime } from "../src/runtime";
import type { HuntState } from "../src/runtime-shared";
import { scriptedCharacter } from "./reflex-fixture";

const TO = { x: 6560, y: 1520, dungeon: false };

/*
================
patrolling

A hunt with no target, and the route service's word on a click.
================
*/
function patrolling( trap: boolean | null ) {
	const s = scriptedCharacter(), rt = s.runtime as Runtime, asked: string[] = [];
	const hunt = { target: 0, patrolIndex: 2, patrolBest: 5, patrolBestAt: 0 } as unknown as HuntState;
	rt.hunt = hunt;
	if ( trap !== null ) {
		Object.assign( rt.deps, {
			nav: {
				available: () => true,
				ask: async ( r: { op: string; } ): Promise<NavAnswer> => {
					asked.push( r.op );
					return { id: 0, ok: true, trap, clear: !trap };
				}
			}
		} );
	}
	return { ...s, rt, hunt, asked, clicks: () => s.commands.filter( c => c.kind === "move" ).length };
}

test("A click that ends shut in is not made: the patrol goes to its next point", async () => {
	const p = patrolling( true );
	await patrolStep( p.rt, p.hunt, TO, 0 );
	assert.ok( p.asked.includes( "steps" ) );
	assert.deepEqual( [ p.clicks(), p.hunt.patrolIndex, p.hunt.patrolBest ], [ 0, 3, Infinity ] );
	const open = patrolling( false );
	await patrolStep( open.rt, open.hunt, TO, 0 );
	assert.deepEqual( [ open.clicks(), open.hunt.patrolIndex ], [ 1, 2 ] );
});

test("Without the route service it clicks as before; with a target found meanwhile not at all", async () => {
	const blind = patrolling( null );
	await patrolStep( blind.rt, blind.hunt, TO, 0 );
	assert.equal( blind.clicks(), 1 );
	const fighting = patrolling( false );
	const step = patrolStep( fighting.rt, fighting.hunt, TO, 0 );
	fighting.hunt.target = 9;
	await step;
	assert.equal( fighting.clicks(), 0 );
});
