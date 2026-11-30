/*
===========================================================================

dead-cast.test.ts - a cast refused around a death benches no skill
(runtime-combat.ts skillRefused, refusals.ts Bench.forget). No game server
needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { Bench } from "../src/refusals";
import { skillRefused } from "../src/runtime-combat";

test("A cast refused while dead is not held against the skill", () => {
	let touched = 0;
	const runtime = {
		lastCastSkill: 7,
		client: { isDead: () => true, localVitals: () => ({ hp: 0 }) },
		pressHeldUntil: { delete: () => ++touched, set: () => ++touched, get: () => 0 }
	} as unknown as ThisParameterType<typeof skillRefused>;
	skillRefused.call( runtime, 1000, 3 );
	assert.equal( touched, 0 );
});

test("A death lifts the skill benches and nothing else", () => {
	const bench = new Bench(), still = () => "";
	bench.put( "skill:7", 100000 );
	bench.put( "item:X", 100000 );
	bench.forget( "skill:" );
	assert.equal( bench.benched( "skill:7", 1, still ), false );
	assert.equal( bench.benched( "item:X", 1, still ), true );
});
