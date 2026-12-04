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
import { betterArea, speciesAround } from "./areas";
import { farmWindow, type FarmWindow, PLAIN_WINDOW } from "./farm";
import { beatenWindow } from "./field-danger";
import { savedBuild } from "./growth";
import { EASY_WINDOW, type HardFarm, judgeHard, newHardFarm } from "./hard-farm";
import { type IntFarm, intWindow, judgeKills, newIntFarm } from "./int-farm";
import { rideItem, RIDING } from "./mount";
import { fastWindow } from "./outgrown";
import {
	type FarmSpot,
	knownBetter,
	SPOT_FRESH_MS,
	SPOT_MIN_MINUTES,
	SPOT_UNDER_MOST,
	spotMonsterLevel,
	spotRate,
	spotText
} from "./spots";
import { type AreaSample, type HuntState, workingPlan } from "./runtime-shared";
import type { WorldPoint } from "./geo";
import type { AtlasEntry } from "./guide";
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
// With none of those in reach, this much lower and this far down.
const LITTLE_EASIER = { by: 1, span: 10 } as const;
// A spot's deaths, worn down by the minutes since, that still count (spots.ts).
const DIED_THERE = 0.3;
const EASIER_SPAN = 4;

// A field's rate is read over this many one-minute samples; centres this close
// are one field.
export const RATE_SAMPLES = 5;
export const SAME_AREA = 40;
// Within this of a spot hunted before, a centre lies in that field (heldField).
const HELD_NEAR = 100;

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

The monster levels to farm now: under what beat the character lately, first.
================
*/
export function farmWindowNow( this: Runtime, level: number ): FarmWindow {
	const now = Date.now(), beaten = beatenWindow( this.dangers, level, now );
	if ( fullInt( this ) ) {
		const int = intWindow( intFarmOf( this ).step );
		return beaten && beaten.above < int.above ? beaten : int;
	}
	if ( beaten ) return beaten;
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
worth their EXP (from least to most), away from what it keeps clear of. A level-69 bow
hunted a field of 1.5 million EXP a minute with its own of 2.3 an hour old 1,230
units off (play, 2026-12-03).
================
*/
export function paidMore(
	rt: Runtime,
	here: { readonly x: number; readonly y: number; },
	level: number,
	rate: number | undefined,
	// safe: no field it died in lately.
	want: { readonly most?: number; readonly least?: number; readonly share?: number; readonly safe?: boolean; } = {}
): FarmSpot | undefined {
	if ( rate === undefined ) return undefined;
	const reach = RIDING && (!!rideItem( rt.client ) || rt.mallUsable()) ? BACK_RIDE : BACK_WALK;
	const caution = rt.areaCaution(), window = rt.farmWindowNow( level );
	const most = Math.min( want.most ?? Infinity, window.beaten ? level + window.above : Infinity );
	const under = window.beaten ? window.below : SPOT_UNDER_MOST;
	return knownBetter(
		rt.spots.filter( p => {
			const monsters = spotMonsterLevel( p );
			return monsters !== undefined && level - monsters < under &&
				monsters <= most &&
				monsters >= (want.least ?? 0) && !(want.safe && p.deaths >= DIED_THERE) &&
				Math.hypot( p.x - here.x, p.y - here.y ) <= reach;
		} ),
		{
			level,
			now: Date.now(),
			here,
			rate,
			avoid: [ ...caution.avoid, ...caution.fled ],
			premium: premiumOn( rt ),
			share: want.share
		}
	);
}

// The EXP a minute this character measured at center lately, with a premium
// ticket as now.
export function rememberedRate( rt: Runtime, center: { readonly x: number; readonly y: number; } ): number | undefined {
	const spot = rt.spots.find( p =>
		Math.hypot( p.x - center.x, p.y - center.y ) <= SAME_AREA && p.exp !== undefined &&
		p.minutes >= SPOT_MIN_MINUTES && Date.now() - Date.parse( p.seenAt ) < SPOT_FRESH_MS
	);
	return spot && !!spot.premium === premiumOn( rt ) ? spotRate( spot ) : undefined;
}

/*
================
easierWindow

The levels to look for when a field whose monsters average mean costs too much:
all of them EASIER_BY lower. A level-69 bow at 11 HP potions a minute among level
70 was moved "to an easier area" of level 68-70 (play, 2026-12-03).
================
*/
export function easierWindow( level: number, mean: number, by = EASIER_BY, span = EASIER_SPAN ): FarmWindow {
	const above = Math.min( 0, Math.floor( mean - by - level ) );
	return { below: span - above, above, sweet: above, capped: true };
}

/*
================
easierArea

Where a hunt goes from a field that costs too much (its monsters average
mean): clearly weaker monsters, else a little weaker ones however far down, and
never the field's own species while others are in reach. A level-79 bow at 28%
HP was moved from two mages' field to the next of the same two, a level higher,
and died there eight seconds later (play, 2026-12-04).
================
*/
export async function easierArea(
	atlas: readonly AtlasEntry[],
	q: Parameters<typeof betterArea>[1],
	mean: number,
	reach: number,
	walks: Parameters<typeof betterArea>[2]
): ReturnType<typeof betterArea> {
	const easier = {
		...q,
		shun: new Set( [ ...(q.shun ?? []), ...speciesAround( atlas, q.current, reach ) ] )
	};
	return await betterArea( atlas, { ...easier, window: easierWindow( q.level, mean ) }, walks ) ??
		await betterArea(
			atlas,
			{ ...easier, window: easierWindow( q.level, mean, LITTLE_EASIER.by, LITTLE_EASIER.span ) },
			walks
		) ??
		await betterArea( atlas, easier, walks );
}

/*
================
heldField

Whether this character hunted the field around center for SPOT_MIN_MINUTES
lately: a death there is a mishap, in a field just reached it says what the
field is.
================
*/
export function heldField( rt: Runtime, center: { readonly x: number; readonly y: number; } ): boolean {
	return rt.spots.some( p =>
		Math.hypot( p.x - center.x, p.y - center.y ) <= HELD_NEAR && p.minutes >= SPOT_MIN_MINUTES &&
		Date.now() - Date.parse( p.seenAt ) < SPOT_FRESH_MS
	);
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

export function sampleRate( samples: readonly AreaSample[] ): number {
	const minutes = samples.reduce( ( sum, s ) => sum + s.minutes, 0 );
	return minutes > 0 ? samples.reduce( ( sum, s ) => sum + s.exp, 0 ) / minutes : 0;
}

// The EXP a minute measured at center over RATE_SAMPLES samples; undefined
// before that many.
export function measuredRate( rt: Runtime, center: WorldPoint ): number | undefined {
	const r = rt.areaRate;
	return !r || r.samples.length < RATE_SAMPLES || Math.hypot( r.x - center.x, r.y - center.y ) > SAME_AREA ?
		undefined :
		sampleRate( r.samples );
}

// The rate fields are compared by: the better of the last minutes' and the one
// this character remembers of the spot, a quarter hour's. Back on its best field
// half a minute, a level-71 bow left it for one of two nests; a level-75 one left
// 2.2 million EXP a minute after a giant had held it up for two of the last five
// (play, 2026-12-04). A field that stays thin lowers the remembered rate too.
export function knownRate( rt: Runtime, center: WorldPoint ): number | undefined {
	const now = measuredRate( rt, center ), before = rememberedRate( rt, center );
	return now === undefined ? before : Math.max( now, before ?? 0 );
}
