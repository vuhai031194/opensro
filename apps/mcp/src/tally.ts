/*
===========================================================================

tally.ts - what a session spent: mall buys, silk, speed items, gacha draws

The places that spend count here, per client; the session record
(metrics.ts) takes the difference since its start, and telemetry sends it
(owner, 2026-11-30: the telemetry should tell silk, mall buys, speed items
and gacha draws). Counts only: no item names, no account.

===========================================================================
*/
import type { HeadlessClient } from "./client";

export type TallyKey = "mallBuys" | "mallSilk" | "speedItems" | "gachaDraws";

export type Tallies = Readonly<Record<TallyKey, number>>;

const NONE: Tallies = { mallBuys: 0, mallSilk: 0, speedItems: 0, gachaDraws: 0 };
const counts = new WeakMap<HeadlessClient, Record<TallyKey, number>>();

/*
================
tally

Count amount more of key for this client.
================
*/
export function tally( c: HeadlessClient, key: TallyKey, amount = 1 ) {
	const own = counts.get( c ) ?? { ...NONE };
	own[key] += amount;
	counts.set( c, own );
}

/*
================
talliesOf

The client's counts so far (zero for a client that spent nothing).
================
*/
export function talliesOf( c: HeadlessClient ): Tallies {
	return { ...(counts.get( c ) ?? NONE) };
}
