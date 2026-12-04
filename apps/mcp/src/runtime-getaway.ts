/*
===========================================================================

runtime-getaway.ts - the last resort: back to town, whatever strikes

Part of the runtime (runtime.ts). Which monsters are fled from, and when, is
runtime-escape.ts's.

===========================================================================
*/
import { holdsInstantReturn, nearestPlace, recallToTown } from "./actions";
import { walkTo } from "./nav";
import type { Runtime } from "./runtime";
import { struckLately } from "./runtime-escape";
import { TRIP_TIMEOUT_MS } from "./runtime-shared";

// Runs toward town while something still strikes.
const ESCAPE_RUNS = 6;
// Struck at the start of a getaway, the character runs this long before
// the return scroll: a hit cancels the teleport (playtest, 2026-11-30).
const RUN_FIRST_MS = 6000;

/*
================
getAway

A return to town, else a run toward it, again while anything still strikes:
one run of a few steps left the character standing inside the pack (play,
2026-11-29).
================
*/
export async function getAway( this: Runtime ): Promise<string> {
	let where = "";
	const struckNow = () => this.attackers().size > 0 || struckLately( this, Date.now() ).size > 0;
	for ( let run = 0; run < ESCAPE_RUNS && !this.taskAborted && !this.client.isDead(); run++ ) {
		// Struck at the start: run first, the scroll after (RUN_FIRST_MS).
		// The instant one is read at once: no blow stops it.
		const struck = run === 0 && struckNow() && !holdsInstantReturn( this.client );
		if ( !struck && await recallToTown( this.client ) ) return "read a return scroll to town";
		const town = nearestPlace( this.client, "Herbalist" );
		if ( !town ) return "no town known to run to";
		// Whatever strikes during the run, asked between its clicks.
		let hit = false;
		const r = await walkTo(
			this.client,
			this.deps.nav,
			town.at,
			struck ? RUN_FIRST_MS : TRIP_TIMEOUT_MS,
			() => (hit ||= this.attackers().size > 0, this.taskAborted)
		);
		if ( r.arrived ) return `ran to ${town.name}`;
		where = `ran as far as (${r.at.x.toFixed( 0 )}, ${r.at.y.toFixed( 0 )})`;
		// Clear only when nothing struck during the run or lately: between a
		// giant's swings no cast is open, the run read "clear of them" without
		// the scroll, and the pinned hunt began again beside the giant, which
		// killed the archer a minute later (sro-62, 2026-12-01).
		if ( !hit && !struckNow() ) return `${where}, clear of them`;
	}
	return where || "did not get away";
}
