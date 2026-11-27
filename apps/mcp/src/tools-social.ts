/*
===========================================================================

tools-social.ts - guilds and events

sro_guild shows the character's guild and answers a guild invitation,
but accepts one only when the player named that guild (consent answers
whatever invitation is current, so the type and the inviter are checked
again right before it is sent). sro_event signs up for the daily Capture
the Flag (flag war); the other events are off on the local stack.

===========================================================================
*/
import { z } from "zod";
import type { HeadlessClient } from "./client";
import { fail, guard, ok, requireWorld, type Ctx } from "./context";
import { text } from "./names";

const GUILD_INVITATION = 5;
const WAIT_MS = 5000;
const FLAGWAR_MIN_LEVEL = 20;

interface GuildView {
	readonly name: string;
	readonly level: number;
	readonly gp?: number;
	readonly members?: readonly { readonly name: string; readonly grade: number; }[];
}
interface Invitation {
	readonly type: number;
	readonly gid: number;
}

function social( c: HeadlessClient ): { guild?: GuildView | null; invitation?: Invitation | null; } {
	return (c.gameplay?.social as { guild?: GuildView | null; invitation?: Invitation | null; } | undefined) ?? {};
}

function inviterGuild( c: HeadlessClient, gid: number ): { name: string; guild: string; } | undefined {
	const e = c.entities.get( gid ) as { name?: string; guildName?: string; } | undefined;
	return e ? { name: e.name ?? "?", guild: e.guildName ?? "" } : undefined;
}

function lastNotice( c: HeadlessClient, from: number ): string {
	const rows = (c.gameplay?.notices ?? []).slice( from ) as unknown as Record<string, unknown>[];
	const words = rows.map( n => {
		const key = typeof n.key === "string" ? n.key : "";
		return (typeof n.text === "string" && n.text) || (key && (text( key ) ?? key)) || "";
	} ).filter( Boolean );
	return words.at( -1 ) ?? "";
}

/*
================
nextFlagWar

The next daily Capture the Flag (20:00 UTC; sign-up from 19:50).
================
*/
export function nextFlagWar( now: Date ): { signUp: Date; start: Date; open: boolean; } {
	const start = new Date( Date.UTC( now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 20, 0, 0 ) );
	if ( now.getTime() >= start.getTime() ) start.setUTCDate( start.getUTCDate() + 1 );
	const signUp = new Date( start.getTime() - 10 * 60000 );
	return { signUp, start, open: now >= signUp && now < start };
}

export function registerSocialTools( ctx: Ctx ) {
	const { server } = ctx;

	server.registerTool(
		"sro_guild",
		{
			title: "Guild",
			description:
				"action=status (default): your guild and any pending guild invitation (with the inviter and their guild). action=accept player_approved_guild=<guild name>: join, only when the player named that exact guild. action=decline. action=leave: leave your guild (a master cannot).",
			inputSchema: {
				action: z.enum( [ "status", "accept", "decline", "leave" ] ).default( "status" ),
				player_approved_guild: z.string().max( 32 ).optional()
			}
		},
		guard( async ( a: { action: "status" | "accept" | "decline" | "leave"; player_approved_guild?: string; } ) => {
			const { c } = requireWorld( ctx );
			const s = social( c );
			const invite = s.invitation?.type === GUILD_INVITATION ? s.invitation : undefined;
			const from = invite ? inviterGuild( c, invite.gid ) : undefined;
			if ( a.action === "status" ) {
				const lines = [
					s.guild ?
						`Guild ${s.guild.name}, level ${s.guild.level}, ${s.guild.members?.length ?? "?"} members.` :
						"No guild."
				];
				if ( invite ) {
					lines.push(
						`Guild invitation from ${from?.name ?? `gid ${invite.gid}`}${
							from?.guild ? ` (${from.guild})` : ""
						}: accept only if the player approves that guild.`
					);
				}
				return ok( lines.join( "\n" ) );
			}
			if ( a.action === "leave" ) {
				if ( !s.guild ) return ok( "No guild." );
				const notices = c.gameplay?.notices?.length ?? 0;
				c.command( { kind: "guild-leave", gid: c.gameplay?.target ?? 0 } );
				await c.sleepUntil( () => !social( c ).guild || (c.gameplay?.notices?.length ?? 0) > notices, WAIT_MS );
				return !social( c ).guild ?
					ok( "Left the guild." ) :
					fail(
						`Still in the guild: ${lastNotice( c, notices ) || "a master must hand over or dissolve it"}.`
					);
			}
			if ( !invite ) return fail( "There is no pending guild invitation." );
			if ( a.action === "accept" ) {
				const approved = a.player_approved_guild?.trim().toLowerCase();
				if ( !approved ) {
					return fail( "Ask the player which guild they approve, then pass player_approved_guild." );
				}
				if ( !from?.guild || from.guild.toLowerCase() !== approved ) {
					return fail(
						`The invitation comes from ${
							from?.guild ? `guild ${from.guild}` : "a guild that cannot be seen"
						}, not ${a.player_approved_guild}. Not accepted.`
					);
				}
				// Consent answers the current invitation: check it is still this one.
				const now = social( c ).invitation;
				if ( now?.type !== GUILD_INVITATION || now.gid !== invite.gid ) {
					return fail( "The invitation changed; check again." );
				}
			}
			c.command( { kind: "social-consent", accept: a.action === "accept" } );
			await c.sleepUntil(
				() => !social( c ).invitation || (a.action === "accept" && !!social( c ).guild),
				WAIT_MS
			);
			if ( a.action === "decline" ) return ok( "Declined." );
			return social( c ).guild ?
				ok( `Joined ${social( c ).guild!.name}.` ) :
				fail( "The guild did not take the character in (full, or the invitation expired)." );
		} )
	);

	server.registerTool(
		"sro_event",
		{
			title: "Events",
			description:
				"action=status (default): what runs and when. action=flagwar: sign up for (or out of) today's Capture the Flag (daily at 20:00 UTC, sign-up 19:50-20:00, level 20+, at least 4 players or it is cancelled).",
			inputSchema: { action: z.enum( [ "status", "flagwar" ] ).default( "status" ) }
		},
		guard( async ( a: { action: "status" | "flagwar"; } ) => {
			const { c } = requireWorld( ctx );
			const war = nextFlagWar( new Date() );
			if ( a.action === "status" ) {
				return ok(
					[
						`Capture the Flag: next at ${
							war.start.toISOString().slice( 0, 16 ).replace( "T", " " )
						} UTC; sign-up ${
							war.open ? "is OPEN now" : `opens ${war.signUp.toISOString().slice( 11, 16 )} UTC`
						}. Level ${FLAGWAR_MIN_LEVEL}+.`,
						(c.gameplay?.flagWar?.carrierGid ?? 0) > 0 ?
							"A flag war is running for this character now." :
							"",
						"Fortress war: guild masters apply Sun-Tue; war Wednesday 20:00-22:00 (server local time).",
						"Seasonal events and the So-ok arena are switched off on this local server."
					].filter( Boolean ).join( "\n" )
				);
			}
			if ( (c.gameplay?.progression?.level ?? 0) < FLAGWAR_MIN_LEVEL ) {
				return fail( `Capture the Flag needs level ${FLAGWAR_MIN_LEVEL}.` );
			}
			if ( !war.open ) {
				return fail(
					`Sign-up is closed; it opens ${war.signUp.toISOString().slice( 0, 16 ).replace( "T", " " )} UTC.`
				);
			}
			const notices = c.gameplay?.notices?.length ?? 0;
			c.command( { kind: "flagwar-register" } );
			await c.sleepUntil( () => (c.gameplay?.notices?.length ?? 0) > notices, WAIT_MS );
			return ok( `Sign-up sent: ${lastNotice( c, notices ) || "no answer yet (see sro_wait)"}.` );
		} )
	);
}
