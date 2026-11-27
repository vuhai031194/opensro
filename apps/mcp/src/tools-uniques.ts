/*
===========================================================================

tools-uniques.ts - the uniques the shard tells of: sro_uniques

Owner, 2026-11-27: boss hunting through the MCP. The server's unique
status feed (port-only, SRO_UNIQUE_STATUS; contracts/unique-status.ts)
lists every unique alive or dead with its region and last killer; the
native announcements and the feed's flips become unique-spawn and
unique-killed events (client.ts). This tool reads them for the model:
the alive ones with level, zone and distance, the recent kills, and the
uniques in sight with whether another player is on them. It never sends
the character anywhere: a unique is fought only after sro-elite's
judgement (level, party, potions), and never one another player is
fighting (the hunt's contested filters stay).

===========================================================================
*/
import { z } from "zod";
import type { UniqueStatusRow } from "@/engine/contracts/unique-status";
import { uniqueStatusAgo } from "@/engine/foundation/gameplay/unique-status";
import type { HeadlessClient } from "./client";
import { guard, ok, requireWorld, type Ctx } from "./context";
import { distance, toWorld, type WorldPoint } from "./geo";
import { zoneName } from "./names";

// A region's centre in its local decimetres (geo.ts toWorld: 1920 = 192 units).
const REGION_CENTRE = 960;
// Walking speed measured in the field (about 4 units a second).
const WALK_UNITS_PER_S = 4;
// A player this near a unique, or a unique already wounded, is another
// player's fight (runtime CONTESTED_RADIUS).
const CONTESTED_RADIUS = 15;
const KILLS_SHOWN = 5;

/*
================
registerUniqueTools
================
*/
export function registerUniqueTools( ctx: Ctx ) {
	ctx.server.registerTool(
		"sro_uniques",
		{
			title: "Uniques alive and killed",
			description:
				"The shard's uniques: the ones alive with level, zone and distance from you, the recent kills with the killer, and any in sight (with whether another player is fighting it). Read-only: it never sends the character. Fight a unique only after sro-elite's judgement (level, party, potions), never one another player is fighting. Events: unique-spawn and unique-killed (sro_wait until=[\"unique-spawn\"]).",
			inputSchema: {
				kills: z.number().int().min( 0 ).max( 20 ).default( KILLS_SHOWN ).describe( "Recent kills to list" )
			},
			annotations: { readOnlyHint: true }
		},
		guard( ( { kills }: { kills: number; } ) => {
			const { c } = requireWorld( ctx );
			return ok( uniquesText( c, kills ) );
		} )
	);
}

/*
================
uniquesText
================
*/
export function uniquesText( c: HeadlessClient, kills: number ): string {
	const here = c.localPosition()?.point, level = c.gameplay?.progression?.level;
	const feed = c.gameplay?.uniqueStatus;
	const lines: string[] = [];
	const you = level ? ` (you are level ${level})` : "";
	if ( !feed ) {
		lines.push(
			"The server publishes no unique status (the port-only SRO_UNIQUE_STATUS is off): only uniques in sight are known here, and its spawn and kill announcements arrive as unique-spawn and unique-killed events."
		);
	} else {
		const alive = feed.rows.filter( r => r.alive ).map( r => ({ row: r, away: awayFrom( here, r ) }) )
			.sort( ( a, b ) => (a.away ?? Infinity) - (b.away ?? Infinity) );
		lines.push(
			alive.length ? `Alive${you}:` : "No unique is alive right now.",
			...alive.map( ( { row, away } ) =>
				`  ${row.name}, level ${row.level}, in ${where( row )}${
					away === undefined ?
						"" :
						`, about ${Math.round( away )} units away (~${
							Math.ceil( away / WALK_UNITS_PER_S / 60 )
						} min on foot)`
				}`
			)
		);
		const dead = feed.rows.filter( r => !r.alive && r.diedAtMs > 0 ).sort( ( a, b ) => b.diedAtMs - a.diedAtMs )
			.slice( 0, kills );
		if ( dead.length ) {
			lines.push(
				"Recent kills:",
				...dead.map( r =>
					`  ${r.name} (level ${r.level}) in ${where( r )}, killed${r.killer ? ` by ${r.killer}` : ""} ${
						uniqueStatusAgo( r.diedAtMs, feed.serverNowMs )
					}`
				)
			);
		}
	}
	const all = c.tracked();
	const players = all.filter( e => e.kind === "player" );
	const sight = all.filter( e => e.kind === "monster" && e.rank === "unique" && e.hp !== 0 );
	for ( const e of sight ) {
		const contested = players.some( p => distance( p.pos, e.pos ) <= CONTESTED_RADIUS ) ||
			(e.hp !== undefined && !!e.maxHp && e.hp < e.maxHp);
		lines.push(
			`In sight: ${e.name}${e.level ? `, level ${e.level}` : ""}${
				here ? `, ${Math.round( distance( e.pos, here ) )} units away` : ""
			} (gid ${e.gid})${contested ? ": another player is fighting it, leave it" : ""}`
		);
	}
	return lines.join( "\n" );
}

/*
================
awayFrom

Units from here to the middle of the unique's region; undefined when
one of them is in a dungeon and the other is not.
================
*/
function awayFrom( here: WorldPoint | undefined, row: UniqueStatusRow ): number | undefined {
	if ( !here ) return undefined;
	const centre = toWorld( row.regionId, REGION_CENTRE, REGION_CENTRE );
	return centre.dungeon === here.dungeon ? distance( centre, here ) : undefined;
}

function where( row: UniqueStatusRow ): string {
	return zoneName( row.regionId ) ?? `region ${row.regionId}`;
}
