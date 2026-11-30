/*
===========================================================================

hunt-upkeep.test.ts - the buffs a hunt keeps up, and monsters left for walls

Split from reflex-hunt.test.ts. The runtime runs against the scripted
character of reflex-fixture.ts. No game server needed.

===========================================================================
*/
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { MASTERY } from "../src/guide";
import { type HuntPlan } from "../src/runtime";
import { TICK_MS, PLAN, scriptedCharacter } from "./reflex-fixture";

// A full INT archer's learned rows: two imbues, a defence buff, a heal and a shield buff beside the bow.
function buffedArcher() {
	const scripted = scriptedCharacter();
	const row = ( id: number, name: string, extra: object = {} ) => ({
		id,
		name,
		group: id,
		level: 1,
		trainable: true,
		targetRequired: false,
		masteries: [],
		...extra
	});
	Object.assign( scripted.client.gameplay, {
		skills: [ 90, 93, 127, 143, 1370 ],
		skillCatalog: [
			row( 90, "SKILL_CH_COLD_GIGONGTA_A_01" ),
			row( 93, "SKILL_CH_COLD_GANGGI_A_01" ),
			row( 127, "SKILL_CH_FIRE_SHIELD_A_01", {
				admit: { weaponKinds: [ 255, 255 ], reqi: { all: false, pairs: [ [ 4, 1 ] ] } }
			} ),
			row( 143, "SKILL_CH_WATER_SELFHEAL_A_01" ),
			row( 1370, "SKILL_CH_FIRE_GIGONGTA_A_02", { cooldownMs: 5000 } )
		]
	} );
	const build = { key: "custom", masteries: [ MASTERY.pacheon, MASTERY.fire, MASTERY.cold ], stats: "int" };
	Object.assign( (scripted.runtime as unknown as { deps: object; }).deps, {
		store: {
			loadRecord: ( kind: string ) => kind === "builds" ? build : undefined,
			saveRecord: () => {},
			savePlaybook: () => {}
		}
	} );
	return scripted;
}

test("A hunt that names no buff keeps the learned ones up: the build's imbue, no heal, no shield", () => {
	// Play, 2026-11-28: every hunt was started without a buff list and an INT archer fought a day with no imbue.
	const { runtime } = buffedArcher();
	const inner = runtime as unknown as { usableBuffs( plan: HuntPlan ): number[]; };
	assert.deepEqual( inner.usableBuffs( PLAN ).sort( ( a, b ) => a - b ), [ 93, 1370 ] );
	// A plan that names its buffs keeps to them.
	assert.deepEqual( inner.usableBuffs( { ...PLAN, buffs: [ 93 ] } ), [ 93 ] );
});

test("A lapsed imbue is cast again in the middle of a fight", () => {
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime, commands } = buffedArcher();
		runtime.startHunt( { ...PLAN, targets: [], avoid: [], ranks: [], maxLevelAbove: 5 }, false );
		const tiger = {
			gid: 5,
			kind: "monster",
			name: "Tiger",
			level: 1,
			hp: 80,
			pos: { x: 6550, y: 1520, dungeon: false },
			search: "tiger",
			raw: {}
		};
		(client as unknown as Record<string, unknown>).tracked = () => [ tiger ];
		const inner = runtime as unknown as {
			hunt: { target: number; targetSince: number; };
			huntTick( h: object ): void;
		};
		inner.hunt.target = 5;
		inner.hunt.targetSince = Date.now();
		const imbues = () => commands.filter( c => (c as { skillId?: number; }).skillId === 1370 ).length;
		mock.timers.tick( TICK_MS );
		inner.huntTick( inner.hunt );
		assert.equal( imbues(), 1 );
		// While it runs, no second press.
		Object.assign( client.gameplay, { buffSlots: [ { state: "active", effect: { skill: 1370 } } ] } );
		mock.timers.tick( 6000 );
		tiger.hp--;
		inner.huntTick( inner.hunt );
		assert.equal( imbues(), 1 );
		// Lapsed after its five seconds: pressed again without leaving the target.
		Object.assign( client.gameplay, { buffSlots: [] } );
		mock.timers.tick( TICK_MS );
		tiger.hp--;
		inner.huntTick( inner.hunt );
		assert.equal( imbues(), 2 );
		assert.equal( inner.hunt.target, 5 );
	} finally {
		mock.timers.reset();
	}
});

test("Monsters left for a wall neither stop a walk nor are picked again", () => {
	// Play, 2026-11-29: a walk surrounded by monsters behind a ledge stopped to fight them every second,
	// hit none of them and never moved.
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime } = scriptedCharacter();
		const ghost = ( gid: number, x: number ) => ({
			gid,
			kind: "monster",
			name: `G${gid}`,
			level: 23,
			hp: 80,
			pos: { x, y: 1510, dungeon: false },
			search: `g${gid}`,
			raw: {}
		});
		(client as unknown as Record<string, unknown>).tracked = () => [ ghost( 5, 6542 ) ];
		const inner = runtime as unknown as {
			hitAt: number;
			walledUntil: Map<number, number>;
			hunt: object;
			underAttack(): boolean;
			pickTarget( all: object[], here: object, h: object, level: number ): { gid: number; } | undefined;
		};
		inner.hitAt = Date.now();
		assert.equal( inner.underAttack(), true );
		inner.walledUntil.set( 5, Date.now() + 30000 );
		assert.equal( inner.underAttack(), false );
		runtime.startHunt( { ...PLAN, targets: [], avoid: [], ranks: [], maxLevelAbove: 99 }, false );
		const here = { x: 6540, y: 1510, dungeon: false };
		const all = [ ghost( 5, 6542 ), ghost( 6, 6560 ) ];
		assert.equal( inner.pickTarget( all, here, inner.hunt, 29 )?.gid, 6 );
		// The mark lapses: it may be tried again.
		mock.timers.tick( 31000 );
		assert.equal( inner.pickTarget( all, here, inner.hunt, 29 )?.gid, 5 );
		runtime.stopHunt( "test over" );
	} finally {
		mock.timers.reset();
	}
});
