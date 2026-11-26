/*
===========================================================================

shims.ts - the few browser behaviours the client simulation expects

The simulation worker runs unchanged under Node. Node already has fetch,
WebSocket, performance and crypto.subtle; what it lacks is a cookie jar
(the Agent's title session rides a browser cookie) and a quiet stdout:
under the stdio MCP transport stdout carries protocol frames, so any
console.log from the simulation must go to stderr instead.

This module must be imported before anything from the client source.

===========================================================================
*/

// stdout belongs to the MCP transport.
// The simulation's own diagnostics are noise to an MCP host; SRO_MCP_DEBUG=1
// routes them to stderr instead.
const debug = process.env.SRO_MCP_DEBUG === "1";
const quiet = () => {};
console.log = debug ? console.error : quiet;
console.info = debug ? console.error : quiet;
console.debug = debug ? console.error : quiet;
console.warn = debug ? console.warn : quiet;

/*
================
installCookieJar

One jar per process: an MCP server drives one account at a time. Cookies
are stored by name only (single origin: the configured game edge).
================
*/
const jar = new Map<string, string>();
const USER_AGENT = "sro-mcp (AI player; Silkroad MCP)";
const realFetch = globalThis.fetch.bind( globalThis );

globalThis.fetch = async ( input: RequestInfo | URL, init: RequestInit = {} ) => {
	const headers = new Headers( init.headers ?? {} );
	// Operators can tell AI sessions apart in their access logs.
	if ( !headers.has( "user-agent" ) ) headers.set( "user-agent", USER_AGENT );
	if ( jar.size ) {
		headers.set( "cookie", [ ...jar ].map( ( [k, v] ) => `${k}=${v}` ).join( "; " ) );
	}
	const response = await realFetch( input, { ...init, headers } );
	for ( const line of response.headers.getSetCookie?.() ?? [] ) {
		const pair = line.split( ";" )[0] ?? "";
		const at = pair.indexOf( "=" );
		if ( at <= 0 ) continue;
		const name = pair.slice( 0, at ).trim(), value = pair.slice( at + 1 ).trim();
		if ( /max-age=0|expires=thu, 01 jan 1970/i.test( line ) || value === "" ) jar.delete( name );
		else jar.set( name, value );
	}
	return response;
};

export function clearCookies() {
	jar.clear();
}
