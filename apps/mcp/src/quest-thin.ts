/*
===========================================================================

quest-thin.ts - a quest's field with too few monsters gives way to its next

A thin field sent the hunt back to one remembered from before, and ten seconds
later the quest called it out again to another nest of its monsters, a scroll
and two walks for nothing (play, 2026-12-04). With a running quest's monsters
here, the next of their nests is the field to go to.

===========================================================================
*/
import { fmtPoint } from "./context";
import { autoQuests, questHunt } from "./quest-duty";
import { type HuntState, workingPlan } from "./runtime-shared";
import type { Runtime } from "./runtime";
import { type FarmSpot, spotText } from "./spots";

/*
================
moveFromThin

On to the quest's next field, or else to the remembered spot. True when the
hunt has moved; asked of the quests first, it moves a moment later.
================
*/
export function moveFromThin( rt: Runtime, h: HuntState, thin: string, spot: FarmSpot ): boolean {
	const toSpot = () => {
		rt.client.note( "hunt", `${thin}: moving to the remembered farm spot ${spotText( spot )}` );
		rt.startHunt( { ...h.plan, center: { x: spot.x, y: spot.y, dungeon: false }, radius: spot.radius } );
	};
	const cat = rt.deps.quests;
	if ( !cat || rt.pace.fast( Date.now() ) || !autoQuests( rt.deps.store, rt.deps.character ) ) {
		toSpot();
		return true;
	}
	const here = () => rt.hunt === h && !rt.task && !rt.held();
	void rt.questDuty.nextField( cat, h.plan.center ).then( next => {
		if ( !here() ) return;
		if ( !next ) return toSpot();
		rt.client.note(
			"hunt",
			`${thin}: on to the next field of quest ${next.quest}'s monsters, ${fmtPoint( next.center )}`
		);
		rt.startHunt( questHunt( workingPlan( h ), next.center, false ) );
	}, () => {
		if ( here() ) toSpot();
	} );
	return false;
}
