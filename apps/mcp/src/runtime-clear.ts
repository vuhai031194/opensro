/*
===========================================================================

runtime-clear.ts - gear in the storage that no longer fits is sold

The account storage stood full of the seal gear of degrees long outgrown and
nothing more could be kept (owner, 2026-11-29: judge what no longer fits and
sell it to make room; elixirs are kept). The pieces come out as the bag
holds them, are sold at the smith, and what waits in the bag is stored.

===========================================================================
*/
import { closeNpc, goToNpc, openShop } from "./actions";
import { savedBuild } from "./growth";
import { sellJunk, storeAway, takeObsolete } from "./outfit";
import type { Runtime } from "./runtime";
import { TRIP_TIMEOUT_MS } from "./runtime-shared";
import { openStorage } from "./storage";

// Rounds of taking out a bag's worth and selling it.
const CLEAR_ROUNDS = 5;
const SMITH = "Blacksmith";

/*
================
cleanStorage

Take the outgrown gear out and sell it, round by round, then store what the
bag holds. The report of the errand.
================
*/
export async function cleanStorage( this: Runtime ): Promise<string> {
	const c = this.client, abort = () => this.taskAborted;
	const build = savedBuild( this.deps.store, this.deps.character );
	let taken = 0, sold = 0, gold = 0;
	const problems: string[] = [];
	for ( let round = 0; round < CLEAR_ROUNDS && !abort(); round++ ) {
		await openStorage( c, this.deps.nav, abort );
		this.rememberStorage();
		const out = await takeObsolete( c, build, abort );
		closeNpc( c );
		if ( out.refused ) problems.push( out.refused );
		if ( !out.count ) break;
		taken += out.count;
		await goToNpc( c, this.deps.nav, { name: SMITH }, TRIP_TIMEOUT_MS, abort );
		await openShop( c );
		const sale = await sellJunk( c, build, false );
		closeNpc( c );
		sold += sale.count;
		gold += sale.gold;
		if ( sale.refused ) {
			problems.push( `not sold: ${sale.refused}` );
			break;
		}
	}
	if ( taken && !abort() ) {
		await openStorage( c, this.deps.nav, abort );
		const kept = await storeAway( c, build, abort );
		this.rememberStorage();
		if ( kept.count ) problems.push( `stored ${kept.count} items` );
		closeNpc( c );
	}
	return [
		taken ?
			`Cleared ${taken} outgrown pieces from the storage, sold ${sold} items for ${gold} gold` :
			"Nothing in the storage is outgrown",
		...problems
	].join( "; " );
}
