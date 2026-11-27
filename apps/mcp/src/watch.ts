/*
===========================================================================

watch.ts - a live page for the player: watch your AI play

The AI plays without a screen. This serves one small page on localhost
that shows what it is doing: bars, a radar of what is around it, the
current behaviour, playbook and goals, and the event stream. Read only:
the page cannot command the character. /login (login.ts) is where the
player gives the AI its game account.

The same port carries the AI co-pilot's WebSocket (copilot.ts): the
player's game window connects to it to let the AI play there.

===========================================================================
*/
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { potionCount, potionSlot } from "./actions";
import { experiencePercent, type Ctx } from "./context";
import { distance } from "./geo";
import { handleLogin } from "./login";
import { zoneName } from "./names";
import { describeRule } from "./rules";
import { describeGoal, potionName } from "./runtime";

const RADAR_RADIUS = 60;
const EVENT_ROWS = 40;
const PORT_TRIES = 10;

/*
================
watchState
================
*/
function watchState( ctx: Ctx ) {
	const { client: c, runtime: rt } = ctx.session;
	if ( !c || !rt || !c.inWorld() ) {
		return {
			connected: false,
			phase: c?.session?.phase ?? "not connected",
			presence: c?.presence ?? "",
			events: c ? c.eventsSince( 0 ).slice( -EVENT_ROWS ) : []
		};
	}
	const g = c.gameplay, p = g?.progression, me = c.localVitals(), here = c.localPosition();
	const target = g?.target ? c.tracked().find( e => e.gid === g.target ) : undefined;
	const nearby = here ?
		c.tracked()
			.map( e => ({ e, d: distance( here.point, e.pos ) }) )
			.filter( r => r.d <= RADAR_RADIUS )
			.map( ( { e, d } ) => ({
				kind: e.raw.groundItem ? "item" : e.kind,
				name: e.name,
				level: e.level,
				rank: e.rank,
				dx: e.pos.x - here.point.x,
				dy: e.pos.y - here.point.y,
				d,
				hpPct: e.maxHp && e.hp !== undefined ? Math.round( (e.hp / e.maxHp) * 100 ) : undefined,
				target: e.gid === g?.target
			}) ) :
		[];
	return {
		connected: true,
		character: c.session?.character ?? "",
		presence: c.presence,
		level: p?.level,
		expPct: experiencePercent( c ),
		hp: me?.hp,
		maxHp: me?.maxHp,
		mp: me?.mp,
		maxMp: me?.maxMp,
		gold: p?.gold,
		sp: p?.skillPoints,
		statPoints: p?.statPoints,
		dead: c.isDead(),
		position: here ?
			{ x: Math.round( here.point.x ), y: Math.round( here.point.y ), zone: zoneName( here.regionId ) ?? "" } :
			null,
		target: target ?
			{
				name: target.name,
				hpPct: target.maxHp && target.hp !== undefined ?
					Math.round( (target.hp / target.maxHp) * 100 ) :
					undefined
			} :
			null,
		behaviour: rt.huntSummary(),
		kills: c.kills,
		potions: {
			hp: potionCount( c, "hp" ),
			mp: potionCount( c, "mp" ),
			hpNext: potionName( c, potionSlot( c, "hp" ) ),
			mpNext: potionName( c, potionSlot( c, "mp" ) )
		},
		rules: rt.rules.map( describeRule ),
		goals: rt.goals.map( goal => ({
			label: describeGoal( goal ),
			progress: rt.goalProgress( goal ),
			target: goal.target
		}) ),
		nearby,
		radius: RADAR_RADIUS,
		events: c.eventsSince( 0 ).slice( -EVENT_ROWS )
	};
}

/*
================
startWatch

Listens on 127.0.0.1, trying a few ports from the configured one.
Resolves with the page URL, or "" when disabled or no port was free.
WebSocket upgrades go to upgrade (the co-pilot), or are refused.
================
*/
export async function startWatch(
	ctx: Ctx,
	firstPort: number,
	upgrade?: ( req: IncomingMessage, socket: Duplex, head: Buffer, port: number ) => void
): Promise<string> {
	if ( !firstPort ) return "";
	let boundPort = 0;
	const handler = createServer( ( req, res ) => {
		// DNS rebinding: a page on another name resolved to 127.0.0.1 still
		// sends its own Host. Only the loopback names this server bound pass.
		if ( !watchHostAllowed( req.headers.host, boundPort ) ) {
			res.writeHead( 403, { "content-type": "text/plain" } );
			res.end( "forbidden" );
			return;
		}
		res.setHeader( "x-content-type-options", "nosniff" );
		// The player's own sign-in for the AI (an installed kit has no password in its registration).
		if ( req.url === "/login" || req.url?.startsWith( "/login?" ) ) {
			handleLogin( ctx, req, res, boundPort );
			return;
		}
		if ( req.url?.startsWith( "/state" ) ) {
			res.writeHead( 200, { "content-type": "application/json", "cache-control": "no-store" } );
			res.end( JSON.stringify( watchState( ctx ) ) );
			return;
		}
		res.writeHead( 200, { "content-type": "text/html; charset=utf-8" } );
		res.end( PAGE );
	} );
	handler.on( "upgrade", ( req: IncomingMessage, socket: Duplex, head: Buffer ) => {
		if ( upgrade ) upgrade( req, socket, head, boundPort );
		else socket.destroy();
	} );
	for ( let port = firstPort; port < firstPort + PORT_TRIES; port++ ) {
		const bound = await new Promise<boolean>( resolve => {
			const onError = () => resolve( false );
			handler.once( "error", onError );
			handler.listen( port, "127.0.0.1", () => {
				handler.off( "error", onError );
				resolve( true );
			} );
		} );
		if ( bound ) {
			boundPort = port;
			watchServer = handler;
			return `http://127.0.0.1:${port}/`;
		}
	}
	return "";
}

let watchServer: Server | null = null;

/*
================
watchHostAllowed

The Host header of a request to the watch page: only 127.0.0.1 or
localhost on the bound port.
================
*/
export function watchHostAllowed( host: string | undefined, port: number ): boolean {
	return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

export function stopWatch() {
	watchServer?.close();
	watchServer = null;
}

// ============================================================================
// the page

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Silkroad MCP — watch</title>
<style>
:root {
	--bg: #10141c; --panel: #171d28; --line: #263042; --fg: #e6ebf2; --muted: #8d9bb0;
	--gold: #e2b85c; --hp: #e0565b; --mp: #4f8fe6; --exp: #d8b04a; --ok: #59c48b;
	--monster: #e06a5a; --player: #5fa8ff; --npc: #e2c35c; --item: #f0d27a; --other: #9aa6b8;
	font-family: "Segoe UI", system-ui, sans-serif;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font-size: 15px; }
header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 18px; padding: 16px 22px; border-bottom: 1px solid var(--line); }
header h1 { margin: 0; font-size: 22px; letter-spacing: .01em; }
header .sub { color: var(--muted); }
header .live { margin-left: auto; font-size: 13px; color: var(--muted); }
header .live b { color: var(--ok); }
main { display: grid; grid-template-columns: minmax(260px, 1fr) minmax(300px, 420px) minmax(280px, 1.2fr); gap: 16px; padding: 16px 22px; }
@media (max-width: 1100px) { main { grid-template-columns: 1fr; } }
section { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; min-width: 0; }
h2 { margin: 0 0 10px; font-size: 13px; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); font-weight: 600; }
.bar { margin: 8px 0 12px; }
.bar .label { display: flex; justify-content: space-between; font-size: 13px; color: var(--muted); margin-bottom: 4px; }
.bar .label b { color: var(--fg); font-variant-numeric: tabular-nums; }
.track { height: 12px; background: #0b0f16; border-radius: 6px; overflow: hidden; }
.fill { height: 100%; border-radius: 6px; transition: width .4s; }
.grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 6px 0 14px; }
.cell { background: #0f141d; border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; }
.cell span { display: block; font-size: 12px; color: var(--muted); }
.cell b { font-size: 17px; font-variant-numeric: tabular-nums; }
.kv { display: grid; grid-template-columns: 96px 1fr; gap: 6px 10px; font-size: 14px; }
.kv dt { color: var(--muted); }
.kv dd { margin: 0; overflow-wrap: anywhere; }
ul.list { margin: 6px 0 0; padding-left: 18px; font-size: 13.5px; }
ul.list li { margin: 3px 0; }
canvas { width: 100%; aspect-ratio: 1; display: block; background: radial-gradient(circle, #141b27 0%, #0d1119 70%); border-radius: 50%; }
.legend { display: flex; flex-wrap: wrap; gap: 6px 14px; margin-top: 10px; font-size: 13px; color: var(--muted); }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 6px; vertical-align: -1px; }
#events { max-height: 640px; overflow-y: auto; font-size: 13.5px; }
.ev { display: grid; grid-template-columns: 72px 92px 1fr; gap: 8px; padding: 5px 0; border-bottom: 1px solid var(--line); }
.ev time { color: var(--muted); font-variant-numeric: tabular-nums; }
.ev .k { font-size: 12px; color: var(--gold); }
.ev .k.bad { color: var(--hp); } .ev .k.good { color: var(--ok); }
.ev .t { overflow-wrap: anywhere; }
.dead { color: var(--hp); font-weight: 700; }
.offline { padding: 40px 22px; color: var(--muted); }
</style>
</head>
<body>
<header>
	<h1 id="name">Silkroad MCP</h1>
	<span class="sub" id="where">waiting for the AI to connect…</span>
	<span class="live">updates every second · <b id="clock">—</b></span>
</header>
<main id="main" hidden>
	<section>
		<h2>Character</h2>
		<div class="bar"><div class="label"><span>HP</span><b id="hpText">—</b></div><div class="track"><div class="fill" id="hp" style="background:var(--hp)"></div></div></div>
		<div class="bar"><div class="label"><span>MP</span><b id="mpText">—</b></div><div class="track"><div class="fill" id="mp" style="background:var(--mp)"></div></div></div>
		<div class="bar"><div class="label"><span>EXP</span><b id="expText">—</b></div><div class="track"><div class="fill" id="exp" style="background:var(--exp)"></div></div></div>
		<div class="grid">
			<div class="cell"><span>Gold</span><b id="gold">—</b></div>
			<div class="cell"><span>Kills</span><b id="kills">—</b></div>
			<div class="cell"><span>SP / points</span><b id="points">—</b></div>
		</div>
		<dl class="kv">
			<dt>Played</dt><dd id="presence">—</dd>
			<dt>Doing</dt><dd id="behaviour">—</dd>
			<dt>Target</dt><dd id="target">—</dd>
			<dt>Potions</dt><dd id="potions">—</dd>
		</dl>
		<h2 style="margin-top:16px">Goals</h2>
		<ul class="list" id="goals"></ul>
		<h2 style="margin-top:16px">Playbook</h2>
		<ul class="list" id="rules"></ul>
	</section>
	<section>
		<h2>Around (60 units)</h2>
		<canvas id="radar" aria-label="Radar of nearby monsters, players, NPCs and items"></canvas>
		<div class="legend">
			<span><i style="background:var(--monster)"></i>monster</span>
			<span><i style="background:var(--player)"></i>player</span>
			<span><i style="background:var(--npc)"></i>NPC</span>
			<span><i style="background:var(--item)"></i>item</span>
		</div>
	</section>
	<section>
		<h2>Events</h2>
		<div id="events"></div>
	</section>
</main>
<div class="offline" id="offline">The MCP server is running, but the AI has not entered the world yet.</div>
<script>
const $ = id => document.getElementById( id );
const colors = { monster: "#e06a5a", player: "#5fa8ff", npc: "#e2c35c", item: "#f0d27a" };
const bad = new Set( [ "death", "low-hp", "no-potion", "refused", "task-failed", "failure", "hunt-stopped" ] );
const good = new Set( [ "level-up", "goal", "task-done", "loot" ] );
function bar( id, value, max, text ) {
	const pct = max ? Math.max( 0, Math.min( 100, value / max * 100 ) ) : 0;
	$( id ).style.width = pct + "%";
	$( id + "Text" ).textContent = text;
}
function list( id, rows ) {
	const ul = $( id );
	ul.replaceChildren( ...( rows.length ? rows : [ "none" ] ).map( r => { const li = document.createElement( "li" ); li.textContent = r; return li; } ) );
}
function radar( s ) {
	// Draw in CSS pixels at the canvas's shown size, sharp on any screen.
	const cv = $( "radar" ), dpr = window.devicePixelRatio || 1, w = cv.clientWidth;
	if ( cv.width !== Math.round( w * dpr ) ) { cv.width = Math.round( w * dpr ); cv.height = Math.round( w * dpr ); }
	const g = cv.getContext( "2d" ), c = w / 2, k = ( c - 14 ) / s.radius;
	g.setTransform( dpr, 0, 0, dpr, 0, 0 );
	g.clearRect( 0, 0, w, w );
	g.strokeStyle = "#263042"; g.lineWidth = 1;
	for ( const r of [ 0.33, 0.66, 1 ] ) { g.beginPath(); g.arc( c, c, ( c - 14 ) * r, 0, Math.PI * 2 ); g.stroke(); }
	g.fillStyle = "#8d9bb0"; g.font = "12px Segoe UI, sans-serif"; g.textAlign = "center";
	g.fillText( "N", c, 12 );
	// Labels: the target first, then nearest first; a label that would
	// overlap one already placed (or the character) is left out.
	const placed = [ { x: c - 18, y: c - 14, w: 36, h: 28 } ];
	const order = s.nearby.slice().sort( ( p, q ) => ( q.target - p.target ) || p.d - q.d );
	for ( const e of s.nearby ) {
		const x = c + e.dx * k, y = c - e.dy * k;
		g.fillStyle = colors[ e.kind ] || "#9aa6b8";
		g.beginPath(); g.arc( x, y, e.kind === "item" ? 3 : e.rank ? 6.5 : 5, 0, Math.PI * 2 ); g.fill();
		if ( e.target ) { g.strokeStyle = "#ffffff"; g.lineWidth = 2; g.beginPath(); g.arc( x, y, 9, 0, Math.PI * 2 ); g.stroke(); }
	}
	g.font = "13px Segoe UI, sans-serif";
	for ( const e of order ) {
		if ( e.kind === "item" ) continue;
		const label = e.name + ( e.level ? " Lv" + e.level : "" ) + ( e.rank ? " (" + e.rank + ")" : "" );
		const x = c + e.dx * k, y = c - e.dy * k - 10, lw = g.measureText( label ).width + 6, box = { x: x - lw / 2, y: y - 13, w: lw, h: 17 };
		if ( placed.some( b => box.x < b.x + b.w && b.x < box.x + box.w && box.y < b.y + b.h && b.y < box.y + box.h ) ) continue;
		placed.push( box );
		g.fillStyle = e.target ? "#ffffff" : "#c9d2df";
		g.fillText( label, x, y );
	}
	g.fillStyle = "#59c48b"; g.beginPath(); g.moveTo( c, c - 8 ); g.lineTo( c + 6.5, c + 6 ); g.lineTo( c - 6.5, c + 6 ); g.closePath(); g.fill();
}
function events( rows ) {
	$( "events" ).replaceChildren( ...rows.slice().reverse().map( e => {
		const div = document.createElement( "div" ); div.className = "ev";
		const t = document.createElement( "time" ); t.textContent = new Date( e.at ).toLocaleTimeString( [], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false } );
		const k = document.createElement( "span" ); k.className = "k" + ( bad.has( e.kind ) ? " bad" : good.has( e.kind ) ? " good" : "" ); k.textContent = e.kind;
		const x = document.createElement( "span" ); x.className = "t"; x.textContent = e.text;
		div.append( t, k, x ); return div;
	} ) );
}
async function refresh() {
	try {
		const s = await ( await fetch( "/state", { cache: "no-store" } ) ).json();
		$( "clock" ).textContent = new Date().toLocaleTimeString();
		$( "main" ).hidden = !s.connected; $( "offline" ).hidden = s.connected;
		if ( !s.connected ) { $( "where" ).textContent = s.phase + ( s.presence ? " · " + s.presence : "" ); return; }
		$( "name" ).textContent = s.character + " · Lv " + s.level;
		$( "where" ).textContent = s.position ? s.position.zone + " (" + s.position.x + ", " + s.position.y + ")" : "";
		if ( s.dead ) { const d = document.createElement( "span" ); d.className = "dead"; d.textContent = " · DEAD"; $( "where" ).append( d ); }
		bar( "hp", s.hp, s.maxHp, s.hp + " / " + s.maxHp );
		bar( "mp", s.mp, s.maxMp, s.mp + " / " + s.maxMp );
		bar( "exp", s.expPct ?? 0, 100, s.expPct === undefined ? "—" : s.expPct.toFixed( 1 ) + "%" );
		$( "gold" ).textContent = Number( s.gold ?? 0 ).toLocaleString();
		$( "kills" ).textContent = s.kills;
		$( "points" ).textContent = ( s.sp ?? 0 ) + " / " + ( s.statPoints ?? 0 );
		$( "presence" ).textContent = s.presence || "—";
		$( "behaviour" ).textContent = s.behaviour;
		$( "target" ).textContent = s.target ? s.target.name + ( s.target.hpPct !== undefined ? " (" + s.target.hpPct + "%)" : "" ) : "none";
		$( "potions" ).textContent = "HP " + s.potions.hp + " left (next: " + s.potions.hpNext + ") · MP " + s.potions.mp + " left";
		list( "goals", s.goals.map( g => g.label + " — " + g.progress + " / " + g.target ) );
		list( "rules", s.rules );
		radar( s );
		events( s.events );
	} catch { $( "clock" ).textContent = "MCP server not reachable"; }
}
refresh(); setInterval( refresh, 1000 );
</script>
</body>
</html>`;
