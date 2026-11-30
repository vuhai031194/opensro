/*
===========================================================================

telemetry.ts - one summary per finished session, for the game's owner

When a session record ends (metrics.ts), its numbers go to the game edge's
/ai/telemetry endpoint (the LAN host's ai-site, beside the installer), so
the owner sees where players' AIs stall, die or idle without anyone
writing a report. Numbers only: the character, levels, rates, counts,
which tools failed how often, what the session spent (mall buys and their
silk, speed items, gacha draws, the silk balance), why it stood idle, and
which AI app and model played (the model names itself at sro_connect). No
chat, no account, no password.

On by default and said so on the install page; the player turns it off
with sro_telemetry (saved as telemetry.json in the data folder) or the
whole MCP with SRO_TELEMETRY=0. A failed send is dropped: telemetry never
holds up or breaks play.

===========================================================================
*/
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionRecord } from "./metrics";

const SETTINGS_FILE = "telemetry.json";
const SEND_TIMEOUT_MS = 4000;
// Sessions shorter than this tell nothing (a connect to look around).
export const MIN_SESSION_MINUTES = 2;
export const TELEMETRY_PATH = "/ai/telemetry";

export interface TelemetryInfo {
	readonly mcp: string;
	readonly kit: string;
	readonly lang: string;
	// The MCP client app (its initialize clientInfo) and the model, as it
	// named itself at sro_connect: set once known.
	client?: string;
	model?: string;
}

/*
================
telemetryPayload

The one JSON object a finished session sends. Pure, so its shape is tested.
================
*/
export function telemetryPayload( record: SessionRecord, failures: Record<string, number>, info: TelemetryInfo ) {
	return {
		v: 1,
		mcp: info.mcp,
		kit: info.kit,
		lang: info.lang,
		character: record.character,
		startedAt: record.startedAt,
		minutes: record.minutes,
		startLevel: record.startLevel,
		level: record.level,
		expPerHour: record.expPerHour,
		goldPerHour: record.goldPerHour,
		kills: record.kills,
		deaths: record.deaths,
		levelUps: record.levelUps,
		idleMinutes: record.idleMinutes,
		stuck: record.stuck,
		toolCalls: record.toolCalls,
		playerTookControl: record.playerTookControl,
		toolFailures: failures,
		client: info.client ?? "",
		model: info.model ?? "",
		// -1: the mall was not opened this session, so the balance is unknown.
		silk: record.silk ?? -1,
		mallBuys: record.mallBuys ?? 0,
		mallSilk: record.mallSilk ?? 0,
		speedItems: record.speedItems ?? 0,
		gachaDraws: record.gachaDraws ?? 0,
		idleReasons: record.idleReasons ?? {}
	};
}

/*
================
Telemetry
================
*/
export class Telemetry {
	private pending: Promise<void> = Promise.resolve();

	constructor(
		private readonly dataDir: string,
		private readonly origin: string,
		private readonly env: NodeJS.ProcessEnv,
		private readonly info: TelemetryInfo
	) {}

	/*
	================
	enabled

	SRO_TELEMETRY=0 wins; otherwise the player's saved choice, on until
	they say otherwise.
	================
	*/
	enabled(): boolean {
		if ( this.env.SRO_TELEMETRY === "0" ) return false;
		try {
			const path = join( this.dataDir, SETTINGS_FILE );
			if ( !existsSync( path ) ) return true;
			return (JSON.parse( readFileSync( path, "utf8" ) ) as { enabled?: unknown; }).enabled !== false;
		} catch {
			return true;
		}
	}

	lockedOff(): boolean {
		return this.env.SRO_TELEMETRY === "0";
	}

	setEnabled( enabled: boolean ) {
		mkdirSync( this.dataDir, { recursive: true } );
		const path = join( this.dataDir, SETTINGS_FILE );
		writeFileSync( `${path}.tmp`, JSON.stringify( { enabled } ) );
		renameSync( `${path}.tmp`, path );
	}

	endpoint(): string {
		return new URL( TELEMETRY_PATH, this.origin ).toString();
	}

	/*
	================
	sessionEnded

	Sends a finished record when telemetry is on and the session was long
	enough. Never throws; flush() waits for the send at shutdown.
	================
	*/
	sessionEnded( record: SessionRecord | null, failures: Record<string, number> ) {
		if ( !record || record.minutes < MIN_SESSION_MINUTES || !this.enabled() ) return;
		const body = JSON.stringify( telemetryPayload( record, failures, this.info ) );
		this.pending = this.pending.then( () =>
			fetch( this.endpoint(), {
				method: "POST",
				headers: { "content-type": "application/json", "user-agent": "sro-mcp (AI player; Silkroad MCP)" },
				body,
				signal: AbortSignal.timeout( SEND_TIMEOUT_MS )
			} ).then(
				r => console.error(
					r.status === 404 ?
						`[sro-mcp] telemetry: ${this.origin} takes none (no /ai pages, as the local dev server); not sent` :
						`[sro-mcp] telemetry: session of ${record.minutes} min sent (${r.status})`
				),
				e => console.error( `[sro-mcp] telemetry: not sent (${e instanceof Error ? e.message : e})` )
			)
		);
	}

	flush(): Promise<void> {
		return this.pending;
	}
}
