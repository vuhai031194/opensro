/*
===========================================================================

trouble.test.ts - places one character found deadly or impassable warn
the others on the shard (store.ts troubleSpots, runtime-escape.ts)

===========================================================================
*/
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HeadlessClient } from "../src/client";
import { ChatGuard } from "../src/policy";
import { Runtime } from "../src/runtime";
import { deadlySpecies, deathsAround, fallingFast, kiteFailing, noteTrouble, seatHunt } from "../src/runtime-escape";
import { Store } from "../src/store";
import { toWorld } from "../src/geo";
import type { HuntPlan } from "../src/runtime";
import { holdField, PLAN, scriptedCharacter } from "./reflex-fixture";

function character( store: Store, name: string ): Runtime {
	const client = { gameplay: null, lastEventSeq: () => 0 } as unknown as HeadlessClient;
	return new Runtime( { client, nav: null, chat: new ChatGuard(), store, character: name } );
}

test("One character's death on the way and stuck walk warn another; old spots lapse", () => {
	// Playtest, 2026-11-30: two archers died on one walk six minutes apart.
	const dir = mkdtempSync( join( tmpdir(), "sro-trouble-" ) );
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const store = new Store( dir );
		const first = character( store, "AI_N21B" ), second = character( store, "AI_N21A" );
		noteTrouble( first, { x: 1600, y: 0 }, "death" );
		noteTrouble( first, { x: 874, y: 123 }, "stuck" );
		const caution = second.areaCaution();
		assert.deepEqual( caution.fled.map( f => [ f.x, f.y ] ), [ [ 1600, 0 ] ], "a death is a danger" );
		assert.ok( caution.avoid.some( p => p.x === 874 && p.y === 123 ), "a stuck walk's area is avoided" );
		// The one who found them keeps them as its own, not twice.
		assert.equal( first.areaCaution().fled.length, 1 );
		// A ranked species that killed is left alone by everyone (a giant spider, playtest 2026-11-30).
		noteTrouble( first, { x: 2000, y: 500 }, "deadly", 1977 );
		assert.ok( deadlySpecies( first ).has( 1977 ) );
		// The others read the shared file once a minute.
		mock.timers.tick( 61000 );
		assert.ok( deadlySpecies( second ).has( 1977 ) );
		mock.timers.tick( 7 * 60 * 60000 );
		const later = character( store, "AI_N12A" ).areaCaution();
		assert.equal( later.fled.length, 0, "six hours on, the spot no longer counts" );
	} finally {
		mock.timers.reset();
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("A pack on the way only makes the fields by it risky, lapses sooner, and repeats read as one spot", () => {
	// Playtest, 2026-11-30: 87 shared spots in two hours, 52 of them packs, walled off the fields near Donwhang.
	const dir = mkdtempSync( join( tmpdir(), "sro-pack-" ) );
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const store = new Store( dir );
		const blade = character( store, "AI_Blade" ), nuke = character( store, "AI_SwdNuke" );
		noteTrouble( blade, { x: 2322, y: 469 }, "pack" );
		mock.timers.tick( 1000 );
		noteTrouble( blade, { x: 2350, y: 480 }, "pack" );
		noteTrouble( blade, { x: 3000, y: 469 }, "stuck" );
		noteTrouble( blade, { x: 3030, y: 469 }, "stuck" );
		for ( const rt of [ blade, nuke ] ) {
			const caution = rt.areaCaution();
			assert.deepEqual(
				caution.risky.map( s => [ s.x, s.y ] ),
				[ [ 2350, 480 ] ],
				"two packs 30 units apart are one"
			);
			assert.equal( caution.fled.length, 0, "a pack is not a place fled from" );
			assert.ok( caution.avoid.every( p => p.x !== 2322 && p.x !== 2350 ), "nor one kept away from" );
		}
		assert.equal( nuke.areaCaution().avoid.length, 1, "two stuck walks 30 units apart are one" );
		mock.timers.tick( 91 * 60000 );
		const later = character( store, "AI_SwdStr" ).areaCaution();
		assert.equal( later.risky.length, 0, "ninety minutes on, the pack is gone" );
		assert.equal( later.avoid.length, 1, "the stuck walk still counts" );
	} finally {
		mock.timers.reset();
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("Where one character hunts is crowd for the others, not for itself; an old seat lapses", () => {
	// Playtest, 2026-11-30: three AIs on one field thinned it to under five kills a minute.
	const dir = mkdtempSync( join( tmpdir(), "sro-seat-" ) );
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const store = new Store( dir );
		const first = character( store, "AI_Blade" ), second = character( store, "AI_SwdNuke" );
		seatHunt( first, { x: 4100, y: 2000 }, 80, true );
		assert.deepEqual( second.areaCaution().crowd.map( s => [ s.x, s.y, s.radius ] ), [ [ 4100, 2000, 80 ] ] );
		assert.equal( first.areaCaution().crowd.length, 0 );
		mock.timers.tick( 21 * 60000 );
		assert.equal( second.areaCaution().crowd.length, 0, "a seat not refreshed for 20 minutes is gone" );
	} finally {
		mock.timers.reset();
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("The deaths of the last hour around a field are counted for a pinned hunt", () => {
	// Playtest, 2026-11-30: a hybrid pinned to a field with seven deaths died five more times there.
	const now = 10_000_000;
	const spot = ( x: number, ago: number, kind = "death" ) => ({ x, y: -320, at: now - ago, kind, who: "AI_N12A" });
	const spots = [
		spot( 368, 60000 ),
		spot( 380, 120000 ),
		spot( 368, 2 * 60 * 60000 ),
		spot( 900, 60000 ),
		spot( 370, 1000, "pack" )
	];
	assert.deepEqual( deathsAround( spots, { x: 368, y: -320 }, 80, now ).map( s => s.x ), [ 368, 380 ] );
});

test("A ranked species that killed anyone is shunned by every character's area search", () => {
	// Playtest, 2026-11-30: a blade died to one giant species on one field twice in ten minutes.
	const dir = mkdtempSync( join( tmpdir(), "sro-deadly-" ) );
	try {
		const store = new Store( dir );
		noteTrouble( character( store, "AI_SwdNuke" ), { x: 1813, y: 648 }, "deadly", 1978 );
		assert.ok( character( store, "AI_GlvStr" ).areaCaution().shun.has( 1978 ) );
	} finally {
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("HP that would be gone within eight seconds at its rate is falling fast; a slow loss is not", () => {
	// Playtest, 2026-11-30: two giant archers killed a 1,230-HP nuker in 9 s with no low-HP step between.
	let hp = 1230;
	const rt = { client: { localVitals: () => ({ hp, maxHp: 1230 }) } } as unknown as Runtime;
	assert.equal( fallingFast( rt, 0 ), false, "one sample says nothing" );
	hp = 1000;
	assert.equal( fallingFast( rt, 1000 ), true, "230 a second: gone in about 4 s" );
	const slow = { client: { localVitals: () => ({ hp, maxHp: 4000 }) } } as unknown as Runtime;
	hp = 3000;
	fallingFast( slow, 0 );
	hp = 2950;
	assert.equal( fallingFast( slow, 2000 ), false, "25 a second: two minutes left" );
});

test("A second death by one spot on the way to a pinned area stops the hunt; the spot warns the others", () => {
	// sro-94, 2026-11-30: a level-84 archer died twice in 26 minutes at one dock on the way to its pinned Mt. Roc
	// field, and the runtime started the same walk a third time.
	const dir = mkdtempSync( join( tmpdir(), "sro-way-" ) );
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const store = new Store( dir );
		const { runtime, state, notes } = scriptedCharacter( store );
		const inner = runtime as unknown as {
			deathReflex( plan: HuntPlan ): void;
			recovery: { plan: unknown; } | null;
		};
		const plan = { ...PLAN, center: { x: -4253, y: -1223, dungeon: false }, radius: 60, targets: [ "Roc" ] };
		state.at = { x: -4084, y: -1158 };
		inner.deathReflex( plan );
		assert.equal( inner.recovery?.plan, plan, "the first death goes back" );
		assert.ok( character( store, "AI_N21A" ).areaCaution().fled.some( f => f.x === -4084 ), "the spot is shared" );
		// Past the half hour of deaths that ends a pinned hunt by itself.
		mock.timers.tick( 31 * 60000 );
		state.at = { x: -4089, y: -1160 };
		inner.deathReflex( plan );
		assert.equal( inner.recovery?.plan, null, "no third walk that way" );
		assert.ok( notes.some( n => n.kind === "hunt-stopped" && /near \(-4089, -1160\)/.test( n.words ) ) );
	} finally {
		mock.timers.reset();
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("A kite held low counts on through a potion's lift short of half HP; half HP ends the count", () => {
	// sro-94, 2026-12-01: a level-86 nuker leaving a giant went from 19% to dead in 18 s, and no flee to town began.
	const rt = {} as Runtime;
	assert.equal( kiteFailing( rt, 19, 0 ), false );
	assert.equal( kiteFailing( rt, 40, 3000 ), false, "a lift to 40%" );
	assert.equal( kiteFailing( rt, 11, 6000 ), false );
	assert.equal( kiteFailing( rt, 19, 10000 ), true, "ten seconds since 19%: to town" );
	const back = {} as Runtime;
	kiteFailing( back, 19, 0 );
	kiteFailing( back, 55, 3000 );
	assert.equal( kiteFailing( back, 30, 10000 ), false, "HP back over half began a new count" );
});

test("A second death in one area within the hour goes to an easier area, though past the half hour", () => {
	// sro-94, 2026-12-01: a level-85 archer went back to its Mt. Roc field after each of three deaths that evening.
	const dir = mkdtempSync( join( tmpdir(), "sro-again-" ) );
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const store = new Store( dir );
		const { runtime, notes } = scriptedCharacter( store );
		const inner = runtime as unknown as {
			deathReflex( plan: HuntPlan ): void;
			recovery: { plan: unknown; easier?: boolean; } | null;
		};
		const plan = { ...PLAN, ranks: [ "champion" ] };
		holdField( runtime, plan.center );
		// Another character's death there is its own.
		noteTrouble( character( store, "AI_Other" ), plan.center, "death" );
		inner.deathReflex( plan );
		assert.equal( inner.recovery?.plan, plan );
		assert.ok( !inner.recovery?.easier, "the first death goes back" );
		mock.timers.tick( 40 * 60000 );
		inner.deathReflex( plan );
		assert.equal( inner.recovery?.easier, true, "the second, 40 minutes on, does not" );
		assert.ok( notes.some( n => /Died again hunting around \(6543, 1513\): .*an easier area/.test( n.words ) ) );
	} finally {
		mock.timers.reset();
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("A patrol passes over ring points past a ranked monster the hunt leaves alone", () => {
	// sro-94, 2026-12-01: an archer on a champion hunt died on patrol at Mt. Roc with a giant Antelope by.
	const { client, runtime } = scriptedCharacter();
	const inner = runtime as unknown as {
		hunt: { idleSince: number; patrolIndex: number; } | null;
		patrolTick( h: object, here: object, height: number, now: number ): void;
	};
	// Ring point 0 lies east of the centre, point 1 north-east: both walks pass the monster.
	let rank = "giant";
	(client as unknown as Record<string, unknown>).tracked = () => [
		{ gid: 9, kind: "monster", name: "Antelope", rank, hp: 900, pos: { x: 6575, y: 1513 }, raw: { refObjId: 5 } }
	];
	const here = { x: 6540, y: 1510, dungeon: false };
	runtime.startHunt( { ...PLAN, ranks: [ "champion" ] }, false );
	inner.hunt!.idleSince = Date.now() - 10000;
	inner.patrolTick( inner.hunt!, here, 0, Date.now() );
	assert.equal( inner.hunt?.patrolIndex, 2 );
	rank = "champion";
	runtime.startHunt( { ...PLAN, ranks: [ "champion" ] }, false );
	inner.hunt!.idleSince = Date.now() - 10000;
	inner.patrolTick( inner.hunt!, here, 0, Date.now() );
	assert.equal( inner.hunt?.patrolIndex, 0, "a rank the hunt fights is no reason" );
	runtime.stop();
});

test("An alive unique of the character's level or above makes the fields by it places fled from", () => {
	// sro-94, 2026-11-30: Demon Shaitan (level 90) was alive in Mt. Roc when a level-84 archer died there twice.
	const dir = mkdtempSync( join( tmpdir(), "sro-unique-" ) );
	try {
		const row = ( name: string, level: number, alive: boolean ) => ({
			refObjId: level,
			name,
			level,
			regionId: 25000,
			alive,
			diedAtMs: 0,
			killer: ""
		});
		let level = 84;
		const client = {
			gameplay: {
				progression: {
					get level() {
						return level;
					}
				},
				uniqueStatus: {
					rows: [ row( "Shaitan", 90, true ), row( "Tiger Girl", 60, true ), row( "Uruchi", 95, false ) ]
				}
			},
			lastEventSeq: () => 0
		} as unknown as HeadlessClient;
		const rt = new Runtime( {
			client,
			nav: null,
			chat: new ChatGuard(),
			store: new Store( dir ),
			character: "Zin"
		} );
		const centre = toWorld( 25000, 960, 960 );
		assert.deepEqual( rt.areaCaution().fled.map( f => [ Math.round( f.x ), Math.round( f.y ) ] ), [ [
			Math.round( centre.x ),
			Math.round( centre.y )
		] ] );
		level = 91;
		assert.equal( rt.areaCaution().fled.length, 0, "a unique under the character is sro-elite's call" );
	} finally {
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("A death writes the half minute of journal before it to the data folder, the last five kept", () => {
	// sro-62, 2026-12-01: a nuker sat 27 s at 18% HP before it died; its next session's new process had no journal.
	const dir = mkdtempSync( join( tmpdir(), "sro-deaths-" ) );
	mock.timers.enable( { apis: [ "Date" ], now: 1_000_000 } );
	try {
		const store = new Store( dir );
		const { client, runtime } = scriptedCharacter( store );
		const events = client.events as { seq: number; at: number; kind: string; text: string; }[];
		events.push(
			{ seq: 1, at: 1_000_000 - 40000, kind: "hunt", text: "too early" },
			{ seq: 2, at: 1_000_000 - 20000, kind: "hunt", text: "HP falling fast (52%) with 4 monsters striking" },
			{ seq: 3, at: 1_000_000, kind: "death", text: "You died." }
		);
		const inner = runtime as unknown as { deathReflex( plan: HuntPlan ): void; };
		// Each a death of its own; asked twice, one is kept once.
		for ( let n = 0; n < 6; n++ ) {
			if ( n ) events.push( { seq: 3 + n, at: 1_000_000, kind: "death", text: "You died." } );
			inner.deathReflex( PLAN );
			inner.deathReflex( PLAN );
		}
		const kept = store.loadRecord<{ at: number; where: { x: number; y: number; }; lead: string[]; }[]>(
			"deaths",
			"Tester"
		)!;
		assert.equal( kept.length, 5, "the last five" );
		assert.deepEqual( kept[0]!.where, { x: 6540, y: 1510 } );
		assert.ok( !kept[0]!.lead.some( l => l.startsWith( "#1 " ) ), "30 s back, not 40" );
		assert.match( kept[0]!.lead[0]!, /^#2 \d\d:\d\d:\d\d \[hunt\] HP falling fast/ );
	} finally {
		mock.timers.reset();
		rmSync( dir, { recursive: true, force: true } );
	}
});

test("A death outside a hunt, during a getaway, is written too", () => {
	// sro-62, 2026-12-01: a nuker died while getting away, the hunt already stopped, and no record was written.
	const dir = mkdtempSync( join( tmpdir(), "sro-deaths-" ) );
	try {
		const store = new Store( dir );
		const { client, runtime, state } = scriptedCharacter( store );
		const events = client.events as { seq: number; at: number; kind: string; text: string; }[];
		events.push( { seq: 1, at: Date.now(), kind: "death", text: "You died." } );
		state.dead = true;
		const inner = runtime as unknown as { recoveryTick(): void; };
		inner.recoveryTick();
		inner.recoveryTick();
		assert.equal( store.loadRecord<unknown[]>( "deaths", "Tester" )?.length, 1, "once" );
	} finally {
		rmSync( dir, { recursive: true, force: true } );
	}
});
