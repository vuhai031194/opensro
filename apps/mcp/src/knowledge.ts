/*
===========================================================================

knowledge.ts - game facts the AI may rely on, each checked on this shard

A model remembers Silkroad from wikis and guides written for other
versions: official iSRO in 2006-2011, and private servers on VSRO files.
This shard runs VSRO 1.188 data under v1.150-era rules plus some port-only
settings, so a remembered number is often wrong here (owner, 2026-11-27:
game data and community wikis, but verified against the running version).
Every fact in facts.ts states what the community claims and how the
shard's own answer is found:

	const    a constant's value in the server source the shard is built from
	pin      a rule read and reviewed in that source; the hash of its code
	         says it has not changed since the review
	setting  a shard setting's deployment default (the shardsettings
	         catalogue the GameWorld applies when the operator sets none)
	data     computed from the shard's textdata

A fact whose check fails (a constant renamed, a pinned rule edited, data
missing) is withheld: the model is told it could not be checked, never
given a stale answer. The server source is read at build time only
(readServerAnchors, run by tools/verify-knowledge.mjs); the MCP reads that
file and the textdata.

===========================================================================
*/
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readUtf16Rows } from "./names";

export const TOPICS = [
	"progression",
	"exp",
	"monsters",
	"party",
	"death",
	"combat",
	"items",
	"alchemy",
	"pvp",
	"jobs",
	"masteries"
] as const;
export type Topic = typeof TOPICS[number];

export type Anchor =
	| { readonly kind: "const"; readonly file: string; readonly name: string; }
	| { readonly kind: "pin"; readonly file: string; readonly name: string; readonly sha: string; }
	| { readonly kind: "setting"; readonly env: string; };

export interface WikiClaim {
	readonly says: string;
	readonly sources: readonly string[];
	// Which game the sources describe, and when.
	readonly era: string;
	readonly agreement: "several" | "one" | "conflict";
}

export interface FactValues {
	// Server constants by name, as numbers (durations in milliseconds).
	readonly c: Readonly<Record<string, number>>;
	// Shard settings by name: what a default deploy runs ("" = native).
	readonly s: Readonly<Record<string, string>>;
	// The fact's data answer, when it has one.
	readonly data: unknown;
}

export interface FactDef {
	readonly id: string;
	readonly topic: Topic;
	readonly server?: readonly Anchor[];
	readonly data?: ( t: GameTables, v: FactValues ) => unknown;
	// What the model is told, from the shard's values.
	readonly tell: ( v: FactValues ) => string;
	readonly wiki?: WikiClaim;
	// Whether the wiki claim holds on this shard (required with a claim).
	readonly holds?: ( v: FactValues ) => boolean;
}

// ============================================================================
// the server source, at build time

// The shard settings catalogue, relative to the server module.
export const SETTINGS_FILE = "internal/config/shardsettings/shardsettings.go";
// The local shard's own settings: scripts/local/run.mjs passes every
// KEY=VALUE line but LOCAL_* to the server processes. A setting named
// there is what this shard runs, whatever the catalogue's deploy default.
export const LOCAL_ENV_FILE = "config/local.env";

/*
================
localSettings
================
*/
export function localSettings( source: string | null ): Map<string, string> {
	const out = new Map<string, string>();
	for ( const raw of (source ?? "").split( /\r?\n/ ) ) {
		const line = raw.trim();
		if ( !line || line.startsWith( "#" ) ) continue;
		const at = line.indexOf( "=" );
		if ( at > 0 && !line.startsWith( "LOCAL_" ) ) {
			out.set( line.slice( 0, at ).trim(), line.slice( at + 1 ).trim() );
		}
	}
	return out;
}
const PIN_HEX = 16;

export interface AnchorReading {
	readonly ok: boolean;
	readonly value?: string;
	readonly sha?: string;
	readonly why?: string;
}

export interface AnchorFile {
	readonly format: "sro-knowledge-anchors";
	readonly version: 1;
	readonly readAt: string;
	readonly readings: Readonly<Record<string, AnchorReading>>;
}

/*
================
anchorKey
================
*/
export function anchorKey( a: Anchor ): string {
	return a.kind === "setting" ? `setting:${a.env}` : `${a.kind}:${a.file}#${a.name}`;
}

/*
================
codeLines

Go source without comments and string literals, line by line, so braces
inside them do not count. The original lines are kept for hashing.
================
*/
function codeLines( lines: readonly string[] ): string[] {
	return lines.map( l => l.replace( /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`/g, '""' ).replace( /\/\/.*$/, "" ) );
}

/*
================
goRegion

The source of a Go function (with or without a receiver) or of a
declaration (const, var, or a line in a const/var block), from its first
line to the line that closes its braces. Null when the name is not found.
================
*/
export function goRegion( source: string, name: string ): string | null {
	const lines = source.replace( /\r\n/g, "\n" ).split( "\n" );
	const code = codeLines( lines );
	const esc = name.replace( /[.*+?^${}()|[\]\\]/g, "\\$&" );
	const func = new RegExp( `^func (\\([^)]*\\) )?${esc}[\\[(]` );
	const decl = new RegExp( `^\\s*(var |const )?${esc}(\\s+[\\w.\\[\\]]+)?\\s*=(?!=)` );
	let start = code.findIndex( l => func.test( l ) );
	// A function's signature may run over several lines before its body
	// opens; a declaration ends on its line unless a brace opens there.
	const isFunc = start >= 0;
	if ( start < 0 ) start = code.findIndex( l => decl.test( l ) );
	if ( start < 0 ) return null;
	let depth = 0, opened = false, end = start;
	for ( let i = start; i < code.length; i++ ) {
		for ( const ch of code[i] ) {
			if ( ch === "{" ) {
				depth++;
				opened = true;
			} else if ( ch === "}" ) {
				depth--;
			}
		}
		end = i;
		if ( opened ? depth <= 0 : !isFunc ) break;
	}
	return lines.slice( start, end + 1 ).map( l => l.replace( /\s+$/, "" ) ).join( "\n" );
}

/*
================
goConstValue

The number a Go constant line assigns: a literal, optionally wrapped in
float64(...)/float32(...)/int64(...), optionally times a time unit
(durations come back in milliseconds). Null for anything else.
================
*/
export function goConstValue( line: string ): number | null {
	const rhs = line.replace( /\/\/.*$/, "" ).split( /=(?!=)/ ).slice( 1 ).join( "=" ).trim();
	const m =
		/^(?:(?:float64|float32|int64|int32|uint8|uint32)\(\s*)*([0-9][0-9_]*(?:\.[0-9]+)?)\s*\)*\s*(?:\*\s*time\.(Millisecond|Second|Minute))?$/
			.exec( rhs );
	if ( !m ) return null;
	const n = Number( m[1].replace( /_/g, "" ) );
	const unit = m[2] === "Second" ? 1000 : m[2] === "Minute" ? 60000 : 1;
	return Number.isFinite( n ) ? n * unit : null;
}

/*
================
pinHash
================
*/
export function pinHash( region: string ): string {
	return createHash( "sha256" ).update( region ).digest( "hex" ).slice( 0, PIN_HEX );
}

/*
================
settingValue

What a default deploy runs for one setting: its catalogue default when
the GameWorld applies it (Catalogue: true), else "" (native).
================
*/
export function settingValue( source: string, env: string ): AnchorReading {
	const line = source.split( /\r?\n/ ).find( l => l.includes( `Env: "${env}"` ) );
	if ( !line ) return { ok: false, why: `setting ${env} is not in the shard settings catalogue` };
	const def = /Default:\s*"([^"]*)"/.exec( line )?.[1] ?? "";
	return { ok: true, value: /Catalogue:\s*true/.test( line ) ? def : "" };
}

/*
================
readServerAnchors

Reads every anchor the facts name from the server module at serverRoot
(the source the local shard is built from).
================
*/
export function readServerAnchors( serverRoot: string, facts: readonly FactDef[], now = new Date() ): AnchorFile {
	const files = new Map<string, string | null>();
	const read = ( rel: string ): string | null => {
		if ( !files.has( rel ) ) {
			const full = join( serverRoot, rel );
			files.set( rel, existsSync( full ) ? readFileSync( full, "utf8" ) : null );
		}
		return files.get( rel )!;
	};
	const readings: Record<string, AnchorReading> = {};
	const local = localSettings( read( LOCAL_ENV_FILE ) );
	for ( const fact of facts ) {
		for ( const a of fact.server ?? [] ) {
			const key = anchorKey( a );
			if ( readings[key] ) continue;
			const source = read( a.kind === "setting" ? SETTINGS_FILE : a.file );
			if ( source === null ) {
				readings[key] = { ok: false, why: `${a.kind === "setting" ? SETTINGS_FILE : a.file} is missing` };
				continue;
			}
			if ( a.kind === "setting" ) {
				const named = local.get( a.env );
				readings[key] = named !== undefined ? { ok: true, value: named } : settingValue( source, a.env );
				continue;
			}
			const region = goRegion( source, a.name );
			if ( region === null ) {
				readings[key] = { ok: false, why: `${a.name} is no longer in ${a.file}` };
			} else if ( a.kind === "pin" ) {
				readings[key] = { ok: true, sha: pinHash( region ) };
			} else {
				const value = goConstValue( region.split( "\n" )[0] );
				readings[key] = value === null ?
					{ ok: false, why: `${a.name} in ${a.file} is no longer a plain number` } :
					{ ok: true, value: String( value ) };
			}
		}
	}
	return { format: "sro-knowledge-anchors", version: 1, readAt: now.toISOString(), readings };
}

/*
================
parseAnchorFile
================
*/
export function parseAnchorFile( value: unknown ): AnchorFile | null {
	const f = value as Partial<AnchorFile> | null;
	if ( !f || f.format !== "sro-knowledge-anchors" || f.version !== 1 || typeof f.readings !== "object" ) return null;
	return f as AnchorFile;
}

// ============================================================================
// the shard's textdata

export interface GameTables {
	// One textdata file, e.g. "leveldata.txt".
	rows( file: string ): readonly string[][];
	// Every numbered file of a family, e.g. "itemdata" -> itemdata_5000.txt, ...
	family( base: string ): readonly string[][];
}

/*
================
textdataTables

The shard's textdata, each file read once on first use.
================
*/
export function textdataTables( dir: string ): GameTables {
	const cache = new Map<string, readonly string[][]>();
	const rows = ( file: string ): readonly string[][] => {
		let r = cache.get( file );
		if ( !r ) {
			const full = join( dir, file );
			if ( !existsSync( full ) ) throw new Error( `textdata ${file} is missing` );
			r = readUtf16Rows( full );
			cache.set( file, r );
		}
		return r;
	};
	return {
		rows,
		family( base ) {
			const key = `${base}_*`;
			let r = cache.get( key );
			if ( !r ) {
				const pattern = new RegExp( `^${base}_\\d+\\.txt$`, "i" );
				const names = existsSync( dir ) ? readdirSync( dir ).filter( f => pattern.test( f ) ).sort() : [];
				if ( !names.length ) throw new Error( `textdata ${base}_*.txt is missing` );
				r = names.flatMap( f => rows( f ) );
				cache.set( key, r );
			}
			return r;
		}
	};
}

// ============================================================================
// verdicts

export type Status = "confirmed" | "differs" | "shard" | "withheld";

export interface Verdict {
	readonly id: string;
	readonly topic: Topic;
	readonly status: Status;
	// What the model is told; for a withheld fact, why it is not.
	readonly text: string;
	readonly wiki?: WikiClaim;
	// Where the answer came from, in a few words each.
	readonly checked: readonly string[];
}

/*
================
shortFile

A server path as the model reads it: "social/party/register.go".
================
*/
function shortFile( file: string ): string {
	return file.replace( /^internal\/(game\/)?/, "" );
}

/*
================
judge

One fact against the shard: every server anchor must read and every pin
must match its review; then the data, the text and the wiki verdict.
================
*/
export function judge( fact: FactDef, anchors: AnchorFile | null, tables: GameTables | null ): Verdict {
	const withheld = ( why: string ): Verdict => ({
		id: fact.id,
		topic: fact.topic,
		status: "withheld",
		text: why,
		checked: []
	});
	const c: Record<string, number> = {}, s: Record<string, string> = {};
	const checked = new Set<string>();
	for ( const a of fact.server ?? [] ) {
		const reading = anchors?.readings[anchorKey( a )];
		if ( !reading ) return withheld( "the server source was not read when the MCP was built (rebuild it)" );
		if ( !reading.ok ) return withheld( reading.why ?? "its server check failed" );
		if ( a.kind === "pin" ) {
			if ( reading.sha !== a.sha ) {
				return withheld( `the rule ${a.name} in ${shortFile( a.file )} changed since it was checked` );
			}
			checked.add( `server ${shortFile( a.file )}` );
		} else if ( a.kind === "const" ) {
			c[a.name] = Number( reading.value );
			checked.add( `server ${shortFile( a.file )}` );
		} else {
			s[a.env] = reading.value ?? "";
			checked.add( "shard settings" );
		}
	}
	let data: unknown = undefined;
	if ( fact.data ) {
		if ( !tables ) return withheld( "the game data is not available" );
		try {
			data = fact.data( tables, { c, s, data: undefined } );
		} catch ( error ) {
			return withheld( error instanceof Error ? error.message : String( error ) );
		}
		checked.add( "game data" );
	}
	const values: FactValues = { c, s, data };
	let text: string, holds: boolean | undefined;
	try {
		text = fact.tell( values );
		holds = fact.wiki && fact.holds ? fact.holds( values ) : undefined;
	} catch ( error ) {
		return withheld( error instanceof Error ? error.message : String( error ) );
	}
	return {
		id: fact.id,
		topic: fact.topic,
		status: holds === undefined ? "shard" : holds ? "confirmed" : "differs",
		text,
		...(fact.wiki ? { wiki: fact.wiki } : {}),
		checked: [ ...checked ]
	};
}

// ============================================================================
// answers

/*
================
factLines

One fact as the model reads it: the shard's answer, where it was checked,
and, when the guides say otherwise, what they say.
================
*/
function factLines( v: Verdict ): string[] {
	const lines = [ `- ${v.text}`, `  (checked: ${v.checked.join( ", " )})` ];
	if ( v.status === "differs" && v.wiki ) {
		lines.push( `  Guides say otherwise: ${v.wiki.says} [${v.wiki.era}]. Use this server's answer.` );
	} else if ( v.status === "confirmed" ) {
		lines.push( "  The community guides agree." );
	}
	return lines;
}

/*
================
topicAnswer

The facts of one topic (or those matching a search), checked ones first
and the withheld ones named at the end.
================
*/
export function topicAnswer( verdicts: readonly Verdict[], title: string ): string {
	const usable = verdicts.filter( v => v.status !== "withheld" );
	const held = verdicts.filter( v => v.status === "withheld" );
	if ( !verdicts.length ) return `No facts about ${title}.`;
	const out = [ `Facts about ${title}, checked on this server:` ];
	for ( const v of usable ) out.push( ...factLines( v ) );
	if ( !usable.length ) out.push( "(none could be checked)" );
	if ( held.length ) {
		out.push( "Not given, because they could not be checked on this server (do not rely on memory for these):" );
		for ( const v of held ) out.push( `- ${v.id}: ${v.text}` );
	}
	return out.join( "\n" );
}

/*
================
overviewAnswer

Without a topic: what can be asked, and every place where the guides are
wrong for this server, which is what a model most needs before it plans.
================
*/
export function overviewAnswer( verdicts: readonly Verdict[] ): string {
	const out = [ "Game facts checked on this server. Ask for a topic to read them:" ];
	for ( const topic of TOPICS ) {
		const of = verdicts.filter( v => v.topic === topic );
		if ( !of.length ) continue;
		const usable = of.filter( v => v.status !== "withheld" ).length;
		out.push(
			`- ${topic}: ${usable} fact${usable === 1 ? "" : "s"}${
				usable < of.length ? ` (${of.length - usable} withheld)` : ""
			}`
		);
	}
	const differs = verdicts.filter( v => v.status === "differs" );
	if ( differs.length ) {
		out.push( "", "Where the community guides are wrong for this server:" );
		for ( const v of differs ) out.push( `- [${v.topic}] ${v.text}` );
	}
	return out.join( "\n" );
}

/*
================
searchVerdicts
================
*/
export function searchVerdicts( verdicts: readonly Verdict[], query: string ): Verdict[] {
	const words = query.toLowerCase().split( /\s+/ ).filter( Boolean );
	return verdicts.filter( v => {
		const hay = `${v.id} ${v.topic} ${v.text} ${v.wiki?.says ?? ""}`.toLowerCase();
		return words.every( w => hay.includes( w ) );
	} );
}
