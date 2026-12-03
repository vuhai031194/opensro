/*
===========================================================================

skill-queue-wait.test.ts - every press of the hunt's rotation reaches a
cast (runtime-combat.ts huntTick)

The server keeps one press waiting behind the open cast, and a newer
command replaces it (actionsession.go, B2CD count 2). A rotation pressed
every CAST_GAP_MS against casts of about 2.5 s lost the first skill of the
list again and again (Discord, 2026-12-02: a Lv33 INT spear never cast
Lightning Storm). No game server needed: a scripted one stands in.

===========================================================================
*/
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import type { HuntPlan } from "../src/runtime";
import { TICK_MS, PLAN, scriptedCharacter } from "./reflex-fixture";

// The reported rotation: Lightning Storm, Fire nuke, a third attack.
const STORM = 121, FIRE = 138, THIRD = 1311;
const COOLDOWNS = new Map( [ [ STORM, 6000 ], [ FIRE, 4000 ], [ THIRD, 3000 ] ] );
// Preparing 1000 + casting 500 + action 1000 ms (skilldata columns 11-13).
const CAST_MS = 2500;
const FIGHT_MS = 40000;

/*
================
scriptedServer

Opens one cast at a time; a skill press while one is open waits in the
single slot, and any newer skill press or attack replaces it.
================
*/
function scriptedServer( gameplay: Record<string, unknown> ) {
	let openUntil = 0, waiting: { skill: number; sinceMs: number; } | undefined;
	const casts: number[] = [], replaced: number[] = [];
	const cooldowns = new Map<number, { skill: number; group: number; startedAtMs: number; durationMs: number; }>();
	const publish = () => {
		gameplay.skillQueue = waiting;
		gameplay.skillCooldowns = [ ...cooldowns.values() ];
	};
	const open = ( skill: number, now: number ) => {
		casts.push( skill );
		openUntil = now + CAST_MS;
		cooldowns.set( skill, { skill, group: 0, startedAtMs: now, durationMs: COOLDOWNS.get( skill ) ?? 0 } );
	};
	return {
		casts,
		replaced,
		receive( command: { kind: string; skillId?: number; }, now: number ) {
			if ( command.kind !== "skill" && command.kind !== "attack" ) return;
			if ( now >= openUntil ) {
				if ( command.skillId !== undefined ) open( command.skillId, now );
				return publish();
			}
			if ( waiting ) replaced.push( waiting.skill );
			waiting = command.skillId === undefined ? undefined : { skill: command.skillId, sinceMs: now };
			publish();
		},
		step( now: number ) {
			if ( waiting && now >= openUntil ) {
				open( waiting.skill, openUntil );
				waiting = undefined;
			}
			publish();
		}
	};
}

test("The first skill of the rotation casts each time it is ready", () => {
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime } = scriptedCharacter();
		const gameplay = client.gameplay as Record<string, unknown>;
		gameplay.skills = [ STORM, FIRE, THIRD ];
		gameplay.skillCatalog = [
			[ STORM, "SKILL_CH_LIGHTNING_STORM_A_01" ],
			[ FIRE, "SKILL_CH_FIRE_GIGONGSUL_A_01" ],
			[ THIRD, "SKILL_CH_LIGHTNING_GIGONGSUL_A_01" ]
		].map( ( [id, name] ) => ({
			id,
			name,
			level: 1,
			group: id,
			trainable: true,
			targetRequired: true,
			cooldownMs: COOLDOWNS.get( id as number )
		}) );
		const server = scriptedServer( gameplay );
		const target = {
			gid: 5,
			kind: "monster",
			name: "M5",
			level: 1,
			hp: 100000,
			maxHp: 100000,
			pos: { x: 6550, y: 1510, dungeon: false },
			search: "m5",
			raw: {}
		};
		const scripted = client as unknown as Record<string, unknown>;
		scripted.tracked = () => [ target ];
		Object.defineProperty( scripted, "simTimeMs", { get: () => Date.now() } );
		const send = client.command.bind( client );
		scripted.command = ( command: { kind: string; skillId?: number; } ) => {
			server.receive( command, Date.now() );
			return send( command );
		};
		runtime.startHunt( { ...PLAN, skills: [ STORM, FIRE, THIRD ] } as unknown as HuntPlan, false );
		runtime.start();
		const inner = runtime as unknown as { hunt: { target: number; targetSince: number; }; };
		inner.hunt.target = target.gid;
		inner.hunt.targetSince = Date.now();
		for ( let t = 0; t < FIGHT_MS; t += TICK_MS ) {
			// Something hits the monster every tick: the hunt sees no stall.
			target.hp--;
			server.step( Date.now() );
			mock.timers.tick( TICK_MS );
		}
		runtime.stop();
		assert.deepEqual( server.replaced, [], "no press is replaced while it waits" );
		// Ready every 6 s and cast within one open cast after.
		const storms = server.casts.filter( s => s === STORM ).length;
		assert.ok(
			storms >= FIGHT_MS / (COOLDOWNS.get( STORM )! + CAST_MS) - 1,
			`Lightning Storm cast ${storms} times`
		);
	} finally {
		mock.timers.reset();
	}
});

test("A waiting press that never clears does not stop the fight", () => {
	mock.timers.enable( { apis: [ "setInterval", "Date" ], now: 1_000_000 } );
	try {
		const { client, runtime, commands } = scriptedCharacter();
		const gameplay = client.gameplay as Record<string, unknown>;
		gameplay.skills = [ FIRE ];
		gameplay.skillCatalog = [ {
			id: FIRE,
			name: "SKILL_CH_FIRE_GIGONGSUL_A_01",
			level: 1,
			group: FIRE,
			trainable: true,
			targetRequired: true
		} ];
		const target = {
			gid: 5,
			kind: "monster",
			name: "M5",
			level: 1,
			hp: 1000,
			pos: { x: 6550, y: 1510, dungeon: false },
			raw: {}
		};
		const scripted = client as unknown as Record<string, unknown>;
		scripted.tracked = () => [ target ];
		Object.defineProperty( scripted, "simTimeMs", { get: () => Date.now() } );
		runtime.startHunt( { ...PLAN, skills: [ FIRE ] } as unknown as HuntPlan, false );
		runtime.start();
		const inner = runtime as unknown as { hunt: { target: number; targetSince: number; }; };
		inner.hunt.target = target.gid;
		inner.hunt.targetSince = Date.now();
		gameplay.skillQueue = { skill: STORM, sinceMs: Date.now() };
		const pressed = () => commands.filter( c => c.kind === "skill" ).length;
		for ( let t = 0; t < 4000; t += TICK_MS ) {
			target.hp--;
			mock.timers.tick( TICK_MS );
		}
		assert.equal( pressed(), 0, "a fresh wait holds the rotation" );
		for ( let t = 0; t < 2000; t += TICK_MS ) {
			target.hp--;
			mock.timers.tick( TICK_MS );
		}
		assert.ok( pressed() > 0, "a stale one does not" );
		runtime.stop();
	} finally {
		mock.timers.reset();
	}
});
