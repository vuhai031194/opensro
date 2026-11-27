/*
===========================================================================

report.ts - what the AI sends back to the game's owner

Two lanes, both so the owner can see how players' AIs really fare:

	reports    a bug or a piece of feedback, in the player's words, filed
	           through the game's own bug-report lane (the session worker
	           posts it to the Agent with the session token, as the browser's
	           Report button does). The Agent adds the account and character
	           from the session; this module only shapes the parts within the
	           Agent's bounds (agent/bugreport/submission.go).
	telemetry  one summary per finished session (telemetry.ts), numbers only.

Neither carries the player's conversation with their model: a report holds
what the player asked to send plus the game state and the MCP's own tool
log, so the owner can replay what the AI saw.

===========================================================================
*/
import { crc32 } from "node:zlib";

// The Agent's bounds (submission.go).
export const MIN_DESCRIPTION = 10;
export const MAX_DESCRIPTION = 2000;
const MAX_CONTEXT_FIELDS = 16;
const MAX_FIELD_NAME = 40;
const MAX_FIELD_VALUE = 200;
const MAX_ERROR_LINES = 50;
const MAX_ERROR_LINE = 500;
// The Agent takes 16 KiB of meta; a little is left for its own parsing slack.
const MAX_META_BYTES = (16 << 10) - 256;
// Members a diagnostics archive may hold (submission.go diagnosticsMembers).
export const DIAGNOSTIC_MEMBERS = [ "state.json", "timeline.json", "environment.json" ] as const;
const MAX_TOOL_LOG = 60;

export type ReportKind = "bug" | "feedback" | "idea";

// ============================================================================
// the tool log

export interface ToolCall {
	readonly at: string;
	readonly tool: string;
	readonly ok: boolean;
	readonly error?: string;
}

/*
================
ToolLog

The last tool calls and every tool's failure count this session: a report
lists the recent failures, telemetry counts them per tool.
================
*/
export class ToolLog {
	private readonly calls: ToolCall[] = [];
	private readonly failures = new Map<string, number>();

	record( tool: string, result: unknown, now = new Date() ) {
		const r = result as { isError?: boolean; content?: { text?: string; }[]; } | undefined;
		const ok = !r?.isError;
		const call: ToolCall = ok ?
			{ at: now.toISOString(), tool, ok } :
			{ at: now.toISOString(), tool, ok, error: firstLine( r?.content?.[0]?.text ?? "" ) };
		this.calls.push( call );
		if ( this.calls.length > MAX_TOOL_LOG ) this.calls.shift();
		if ( !ok ) this.failures.set( tool, (this.failures.get( tool ) ?? 0) + 1 );
	}

	recent(): readonly ToolCall[] {
		return this.calls;
	}

	failureCounts(): Record<string, number> {
		return Object.fromEntries( this.failures );
	}

	reset() {
		this.failures.clear();
	}
}

function firstLine( text: string ): string {
	return text.split( /\r?\n/ )[0]!.slice( 0, MAX_ERROR_LINE );
}

// ============================================================================
// the report

export interface ReportInput {
	readonly kind: ReportKind;
	// The player's words (or the AI's summary of them, which the player saw).
	readonly text: string;
	// What the AI itself observed, if anything.
	readonly observed?: string;
	readonly context: Readonly<Record<string, string | number | undefined>>;
	readonly toolLog: readonly ToolCall[];
	readonly state: unknown;
	readonly events: unknown;
	readonly environment: unknown;
}

export interface ReportParts {
	readonly description: string;
	readonly meta: string;
	readonly diagnostics: Buffer;
}

const KIND_LABEL: Record<ReportKind, string> = { bug: "AI bug", feedback: "AI feedback", idea: "AI idea" };

/*
================
reportProblem

Why the text cannot be filed, or undefined when it can: the Agent wants
10 to 2000 characters.
================
*/
export function reportProblem( text: string ): string | undefined {
	const length = [ ...text.trim() ].length;
	if ( length < MIN_DESCRIPTION ) {
		return `Too short to file (${length} characters): ask the player for a sentence about what happened.`;
	}
	if ( length > MAX_DESCRIPTION - 40 ) return `Too long to file: keep it under ${MAX_DESCRIPTION - 40} characters.`;
	return undefined;
}

/*
================
composeReport

The three form parts, each within the Agent's bounds: a description that
starts with the kind, meta with the game context and the recent tool
failures, and a zip of state, timeline and environment journals.
================
*/
export function composeReport( input: ReportInput ): ReportParts {
	let description = `[${KIND_LABEL[input.kind]}] ${input.text.trim()}`;
	if ( input.observed?.trim() ) description += `\n\nAI observed: ${input.observed.trim()}`;
	description = clip( description, MAX_DESCRIPTION );
	const context = [ { name: "Kind", value: KIND_LABEL[input.kind] } ];
	for ( const [name, value] of Object.entries( input.context ) ) {
		if ( value === undefined || value === "" ) continue;
		context.push( { name: clip( name, MAX_FIELD_NAME ), value: clip( String( value ), MAX_FIELD_VALUE ) } );
	}
	const fields = context.slice( 0, MAX_CONTEXT_FIELDS );
	const errors = input.toolLog.filter( c => !c.ok ).slice( -MAX_ERROR_LINES )
		.map( c => clip( `${c.at} ${c.tool}: ${c.error ?? ""}`, MAX_ERROR_LINE ) );
	// Fifty full error lines alone pass the Agent's meta bound: the oldest go
	// first until it fits (the diagnostics' timeline still holds them all).
	let meta = JSON.stringify( { context: fields, errors } );
	while ( errors.length && Buffer.byteLength( meta ) > MAX_META_BYTES ) {
		errors.shift();
		meta = JSON.stringify( { context: fields, errors } );
	}
	const diagnostics = zipStore( [
		{ name: "state.json", data: Buffer.from( JSON.stringify( input.state ) ) },
		{
			name: "timeline.json",
			data: Buffer.from( JSON.stringify( { events: input.events, tools: input.toolLog } ) )
		},
		{ name: "environment.json", data: Buffer.from( JSON.stringify( input.environment ) ) }
	] );
	return { description, meta, diagnostics };
}

function clip( text: string, runes: number ): string {
	const chars = [ ...text ];
	return chars.length <= runes ? text : `${chars.slice( 0, runes - 1 ).join( "" )}…`;
}

// ============================================================================
// a stored zip

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_END = 0x06054b50;
const ZIP_VERSION = 20;
// Bit 11: the names are UTF-8.
const ZIP_UTF8 = 0x0800;

/*
================
zipStore

A zip of the given files, stored (no compression: the journals are a few
kilobytes and the Agent reads them with archive/zip). Flat names only.
================
*/
export function zipStore( files: readonly { readonly name: string; readonly data: Buffer; }[] ): Buffer {
	const parts: Buffer[] = [], central: Buffer[] = [];
	let offset = 0;
	for ( const file of files ) {
		const name = Buffer.from( file.name, "utf8" ), crc = crc32( file.data );
		const local = Buffer.alloc( 30 );
		local.writeUInt32LE( ZIP_LOCAL, 0 );
		local.writeUInt16LE( ZIP_VERSION, 4 );
		local.writeUInt16LE( ZIP_UTF8, 6 );
		local.writeUInt16LE( 0, 8 );
		local.writeUInt32LE( 0, 10 );
		local.writeUInt32LE( crc, 14 );
		local.writeUInt32LE( file.data.length, 18 );
		local.writeUInt32LE( file.data.length, 22 );
		local.writeUInt16LE( name.length, 26 );
		local.writeUInt16LE( 0, 28 );
		const entry = Buffer.alloc( 46 );
		entry.writeUInt32LE( ZIP_CENTRAL, 0 );
		entry.writeUInt16LE( ZIP_VERSION, 4 );
		entry.writeUInt16LE( ZIP_VERSION, 6 );
		entry.writeUInt16LE( ZIP_UTF8, 8 );
		entry.writeUInt16LE( 0, 10 );
		entry.writeUInt32LE( 0, 12 );
		entry.writeUInt32LE( crc, 16 );
		entry.writeUInt32LE( file.data.length, 20 );
		entry.writeUInt32LE( file.data.length, 24 );
		entry.writeUInt16LE( name.length, 28 );
		entry.writeUInt32LE( offset, 42 );
		parts.push( local, name, file.data );
		central.push( entry, name );
		offset += local.length + name.length + file.data.length;
	}
	const directory = Buffer.concat( central );
	const end = Buffer.alloc( 22 );
	end.writeUInt32LE( ZIP_END, 0 );
	end.writeUInt16LE( files.length, 8 );
	end.writeUInt16LE( files.length, 10 );
	end.writeUInt32LE( directory.length, 12 );
	end.writeUInt32LE( offset, 16 );
	return Buffer.concat( [ ...parts, directory, end ] );
}
