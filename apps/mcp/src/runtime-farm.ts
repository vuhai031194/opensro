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
import { rideItem, RIDING } from "./mount";
import { fastWindow } from "./outgrown";
import { type FarmSpot, knownBetter, SPOT_UNDER_MOST, spotMonsterLevel, spotText } from "./spots";
import { type HuntState, workingPlan } from "./runtime-shared";
import type { Runtime } from "./runtime";

// After a death or a scare the next areas are no stronger for this long.
const SHAKEN_MS = 10 * 60000;
const WEAPON_SLOT = 6;
// A field of its own that paid more is gone back to from this far, in a straight
// line: ridden, 1,200 units take about three minutes.
const BACK_WALK = 900;
const BACK_RIDE = 2500;
// Too dear in potions, the next field's monsters average this much lower at
// least, and go down this many levels more.
const EASIER_BY = 2;
const EASIER_SPAN = 4;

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

// Whether a premium ticket (+100% EXP) runs.
export function premiumOn( rt: Runtime ): boolean {
	return rt.premiumStatus() !== "Premium: none";
}

/*
================
paidMore

A field this character measured lately that paid a quarter more than rate, the
one measured where it hunts now: near enough to go back to, its monsters still
worth their EXP (below most), away from what it keeps clear of. A level-69 bow
hunted a field of 1.5 million EXP a minute with its own of 2.3 an hour old 1,230
units off (play, 2026-12-03).
================
*/
export function paidMore(
	rt: Runtime,
	here: { readonly x: number; readonly y: number; },
	level: number,
	rate: number | undefined,
	most = Infinity
): FarmSpot | undefined {
	if ( rate === undefined ) return undefined;
	const reach = RIDING && (!!rideItem( rt.client ) || rt.mallUsable()) ? BACK_RIDE : BACK_WALK;
	const caution = rt.areaCaution();
	return knownBetter(
		rt.spots.filter( p => {
			const monsters = spotMonsterLevel( p );
			return monsters !== undefined && level - monsters < SPOT_UNDER_MOST && monsters <= most &&
				Math.hypot( p.x - here.x, p.y - here.y ) <= reach;
		} ),
		{
			level,
			now: Date.now(),
			here,
			rate,
			avoid: [ ...caution.avoid, ...caution.fled ],
			premium: premiumOn( rt )
		}
	);
}

/*
================
easierWindow

The levels to look for when a field whose monsters average mean costs too much:
all of them EASIER_BY lower. A level-69 bow at 11 HP potions a minute among level
70 was moved "to an easier area" of level 68-70 (play, 2026-12-03).
================
*/
export function easierWindow( level: number, mean: number ): FarmWindow {
	const above = Math.min( 0, Math.floor( mean - EASIER_BY - level ) );
	return { below: EASIER_SPAN - above, above, sweet: above, capped: true };
}

/*
================
backTo

The hunt goes back to a spot of its own that paid more.
================
*/
export function backTo( rt: Runtime, h: HuntState, spot: FarmSpot, why: string ) {
	rt.areaMovedAt = Date.now();
	rt.areaMovedLevel = rt.client.gameplay?.progression?.level ?? rt.areaMovedLevel;
	rt.client.note( "hunt", `${why}: back to a spot of yours that paid more, ${spotText( spot )}` );
	rt.startHunt( {
		...workingPlan( h ),
		center: { x: spot.x, y: spot.y, dungeon: false },
		radius: spot.radius
	} );
}
