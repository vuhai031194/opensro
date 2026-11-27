/*
===========================================================================

knowledge-cli.ts - check every game fact against this shard, at build time

Run through tools/verify-knowledge.mjs, which bundles this file and hands
it the owners' paths. It reads the server source the shard is built from
(every anchor in facts.ts), writes what it read for the MCP to load, then
judges every fact against that and the shard's textdata and prints the
verdicts, so a change to the server or the data shows up as a withheld
or changed fact.

	--server <dir>    the server module (apps/server)
	--textdata <dir>  the shard's textdata
	--out <file>      where the anchor readings go (dist/knowledge-anchors.json)
	--strict          exit 1 when any fact is withheld
	--pins            print every pin's current hash, marking changed ones
	--show <name>     print a pinned or constant code region, to review it

===========================================================================
*/
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FACTS } from "./facts";
import { anchorKey, goRegion, judge, readServerAnchors, textdataTables, type Verdict } from "./knowledge";
import { loadNames } from "./names";

const STATUS_MARK: Record<Verdict["status"], string> = {
	confirmed: "agrees ",
	differs: "DIFFERS",
	shard: "shard  ",
	withheld: "WITHHELD"
};

/*
================
argument
================
*/
function argument( name: string ): string | undefined {
	const at = process.argv.indexOf( name );
	return at >= 0 ? process.argv[at + 1] : undefined;
}

/*
================
main
================
*/
function main(): number {
	const server = argument( "--server" ), textdata = argument( "--textdata" ), out = argument( "--out" );
	if ( !server || !textdata ) {
		console.error(
			"usage: knowledge-cli --server <dir> --textdata <dir> [--out <file>] [--strict] [--pins] [--show <name>]"
		);
		return 2;
	}
	const show = argument( "--show" );
	if ( show ) {
		for ( const a of new Map( FACTS.flatMap( f => f.server ?? [] ).map( a => [ anchorKey( a ), a ] ) ).values() ) {
			if ( a.kind === "setting" || a.name !== show ) continue;
			console.log( `== ${a.file}` );
			console.log( goRegion( readFileSync( join( server, a.file ), "utf8" ), a.name ) ?? "(not found)" );
		}
		return 0;
	}
	const anchors = readServerAnchors( server, FACTS );
	if ( out ) writeFileSync( out, JSON.stringify( anchors, null, "\t" ) + "\n" );
	if ( process.argv.includes( "--pins" ) ) {
		for ( const fact of FACTS ) {
			for ( const a of fact.server ?? [] ) {
				if ( a.kind !== "pin" ) continue;
				const reading = anchors.readings[anchorKey( a )];
				const mark = reading?.sha === a.sha ? "    " : "NEW ";
				console.log( `${mark}${reading?.sha ?? "(unread)"}  ${fact.id}  ${a.file}#${a.name}` );
			}
		}
		return 0;
	}
	loadNames( textdata, "en" );
	const tables = textdataTables( textdata );
	const verdicts = FACTS.map( f => judge( f, anchors, tables ) );
	for ( const v of verdicts ) {
		console.log( `${STATUS_MARK[v.status]}  ${v.id}: ${v.text}` );
		if ( v.status === "differs" && v.wiki ) console.log( `          guides: ${v.wiki.says} [${v.wiki.era}]` );
	}
	const count = ( s: Verdict["status"] ) => verdicts.filter( v => v.status === s ).length;
	console.error(
		`sro-knowledge: ${verdicts.length} facts - ${count( "confirmed" )} agree with the guides, ${
			count( "differs" )
		} where the guides are wrong here, ${count( "shard" )} from this server only, ${count( "withheld" )} withheld`
	);
	return process.argv.includes( "--strict" ) && count( "withheld" ) ? 1 : 0;
}

process.exitCode = main();
