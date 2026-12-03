/*
===========================================================================

runtime-farm.ts - the monster levels the hunt farms now

Part of the runtime (runtime.ts): the window of farm.ts for the gear worn,
moved by what the latest kills said: a full-INT build's ceiling
(int-farm.ts), easier fields for a build whose kills take many casts
(hard-farm.ts), and higher ones while the character levels fast
(outgrown.ts).

===========================================================================
*/
import { farmWindow, type FarmWindow, PLAIN_WINDOW } from "./farm";
import { savedBuild } from "./growth";
import { EASY_WINDOW, type HardFarm, judgeHard, newHardFarm } from "./hard-farm";
import { type IntFarm, intWindow, judgeKills, newIntFarm } from "./int-farm";
import { fastWindow } from "./outgrown";
import type { Runtime } from "./runtime";

// After a death or a scare the next areas are no stronger for this long.
const SHAKEN_MS = 10 * 60000;
const WEAPON_SLOT = 6;

const intFarms = new WeakMap<Runtime, IntFarm>();
const hardFarms = new WeakMap<Runtime, HardFarm>();

function intFarmOf( rt: Runtime ): IntFarm {
	const farm = intFarms.get( rt ) ?? newIntFarm();
	intFarms.set( rt, farm );
	return farm;
}

function hardFarmOf( rt: Runtime ): HardFarm {
	const farm = hardFarms.get( rt ) ?? newHardFarm();
	hardFarms.set( rt, farm );
	return farm;
}

function fullInt( rt: Runtime ): boolean {
	return savedBuild( rt.deps.store, rt.deps.character )?.stats === "int";
}

/*
================
judgeFarm

The latest kills read for the levels to farm, a change told.
================
*/
export function judgeFarm( rt: Runtime, level: number ) {
	const c = rt.client, kills = c.normalKills ?? [], count = c.normalKillCount ?? 0;
	const weapon = c.gameplay?.inventory?.find( i => i.slot === WEAPON_SLOT )?.codename;
	const why = fullInt( rt ) ?
		judgeKills( intFarmOf( rt ), kills, count, level ) :
		judgeHard( hardFarmOf( rt ), kills, count, level, weapon );
	if ( why ) c.note( "hunt", why );
}

/*
================
farmWindowNow

The monster levels to farm now.
================
*/
export function farmWindowNow( this: Runtime, level: number ): FarmWindow {
	if ( fullInt( this ) ) return intWindow( intFarmOf( this ).step );
	const now = Date.now();
	const geared = farmWindow( this.client.gameplay?.inventory ?? [], level, this.deathTimes, now, this.scares );
	const window = geared === PLAIN_WINDOW && hardFarmOf( this ).easy ? EASY_WINDOW : geared;
	// A death or a scare lately: no reaching up.
	const shaken = [ ...this.deathTimes, ...this.scares ].some( t => now - t < SHAKEN_MS );
	return shaken ? window : fastWindow( window, this.pace.ahead( now ) );
}
