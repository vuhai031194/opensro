/*
===========================================================================

str-attacks.test.ts - a STR build attacks with its weapon's skills only
(runtime-control.ts attackSkills). No game server needed.

===========================================================================
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { HeadlessClient } from "../src/client";
import { ChatGuard } from "../src/policy";
import { Runtime, type HuntPlan } from "../src/runtime";
import { forceSkill } from "../src/builds";

const BICHEON = 257, COLD = 273, FIRE = 275;

test("A STR build attacks with its weapon's skills; its force skills stay for their buffs", () => {
	// Owner, 2026-12-01: "Đã chơi str thì chơi full skill của weapon, ko nên dùng các skill của Force để tấn công".
	const row = ( id: number, level: number, mastery: number ) => ({
		id,
		level,
		name: `S${id}`,
		group: 0,
		spCost: 1,
		cooldownMs: 0,
		trainable: true,
		targetRequired: true,
		// The server always sends two mastery slots; a one-mastery skill has { ID: 0 } in the second
		// (skillcatalogue.go): read as a force mastery, it kept every bow skill out of a STR hunt (2026-12-06).
		masteries: [ { ID: mastery, Level: 1 }, { ID: 0, Level: 0 } ]
	});
	const client = {
		gameplay: {
			skills: [ 10, 20, 30 ],
			skillCatalog: [ row( 10, 3, BICHEON ), row( 20, 9, COLD ), row( 30, 7, FIRE ) ]
		},
		lastEventSeq: () => 0,
		note: () => 0
	};
	let stats = "str";
	const store = {
		loadRecord: () => ({ key: "custom", masteries: [ BICHEON, FIRE, COLD ], stats }),
		loadPlaybook: () => ({ rules: [] }),
		savePlaybook: () => undefined
	};
	const rt = new Runtime( {
		client: client as unknown as HeadlessClient,
		nav: null,
		chat: new ChatGuard(),
		store: store as never,
		character: "Tester"
	} );
	const plan = { skills: [] as number[] } as unknown as HuntPlan;
	assert.deepEqual( rt.attackSkills( plan ), [ 10 ] );
	assert.deepEqual( rt.attackSkills( { ...plan, skills: [ 20, 10 ] } ), [ 10 ], "named in the plan too" );
	stats = "int";
	assert.deepEqual( rt.attackSkills( plan ), [ 20, 30, 10 ], "an INT build casts its elements" );
});

test("forceSkill: an empty second mastery slot is not a force mastery", () => {
	const PACHEON = 259;
	assert.equal( forceSkill( [ { ID: PACHEON }, { ID: 0 } ] ), false, "a bow skill" );
	assert.equal( forceSkill( [ { ID: FIRE }, { ID: 0 } ] ), true, "a Fire skill" );
	assert.equal( forceSkill( [ { ID: 0 }, { ID: 0 } ] ), false );
	assert.equal( forceSkill( undefined ), false );
});
