/*
===========================================================================

tools-gacha.ts - sro_gacha, the Seal of Sun sets from the Magic POP machine

The errand itself is gacha.ts; this starts it as a task, so the hunt it
interrupts goes on afterwards.

===========================================================================
*/
import { z } from "zod";
import { type Ctx, fail, guard, ok, requireAlive } from "./context";
import { type GachaOrder, defaultPieces, gachaTrip } from "./gacha";
import { savedBuild } from "./growth";
import { WALK_TASK } from "./runtime-shared";

// A set of degree 7 took 254 cards, 2,540 silk (play, 2026-11-29); degree 8
// draws each piece at a tenth of that chance.
const CARDS_DEFAULT = 1500;
const CARDS_MOST = 5000;
// The errand walks without fighting back: it does not set off hurt. An
// archer started one at a fifth of its HP beside a giant and died on the way
// (playtest, 2026-11-30).
const SET_OFF_HP_PCT = 60;
// How long a cancelled walk may take to end at its next leg.
const WALK_ENDS_MS = 20000;
// The errands that only take the character somewhere.
function isWalk( name: string ): boolean {
	return name.endsWith( WALK_TASK ) || /^(walk back|back through town)/.test( name );
}

export function registerGachaTools( ctx: Ctx ) {
	ctx.server.registerTool(
		"sro_gacha",
		{
			title: "Magic POP: Seal of Sun gear",
			description:
				"Draws Seal of Sun gear of one degree on the Magic POP machine with silk: it walks there, buys cards a few at a time (10 silk each), rolls until every wanted piece is won or the card budget is used, and hands the coupons to the Magic POP Guide. The owner's rule: for a new character, before its first hunt, the full degree-1 set and then the weapons of degrees 2, 3 and 4 (one call each; levels come fast); after that only the weapon of each degree it can wear, and the shield beside a one-handed weapon; armour comes from better drops. A European character draws European gear (the machine is in Jangan: the walk there takes the gates). pieces (default: set for degree 1, weapon from degree 2): set is the build's weapon and the six armour pieces, only when the player asks beyond degree 1. Pieces already worn, bagged or stored are not drawn again. Keep 15 or more bag slots free. It runs as a task: follow it with sro_wait. Degree to level worn from: 1:1, 2:8, 3:16, 4:24, 5:32, 6:42, 7:52, 8:64.",
			inputSchema: {
				degree: z.number().int().min( 1 ).max( 10 ),
				pieces: z.enum( [ "set", "weapon" ] ).optional(),
				max_cards: z.number().int().min( 1 ).max( CARDS_MOST ).default( CARDS_DEFAULT )
			}
		},
		guard( async ( a: { degree: number; pieces?: GachaOrder["pieces"]; max_cards: number; } ) => {
			const { c, rt } = requireAlive( ctx );
			const me = c.localVitals();
			const hp = me?.maxHp && me.hp !== undefined ? Math.round( me.hp * 100 / me.maxHp ) : 100;
			if ( hp < SET_OFF_HP_PCT ) {
				return fail(
					`HP is ${hp}%: the walk to the machine does not fight back. Wait with sro_wait until HP is over ${SET_OFF_HP_PCT}%, then ask again.`
				);
			}
			const pieces = a.pieces ?? defaultPieces( a.degree );
			const order = { degree: a.degree, pieces, maxCards: a.max_cards };
			const build = savedBuild( ctx.store, rt.character );
			// A walk to an area gives way, and goes on after the draw: refused as
			// busy, a character hunted from level 16 to 24 with the old bow
			// (playtest, 2026-11-30).
			const walk = rt.task && isWalk( rt.task.name ) ? rt.task.plan ?? rt.lastPlan : undefined;
			if ( walk !== undefined ) {
				rt.cancelTask( "a Magic POP draw first; the walk goes on after it" );
				await rt.settleCancelled( WALK_ENDS_MS );
			}
			const started = rt.runTask(
				`gacha degree ${a.degree}`,
				() =>
					gachaTrip( {
						client: c,
						nav: rt.deps.nav,
						build,
						stored: () => rt.stored,
						remember: () => rt.rememberStorage(),
						storageRead: () => rt.storageSeen !== undefined,
						abort: () => rt.taskAborted
					}, order ),
				true,
				walk ?? null
			);
			return started ?
				ok(
					`Drawing degree ${a.degree} (${pieces}): follow it with sro_wait; the report comes at its end.`
				) :
				fail( `Busy with ${rt.task?.name}: wait for it (sro_wait) or sro_hunt_stop first.` );
		} )
	);
}
