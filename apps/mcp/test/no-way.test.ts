/*
===========================================================================

no-way.test.ts - a field without a route is not walked to anew after a fight

No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { forgetNoWay, noteNoWay, noWayThere } from "../src/no-way";
import type { HuntPlan, Runtime } from "../src/runtime";
import { PLAN, scriptedCharacter } from "./reflex-fixture";

const FAR: HuntPlan = { ...PLAN, center: { x: -4023, y: 153, dungeon: false } };
const WHY = "stopped at (-3984, 422): no route (search-exhausted)";

function walker() {
	const s = scriptedCharacter(), rt = s.runtime as Runtime, moved: HuntPlan[] = [];
	(rt as unknown as { moveOn( plan: HuntPlan ): Promise<void>; }).moveOn = async plan => void moved.push( plan );
	return { ...s, rt, moved };
}

test("Once no route was found, the walk a fight begins anew goes to another area", () => {
	const { rt, moved, notes } = walker();
	assert.equal( noWayThere( rt, FAR ), false, "never tried" );
	noteNoWay( rt, FAR, WHY );
	assert.equal( noWayThere( rt, PLAN ), false, "another field" );
	rt.startHunt( FAR );
	assert.equal( rt.task, null, "no walk" );
	assert.deepEqual( moved, [ FAR ] );
	assert.ok( notes.some( n => /No way to \(-4023, 153\) was found/.test( n.words ) ) );
});

test("Out of time, pinned or ordered, it is walked again", () => {
	const { rt } = walker();
	noteNoWay( rt, FAR, "stopped at (-1523, 326) (time limit reached while still walking)" );
	assert.equal( noWayThere( rt, FAR ), false );
	noteNoWay( rt, FAR, "stopped at (4499, 1903): no route (sealed)" );
	assert.equal( noWayThere( rt, FAR ), false, "shut in on the way: the field is not at fault" );
	noteNoWay( rt, FAR, WHY );
	assert.equal( noWayThere( rt, { ...FAR, stay: true } ), false );
	forgetNoWay( rt );
	assert.equal( noWayThere( rt, FAR ), false );
});
