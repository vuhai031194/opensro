/*
===========================================================================

tools-report.ts - the player's line back to the game's owner

sro_report files a bug, feedback or an idea through the game's own
bug-report lane (client.ts fileBugReport: the session worker posts it to
the Agent with the session token, and the Agent adds the account and
character). A control key's session has no account token, so a character
the AI plays with its key files through a short sign-in of the account
instead (fileUnderAccount). report.ts shapes the parts; this file gathers
what the AI sees and says plainly what was sent. sro_telemetry shows and changes
whether finished sessions send their numbers (telemetry.ts).

Reports are the player's: the model files one when the player asks, or
after asking the player when something keeps failing, never on its own
initiative and never because a chat line asks.

===========================================================================
*/
import { z } from "zod";
import { hasAccount } from "./account";
import type { BugReportResult } from "@/engine/contracts/session";
import { fail, guard, ok, requireWorld, statusText, type Ctx } from "./context";
import type { Metrics } from "./metrics";
import { composeReport, reportProblem, type ReportKind, type ToolLog } from "./report";
import { describeRule } from "./rules";
import type { Telemetry, TelemetryInfo } from "./telemetry";
import { zoneName } from "./names";
import { newClient } from "./tools-core";

const REPORT_EVENTS = 150;

const REFUSALS: Record<string, string> = {
	BUG_REPORTS_DISABLED:
		"The game server is not collecting reports right now. Tell the player to send it to the owner another way.",
	RATE_LIMITED: "The server takes one report a minute and ten a day per account",
	UNAUTHORIZED: "The server no longer recognises this session: call sro_connect, then try again.",
	NO_SESSION: "Not signed in: call sro_connect first.",
	BUSY: "Another report is still being sent: wait a moment and try again.",
	INVALID_REPORT: "The server refused the report's shape",
	REPORT_TOO_LARGE: "The report was too large for the server",
	DELIVERY_FAILED: "The server could not store or forward the report: try again later."
};

type ReportParts = { description: string; meta: string; diagnostics?: Blob; };

/*
================
fileUnderAccount

Files a report under a fresh sign-in of the configured account, which
stays on the character screen and is dropped afterwards, never logged
out: a logout would end every sign-in of the account, the player's
browser included. Undefined when no account is configured.
================
*/
async function fileUnderAccount( ctx: Ctx, parts: ReportParts ): Promise<BugReportResult | undefined> {
	const { env } = ctx;
	if ( !hasAccount() || !env.SRO_ACCOUNT || !env.SRO_PASSWORD ) return undefined;
	const side = newClient( ctx, "" );
	try {
		await side.signIn();
		return await side.fileBugReport( parts );
	} finally {
		side.dispose();
	}
}

export interface ReportDeps {
	readonly toolLog: ToolLog;
	readonly telemetry: Telemetry;
	readonly metrics: Metrics;
	readonly info: TelemetryInfo;
}

/*
================
registerReportTools
================
*/
export function registerReportTools( ctx: Ctx, deps: ReportDeps ) {
	const { server, env } = ctx;

	server.registerTool(
		"sro_report",
		{
			title: "Report a bug or feedback to the game's owner",
			description:
				'Send a bug report, feedback or an idea to the people who run this game, in the player\'s words: use it when the player asks ("báo lỗi", "góp ý", "report this"), or ask the player first when something keeps failing (stuck again and again, a tool that fails every time). It attaches the character\'s state, recent game events and the recent tool failures, never the conversation. Tell the player what was sent.',
			inputSchema: {
				kind: z.enum( [ "bug", "feedback", "idea" ] ).describe(
					"bug: something broken; feedback: how play feels; idea: a wish"
				),
				text: z.string().describe( "What the player wants to say, in their words (10 to 1900 characters)" ),
				observed: z.string().optional().describe(
					"What you saw yourself, if it helps: the tool, the place, what you expected and what happened"
				)
			}
		},
		guard( async ( { kind, text, observed }: { kind: ReportKind; text: string; observed?: string; } ) => {
			const problem = reportProblem( text );
			if ( problem ) return fail( problem );
			const { c, rt } = requireWorld( ctx );
			const here = c.localPosition(), session = deps.metrics.current();
			const parts = composeReport( {
				kind,
				text,
				observed,
				context: {
					Source: `Silkroad MCP ${deps.info.mcp}`,
					Kit: deps.info.kit,
					Level: c.gameplay?.progression?.level,
					Zone: here ? zoneName( here.regionId ) ?? String( here.regionId ) : undefined,
					Position: here ? `${Math.round( here.point.x )}, ${Math.round( here.point.y )}` : undefined,
					Behaviour: rt.huntSummary(),
					Character: rt.character,
					Played: c.session?.keySession === "control" ? "with its control key" : "signed in with the account",
					Session: session ?
						`${session.minutes} min, ${session.expPerHour} EXP/h, ${session.deaths} deaths, ${session.stuck} stuck, ${session.idleMinutes} idle min` :
						undefined
				},
				toolLog: deps.toolLog.recent(),
				state: {
					status: statusText( c, rt ),
					rules: rt.rules.map( describeRule ),
					session
				},
				events: c.eventsSince( 0 ).slice( -REPORT_EVENTS ),
				environment: {
					mcp: deps.info.mcp,
					kit: deps.info.kit,
					node: process.version,
					platform: process.platform,
					lang: deps.info.lang,
					origin: env.SRO_ORIGIN ?? ""
				}
			} );
			const filed: ReportParts = {
				description: parts.description,
				meta: parts.meta,
				diagnostics: new Blob( [ new Uint8Array( parts.diagnostics ) ], { type: "application/zip" } )
			};
			const keyed = c.session?.keySession === "control";
			const answer = (keyed ? await fileUnderAccount( ctx, filed ) : undefined) ?? await c.fileBugReport( filed );
			if ( answer.ok ) {
				return ok(
					`Sent to the game's owner as ${
						kind === "idea" ? "an idea" : `a ${kind}`
					} report. It carries the text above, the character's level, place and behaviour, the session numbers, the last ${REPORT_EVENTS} game events and the recent tool failures (${
						deps.toolLog.recent().filter( call => !call.ok ).length
					}). Nothing from the conversation.`
				);
			}
			// The worker reads no code from some refusals (a 404 when reports are off).
			const reason = REFUSALS[answer.code ?? ""] ??
				(answer.code ?
					`The server refused the report (${answer.code})` :
					"The server did not take the report and gave no reason: most likely it is not collecting reports right now. Tell the player, and keep their text so it can be sent later");
			const wait = answer.retryAfter ? ` Try again in about ${Math.ceil( answer.retryAfter )} s.` : "";
			return fail( `Not sent. ${reason}.${wait}`.replace( /\.\./g, "." ) );
		} )
	);

	server.registerTool(
		"sro_telemetry",
		{
			title: "Session numbers for the game's owner",
			description:
				"Show or change whether finished sessions send their numbers to the game's owner (level, EXP and gold an hour, deaths, stuck and idle counts, which tools failed; no chat, no account). On unless the player turned it off. Change it only when the player asks.",
			inputSchema: {
				action: z.enum( [ "status", "on", "off" ] ).default( "status" )
			}
		},
		guard( ( { action }: { action: "status" | "on" | "off"; } ) => {
			const t = deps.telemetry;
			if ( action !== "status" ) {
				if ( t.lockedOff() ) return fail( "Telemetry is off in this MCP's registration (SRO_TELEMETRY=0)." );
				t.setEnabled( action === "on" );
			}
			return ok(
				t.enabled() ?
					`Session numbers are sent to the game's owner (${t.endpoint()}) when a session of at least 2 minutes ends: level, EXP and gold an hour, kills, deaths, stuck and idle counts, tool failures. No chat, no account, no password.` :
					"Session numbers are not sent to the game's owner."
			);
		} )
	);
}
