/*
===========================================================================

actions.ts - errands an AI player runs: NPCs, shops, repairs, supplies

Each errand is a short sequence of the same commands a player's clicks
send, waiting on the game's own answers between steps. The MCP tools call
them one by one; the runtime chains them when a playbook rule sends the
character to town to restock. Every function throws an Error whose
message the model can read.

===========================================================================
*/
import { noteRecall } from "./reverse";
import { POTION_BAG_SIZES, potionGrowth } from "./surplus";
import type { HeadlessClient, TrackedEntity } from "./client";
import { distance, fromWorld, toWorld, type WorldPoint } from "./geo";
import { dismount, ride, RIDE_MIN_WALK, RIDING } from "./mount";
import { closeNpc, type NavQuery, npcOpen, walkTo } from "./nav";
import { crossToward } from "./travel";
import {
	codenameForRef,
	itemSearch,
	levelForCodename,
	nameForCodename,
	nameForRef,
	places,
	searchKey,
	text
} from "./names";
import { parseRefusal, refusalMeaning } from "./refusals";

// The selected NPC's service bits (the targeting answer's capabilities).
const NPC_SERVICES: readonly [number, string][] = [
	[ 0x801, "shop" ],
	[ 0x2, "talk" ],
	[ 0x8, "repair" ],
	[ 0x40, "return point" ],
	[ 0x200, "withdraw" ],
	[ 0x4000, "guild storage" ]
];
const SERVICE_REPAIR = 0x8;
// Worn gear at this share of its durability or more counts as repaired.
const REPAIRED_SHARE = 0.85;
// Asked twice and not a coin taken, only less than this is a repair that failed:
// a set just repaired read as 82% and failed the errand (play, 2026-12-04).
const UNREPAIRED_SHARE = 0.75;
const REPAIR_ATTEMPTS = 2;
const NPC_REACH = 3;
// A walk toward an NPC out of sight ends once it is in sight this near.
const NPC_SIGHT_STOP = 25;
const APPROACH_MS = 45000;
// Bag slots start after the 13 equipment slots.
export const BAG_FIRST_SLOT = 13;
// A shop sale line carries at most this many (and each offer its own limit).
const MAX_BUY_PER_LINE = 50;
// Purchase refusals buy answers itself (refusals.ts INVENTORY_REFUSALS).
const SHOP_CLOSED_REFUSAL = 0x02;
const NO_GOLD_REFUSAL = 0x0f;
const REPAIR_ALL_SLOTS = 2;
const REPAIR_WAIT_MS = 5000;
const SHOP_GOODS_MS = 4000;
// How long a shop step waits for an earlier item move to be answered.
const INVENTORY_IDLE_MS = 4000;
// Selecting an NPC: tries, and the wait for each answer.
const SELECT_ATTEMPTS = 2;
const SELECT_WAIT_MS = 4000;
// The client's own limit on an unanswered selection (targeting.ts
// REPLY_LIMIT_MS).
const SELECT_PENDING_MS = 95000;
// Other spots to try the selection from: around the NPC at this radius.
const SELECT_SIDES = [ 0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2 ];
const SELECT_SIDE_RADIUS = 4;
const SELECT_SIDE_WALK_MS = 8000;
// How long a shop open may take to show as sent.
const SHOP_SENT_MS = 1500;
// A walk to an NPC longer than this (map units: about two minutes at run
// speed) reads a return scroll first when the bag holds one. The cast
// (30, 15 or 5 s by grade; damage does not cancel it, sro_facts
// items.return-scroll) beats the walk, and a town has every service. The
// Thief Den scroll goes elsewhere and is never read for this.
const RECALL_WALK = 600;
const TOWN_RADIUS = 300;
// The mall's Instant Return Scroll (ITEM_MALL_RETURN_SCROLL_HIGH_SPEED, 3
// silk) is a return scroll too, and the quickest: read first.
const RETURN_SCROLL = /^(ITEM_ETC_SCROLL_RETURN_(0\d|NEWBIE_\d+)|ITEM_MALL_RETURN_SCROLL_HIGH_SPEED)$/;
const INSTANT_RETURN = "ITEM_MALL_RETURN_SCROLL_HIGH_SPEED";

// Whether the codename is a return scroll (RETURN_SCROLL).
export function isReturnScroll( codename: string | undefined ): boolean {
	return !!codename && RETURN_SCROLL.test( codename );
}
// The longest cast plus the travel to town; a refused scroll (a summoned
// transport, a murderer) gives up after this and walks.
const RECALL_WAIT_MS = 45000;
// The server refuses a scroll while one of the character's casts is open,
// a normal attack too (returnCastAdmission): a step ends the attack loop,
// and the swing still under way ends within this.
const RECALL_SETTLE_MS = 2000;
const RECALL_TRIES = 3;
// The town last stood in still starts area walks this near (walkOrigin).
const HOME_NEAR = 2000;
const DIED_ON_THE_WAY =
	"The character died on the way. Call sro_revive first: where=town (any level) or where=here (up to level 10).";

// The Item Mall's potion bags (ITEM_MALL_HP_SUPERSET_2_BAG .. _5_BAG and the
// MP ones) are potions too: one stack of up to 1,000 drinks (itemdata max
// stack 1000), each healing 220/370/570/820. Unmatched, the auto-potion
// never drank them and the supply trip walked to the Herbalist anyway.
// The Stable-Keeper's kits are the pet's (ITEM_ETC_COS_HP_POTION, attack-pet.ts).
const HP_POTION = /^(?!ITEM_ETC_COS_).*(_HP_(S)?POTION|_ALL_(S)?POTION|_ALL_HERB|HP_RECOVER|_HP_SUPERSET_\d+_BAG)/;
const MP_POTION = /(_MP_(S)?POTION|_ALL_(S)?POTION|_ALL_HERB|MP_RECOVER|_MP_SUPERSET_\d+_BAG)/;
export const POTION_BAG = /^ITEM_MALL_(HP|MP)_SUPERSET_(\d+)_BAG$/;
const GRAIN = /^ITEM_ETC_(HP|MP|ALL)_SPOTION_/;
// The share of the pool a grain restores (itemdata).
const GRAIN_SHARE = 0.25;
// A plain potion's base by its size, 1 to 5 (itemdata, the HP and MP
// columns of ITEM_ETC_{HP,MP,ALL}_POTION_0n): the mall bags of one size
// share it (surplus.ts POTION_BAG_SIZES). The server grows a base with the
// drinker's STR (HP) or INT (MP) and level (potionGrowth).
const POTION_HEALS = [ 0, 120, 220, 370, 570, 820 ] as const;
const PLAIN_POTION = /_(?:HP|MP|ALL)_POTION_0(\d)/;
// Item queries by kind rather than by name: the cheapest potion of that
// kind the open shop sells. Names and codenames differ between game
// versions (on the VSRO base the Herbalist's first herb is the all-round
// ITEM_ETC_ALL_POTION_01), the kind does not.
export const POTION_KINDS: Readonly<Record<string, RegExp>> = {
	"hp-potion": HP_POTION,
	"mp-potion": MP_POTION,
	// The universal pill against freeze and damage over time (runtime-cure.ts).
	"cure-pill": /^ITEM_ETC_CURE_ALL_/
};

export function services( bits: number ): string[] {
	return NPC_SERVICES.filter( ( [bit] ) => (bits & bit) !== 0 ).map( ( [, name] ) => name );
}

// ============================================================================
// supplies

/*
================
noteDrink / runningPotion

A potion of a fixed amount heals in five one-second steps, one potion at a
time on each gauge, and every HP drink shares one reuse lane (the server's
item/recovery/queue.go and itemuse.go): one drunk meanwhile only waits its
turn. A level-54 hybrid drank twelve to nineteen in 15 s against giants and
sank to 0 (playtest, 2026-11-30). While one runs, it counts as cooling, so
only a grain, which heals all at once, is drunk. A drink for one gauge (lane)
runs on that gauge only: vigor potions drunk for HP at the 65% line held
every MP potion back for minutes, MP at 13 of 1,820 with 722 X-large in the
bag (sro-62, 2026-12-01).
================
*/
const POTION_RUN_MS = 4000;
const potionRuns = new WeakMap<HeadlessClient, { hp: number; mp: number; }>();

export function noteDrink( c: HeadlessClient, codename: string, lane?: "hp" | "mp" ) {
	if ( GRAIN.test( codename ) ) return;
	const runs = potionRuns.get( c ) ?? { hp: 0, mp: 0 }, now = Date.now();
	if ( HP_POTION.test( codename ) && lane !== "mp" ) runs.hp = now;
	if ( MP_POTION.test( codename ) && lane !== "hp" ) runs.mp = now;
	potionRuns.set( c, runs );
}

export function runningPotion( c: HeadlessClient, codename: string ): boolean {
	const runs = potionRuns.get( c ), now = Date.now();
	if ( !runs || GRAIN.test( codename ) ) return false;
	return HP_POTION.test( codename ) && now - runs.hp < POTION_RUN_MS ||
		MP_POTION.test( codename ) && now - runs.mp < POTION_RUN_MS;
}

/*
================
drinkHeals

What one drink of codename restores of a pool this large, a plain potion
or bag grown by growth; 0 when the tables do not say (herbs). A grain in a
pool not known yet ranks first, as it did before the pool was weighed.
================
*/
function drinkHeals( codename: string, pool: number, growth: number ): number {
	if ( GRAIN.test( codename ) ) return pool ? pool * GRAIN_SHARE : Number.MAX_SAFE_INTEGER;
	const bag = POTION_BAG.exec( codename );
	const base = bag ?
		POTION_BAG_SIZES.find( b => b.size === Number( bag[2] ) )?.heals ?? 0 :
		POTION_HEALS[Number( PLAIN_POTION.exec( codename )?.[1] ?? 0 )] ?? 0;
	return base * growth;
}

/*
================
potionSlot

The bag slot holding the recovery item for kind that restores the most of
this pool, a grain on a tie (it frees a slot). Weighing a grain's quarter
against a potion's base alone, a level-54 hybrid drank grains of some 900
HP twelve to nineteen times against giants, X-large potions of some 3,400
beside them, and sank to 6% (playtest, 2026-11-30).
================

noHp leaves out whatever restores HP, vigor drinks included: on a zombie a
heal is damage. cooling leaves out what cannot be drunk yet: a grain on its
cooldown held every MP drink back for 45 s of a giant fight, 900 potions
of each size unused in the bag (playtest, 2026-11-30).
================
*/
export function potionSlot(
	c: HeadlessClient,
	kind: "hp" | "mp",
	noHp = false,
	cooling?: ( slot: number ) => boolean
): number | undefined {
	const pattern = kind === "hp" ? HP_POTION : MP_POTION;
	const held = (c.gameplay?.inventory ?? []).filter( item =>
		item.slot >= BAG_FIRST_SLOT && !!item.codename && pattern.test( item.codename ) && item.quantity > 0 &&
		!(noHp && HP_POTION.test( item.codename )) && !cooling?.( item.slot )
	);
	// A gacha grain restores a quarter of HP or MP: at a low level more than
	// a potion, later far less (a hybrid drank its grains at 2383 HP beside
	// a bag healing 820 and more a drink, and died, playtest 2026-11-30).
	const me = c.localVitals?.(), pool = (kind === "hp" ? me?.maxHp : me?.maxMp) ?? 0;
	const p = c.gameplay?.progression, stats = p?.stats as { strength?: number; intellect?: number; } | undefined;
	const growth = potionGrowth( p?.level ?? 1, (kind === "hp" ? stats?.strength : stats?.intellect) ?? 0 );
	const heals = ( codename = "" ) => drinkHeals( codename, pool, growth );
	const grain = ( codename = "" ) => GRAIN.test( codename ) ? 1 : 0;
	return [ ...held ].sort( ( a, b ) =>
		heals( b.codename ) - heals( a.codename ) || grain( b.codename ) - grain( a.codename )
	)[0]?.slot;
}

/*
================
potionBagCount

Drinks left in mall potion bags of kind.
================
*/
export function potionBagCount( c: HeadlessClient, kind: "hp" | "mp" ): number {
	return (c.gameplay?.inventory ?? [])
		.filter( item => {
			const bag = POTION_BAG.exec( item.codename ?? "" );
			return item.slot >= BAG_FIRST_SLOT && !!bag && bag[1] === kind.toUpperCase();
		} )
		.reduce( ( sum, item ) => sum + item.quantity, 0 );
}

/*
================
potionCount
================
*/
export function potionCount( c: HeadlessClient, kind: "hp" | "mp" ): number {
	const pattern = kind === "hp" ? HP_POTION : MP_POTION;
	return (c.gameplay?.inventory ?? [])
		.filter( item => item.slot >= BAG_FIRST_SLOT && !!item.codename && pattern.test( item.codename ) )
		.reduce( ( sum, item ) => sum + item.quantity, 0 );
}

/*
================
freeBagSlots
================
*/
export function freeBagSlots( c: HeadlessClient ): number | undefined {
	const size = c.gameplay?.inventorySlotCount;
	if ( !size ) return undefined;
	const used = (c.gameplay?.inventory ?? []).filter( item => item.slot >= BAG_FIRST_SLOT ).length;
	return Math.max( 0, size - BAG_FIRST_SLOT - used );
}

/*
================
itemCount

How many of an item whose display name or codename contains name.
================
*/
export function itemCount( c: HeadlessClient, name: string ): number {
	const wanted = name.toLowerCase();
	return (c.gameplay?.inventory ?? [])
		.filter( item =>
			item.slot >= BAG_FIRST_SLOT &&
			itemSearch( item.codename ).includes( wanted )
		)
		.reduce( ( sum, item ) => sum + item.quantity, 0 );
}

// ============================================================================
// NPCs

// The town roles errands ask for by name. Hotan's potion seller is no
// "Herbalist" (Potion Merchant Manina) and the western smiths are weapon
// traders, so a hunt outside Hotan paid 5,000 gold to shop in Donwhang
// (play, 2026-11-29). Every town's codename names the role.
const TOWN_ROLES: Readonly<Record<string, RegExp>> = {
	herbalist: /^NPC_[A-Z]+_POTION$/i,
	blacksmith: /^NPC_[A-Z]+_SMITH$/i,
	"protector trader": /^NPC_[A-Z]+_ARMOR$/i,
	"accessory trader": /^NPC_[A-Z]+_ACCESSORY$/i,
	"stable-keeper": /^NPC_[A-Z]+_HORSE$/i
};

/*
================
findNpc

An NPC in view by gid, or the nearest whose name contains name.
================
*/
export function findNpc( c: HeadlessClient, gid?: number, name?: string ): TrackedEntity | undefined {
	const npcs = c.tracked().filter( e => e.kind === "npc" );
	if ( gid !== undefined ) return npcs.find( e => e.gid === gid );
	const wanted = (name ?? "").toLowerCase();
	const here = c.localPosition()?.point;
	return npcs
		.filter( e => npcMatches( e, wanted ) )
		.sort( ( a, b ) => (here ? distance( here, a.pos ) - distance( here, b.pos ) : 0) )[0];
}

/*
================
npcMatches

A codename asks for that NPC exactly; anything else is part of a name.
Codenames nest (NPC_CH_GENARAL, the Jangan general, is the start of
NPC_CH_GENARAL_SW, _SP and _BO), so a part match sent a quest hand-in to
the nearest of the four (playtest, 2026-11-27). A town role (TOWN_ROLES) is also any
town's NPC of that role, whatever its name.
================
*/
function npcMatches( npc: { readonly codename?: string; readonly search: string; }, wanted: string ): boolean {
	if ( TOWN_ROLES[wanted]?.test( npc.codename ?? "" ) ) return true;
	return /^npc_[a-z0-9_]+$/.test( wanted ) ? npc.codename?.toLowerCase() === wanted : npc.search.includes( wanted );
}

/*
================
nearestPlace

The nearest NPC of the world directory whose name contains name.
================
*/
export function nearestPlace( c: HeadlessClient, name: string ): { name: string; at: WorldPoint; } | undefined {
	const here = c.localPosition()?.point;
	if ( !here ) return undefined;
	const wanted = name.toLowerCase();
	let best: { name: string; at: WorldPoint; } | undefined, bestDistance = Infinity;
	for ( const p of places ) {
		if ( !npcMatches( p, wanted ) ) continue;
		const at = toWorld( p.regionId, p.x, p.z );
		if ( at.dungeon ) continue;
		const d = distance( here, at );
		if ( d < bestDistance ) {
			best = { name: p.name, at };
			bestDistance = d;
		}
	}
	return best;
}

/*
================
placePoints

Every outdoor spot of the world directory's NPCs whose name contains
name (e.g. every Herbalist, for the hunt guide's supply walk).
================
*/
export function placePoints( name: string ): WorldPoint[] {
	const wanted = name.toLowerCase();
	return places
		.filter( p => npcMatches( p, wanted ) )
		.map( p => toWorld( p.regionId, p.x, p.z ) )
		.filter( at => !at.dungeon );
}

/*
================
goToNpc

Walk next to an NPC (in view, or found in the world directory and walked
toward until it comes into view) and select it. Returns the NPC and the
services it offers.
================
*/
export async function goToNpc(
	c: HeadlessClient,
	nav: NavQuery | null,
	query: { gid?: number; name?: string; },
	timeoutMs = APPROACH_MS,
	// A cancelled task (Runtime.cancelTask) stops the walk there.
	abort?: () => boolean
): Promise<{ npc: TrackedEntity; services: string[]; }> {
	let npc = findNpc( c, query.gid, query.name );
	if ( !npc && query.name ) {
		let place = nearestPlace( c, query.name );
		if ( !place ) throw new Error( `No NPC named "${query.name}" is known.` );
		const here = c.localPosition()?.point;
		// Not from inside a town: the scroll lands where the character
		// already is, and a quest errand read one before every far NPC
		// (playtest, 2026-11-28).
		const far = here ? distance( here, place.at ) : 0;
		if ( far > RECALL_WALK && !inTown( c ) ) {
			if ( await recallToTown( c ) ) {
				place = nearestPlace( c, query.name ) ?? place;
				npc = findNpc( c, undefined, query.name );
			} else if ( !holdsReturnScroll( c ) ) {
				// Said, so a long walk with scrolls in the bag shows why
				// (sro-94, 2026-11-30: 2,200 units walked, no scroll read).
				c.note(
					"task",
					`${place.name} is ${Math.round( far )} units off and no return scroll is in the bag: walking`
				);
			}
		}
	}
	if ( !npc && query.name ) {
		const place = nearestPlace( c, query.name );
		if ( !place ) throw new Error( `No NPC named "${query.name}" is known.` );
		// Aim short of the NPC, never at its own spot, which no one can stand
		// on: a walk aimed there jittered three units from the Herbalist until
		// its four-minute deadline, with no stall to report (playtest,
		// 2026-11-27). And stop once the NPC is in sight and near: the
		// approach below takes over from there.
		// An NPC across the river or in another town: its ferry or gate first.
		const crossing = await crossToward( c, nav, place.at, timeoutMs, abort );
		if ( c.isDead() ) throw new Error( DIED_ON_THE_WAY );
		if ( abort?.() ) throw new Error( "cancelled" );
		if ( crossing ) throw new Error( `Could not get to ${place.name}: ${crossing}.` );
		const from = c.localPosition()?.point;
		const goal = from ? shortOf( from, place.at, NPC_REACH ) : place.at;
		const near = () => {
			const seen = findNpc( c, undefined, query.name ), at = c.localPosition()?.point;
			return !!seen && !!at && distance( at, seen.pos ) <= NPC_SIGHT_STOP;
		};
		// A far NPC is ridden to, on a mount the bag already holds: errands
		// walked 800 units on foot between two ridden hunts (live, 2026-12-03).
		const trip = from ? distance( from, place.at ) : 0;
		if ( RIDING && trip >= RIDE_MIN_WALK ) await ride( c, trip, false );
		const r = await walkTo( c, nav, goal, timeoutMs, () => !!abort?.() || near() );
		await dismount( c );
		if ( c.isDead() ) throw new Error( DIED_ON_THE_WAY );
		if ( abort?.() ) throw new Error( "cancelled" );
		npc = findNpc( c, undefined, query.name );
		if ( !npc ) {
			throw new Error(
				`Walking to ${place.name} stopped at (${r.at.x.toFixed( 0 )}, ${r.at.y.toFixed( 0 )})${
					r.note ? ` (${r.note})` : ""
				}; call again to continue.`
			);
		}
	}
	if ( !npc ) throw new Error( `No NPC ${query.gid ?? query.name ?? ""} in view.` );
	const here = c.localPosition();
	if ( !here ) throw new Error( "Own position is not known yet." );
	const away = distance( here.point, npc.pos );
	if ( away > NPC_REACH ) {
		// Stop just short of the NPC: a click on the NPC itself is no walk.
		const k = (away - NPC_REACH + 0.5) / away;
		const stand = {
			x: here.point.x + (npc.pos.x - here.point.x) * k,
			y: here.point.y + (npc.pos.y - here.point.y) * k
		};
		const r = await walkTo( c, nav, stand, timeoutMs, abort );
		if ( c.isDead() ) throw new Error( DIED_ON_THE_WAY );
		if ( abort?.() ) throw new Error( "cancelled" );
		if ( !r.arrived && distance( r.at, npc.pos ) > NPC_REACH * 2 ) {
			throw new Error(
				`Could not reach ${npc.name}: stopped at (${r.at.x.toFixed( 0 )}, ${r.at.y.toFixed( 0 )})${
					r.note ? ` (${r.note})` : ""
				}.`
			);
		}
	}
	const gid = npc.gid, started = Date.now();
	// A selection now and then goes unanswered while the one asked again a
	// moment later is answered (playtest, 2026-11-27): ask twice.
	const select = async () => {
		for ( let attempt = 0; attempt < SELECT_ATTEMPTS; attempt++ ) {
			// While a selection waits for its answer the client swallows the
			// next: a lost one held it up to 90 s, spent walking from side to
			// side (playtest, 2026-11-28: a repair stood three minutes).
			if ( c.gameplay?.targetPending ) {
				c.note( "task", `Waiting for the game to give up an unanswered selection before ${npc.name}` );
				await c.sleepUntil( () => !c.gameplay?.targetPending || !!abort?.(), SELECT_PENDING_MS );
				if ( abort?.() ) throw new Error( "cancelled" );
			}
			c.command( { kind: "select", gid } );
			const answered = await c.sleepUntil(
				() =>
					c.gameplay?.target === gid && !c.gameplay?.targetPending &&
					c.gameplay?.targetCapabilities !== undefined,
				SELECT_WAIT_MS
			);
			if ( answered ) return true;
		}
		return false;
	};
	let selected = await select();
	// The server talks only to a player who can see the NPC and walk up to
	// it (npcrange.go, TalkSight): a spot behind a counter or against a wall
	// is refused without a word, while another side works (playtest,
	// 2026-11-27: five refusals at 3 units, then fine a few steps away).
	for ( const angle of SELECT_SIDES ) {
		if ( selected || Date.now() - started > timeoutMs / 2 ) break;
		const side = {
			x: npc.pos.x + Math.cos( angle ) * SELECT_SIDE_RADIUS,
			y: npc.pos.y + Math.sin( angle ) * SELECT_SIDE_RADIUS
		};
		await walkTo( c, nav, side, SELECT_SIDE_WALK_MS, abort );
		if ( abort?.() ) throw new Error( "cancelled" );
		selected = await select();
	}
	if ( !selected ) throw new Error( `Selecting ${npc.name} got no answer, from every side tried.` );
	return { npc, services: services( c.gameplay?.targetCapabilities ?? 0 ) };
}

/*
================
shortOf

The point reach units short of to, on the line from from; from itself
when it is already that close.
================
*/
function shortOf( from: WorldPoint, to: { x: number; y: number; }, reach: number ): { x: number; y: number; } {
	const d = Math.hypot( to.x - from.x, to.y - from.y );
	if ( d <= reach ) return { x: from.x, y: from.y };
	const k = (d - reach) / d;
	return { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k };
}

/*
================
inTown

Within TOWN_RADIUS of a Blacksmith: the whole of a walled town.
================
*/
export function inTown( c: HeadlessClient ): boolean {
	const here = c.localPosition()?.point, smith = nearestPlace( c, "Blacksmith" );
	return !!here && !!smith && distance( here, smith.at ) <= TOWN_RADIUS;
}

/*
================
holdsReturnScroll
================
*/
export function holdsReturnScroll( c: HeadlessClient ): boolean {
	return (c.gameplay?.inventory ?? []).some( i =>
		i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && !!i.codename && RETURN_SCROLL.test( i.codename )
	);
}

/*
================
wornLow

Whether worn gear has share of its durability or less left.
================
*/
export function wornLow( c: HeadlessClient, share: number ): boolean {
	return (c.gameplay?.inventory ?? []).some( i => {
		const most = i.tooltip?.fields?.maxDurability ?? 0;
		return i.slot < BAG_FIRST_SLOT && most > 0 && i.durability !== undefined && i.durability <= most * share;
	} );
}

/*
================
walkOrigin

Where a walk to a hunting area starts from: here when in town, else the
town last stood in (a return scroll and a walk back start there), unless
that town lies more than HOME_NEAR away: then here. A level-45 character
at Tarim, its last town Jangan 3,600 units off, found every field near it
"too far" and stayed on monsters 8 levels under (playtest, 2026-11-30).
================
*/
export function walkOrigin( c: HeadlessClient, home: WorldPoint | undefined ): WorldPoint | undefined {
	const here = c.localPosition()?.point;
	if ( inTown( c ) || !home ) return here;
	return here && distance( here, home ) > HOME_NEAR ? here : home;
}

// The instant return in the bag or left of the premium package's: read in one
// second (itemdata Param1), and no blow stops it, only death (server returnscroll.go).
export function holdsInstantReturn( c: HeadlessClient ): boolean {
	const g = c.gameplay;
	return (g?.inventory ?? []).some( i =>
		i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && i.codename === INSTANT_RETURN
	) ||
		(g?.countJobs ?? []).some( j => j.uses > 0 && codenameForRef( j.itemRefObjId ) === INSTANT_RETURN );
}

/*
================
recallToTown

Read a return scroll from the bag (the one in slot first) and wait until the character has
arrived in town (the travel it starts has settled). False when the bag
holds none, the character died, or the server refused the scroll: the
caller walks then. A refusal used to hold the walk for the whole wait
while a monster went on hitting the character, which died there
(playtest, 2026-11-27).
================
*/
export async function recallToTown( c: HeadlessClient, slot?: number ): Promise<boolean> {
	for ( let attempt = 0; attempt < RECALL_TRIES; attempt++ ) {
		if ( c.isDead() ) return false;
		const scrolls = (c.gameplay?.inventory ?? []).filter( i =>
			i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && !!i.codename && RETURN_SCROLL.test( i.codename )
		);
		const scroll = scrolls.find( i => i.slot === slot ) ?? scrolls.find( i => i.codename === INSTANT_RETURN ) ??
			scrolls[0];
		// None in the bag: the premium package's daily instant return.
		const premium = !scroll &&
			(c.gameplay?.countJobs ?? []).some( j =>
				j.uses > 0 && codenameForRef( j.itemRefObjId ) === INSTANT_RETURN
			);
		if ( !scroll && !premium ) return false;
		// Refused twice ("most often a shop that is no longer open"), the
		// walk back took five minutes (playtest, 2026-11-30).
		if ( npcOpen( c ) ) {
			closeNpc( c );
			await c.sleepUntil( () => !npcOpen( c ), RECALL_SETTLE_MS );
		}
		// The mount goes with the dismount; the town is reached without it.
		await dismount( c );
		await standDown( c );
		const from = c.localPosition()?.point;
		const before = c.travelState().revision, seq = c.lastEventSeq();
		const refused = () =>
			c.eventsSince( seq ).some( e => e.kind === "refused" && /Inventory rejected|Item use/.test( e.text ) );
		if ( scroll ) c.command( { kind: "item-use", slot: scroll.slot } );
		else c.command( { kind: "premium-command", command: "return" } );
		c.note( "task", `Reading ${nameForCodename( scroll?.codename ?? INSTANT_RETURN )} to save the walk` );
		const arrived = await c.sleepUntil(
			() =>
				c.isDead() || refused() ||
				c.travelState().revision !== before && c.travelState().settled && !!c.localPosition(),
			RECALL_WAIT_MS
		);
		if ( c.isDead() ) return false;
		if ( !refused() ) {
			// Noted even when the arrival was not seen: a reconnect on the
			// teleport ends the wait blind, and the walk back was eleven
			// minutes with a reverse return in the bag (play, 2026-11-29). A
			// scroll that never took effect only costs reverseToSpot its check.
			if ( from ) noteRecall( c, from );
			return arrived;
		}
	}
	c.note( "task", "The return scroll was refused; walking instead" );
	return false;
}

/*
================
standDown

End the attack loop and let the swing under way finish: a short step,
then wait until none of the character's own casts is open.
================
*/
export async function standDown( c: HeadlessClient ) {
	const here = c.localPosition(), me = c.localGid();
	if ( !here ) return;
	const fighting = () => (c.gameplay?.casts ?? []).some( k => k.caster === me && !k.cancelledAtMs );
	if ( !fighting() && !c.gameplay?.target ) return;
	c.command( { kind: "move", destination: fromWorld( here.point.x + 1, here.point.y, here.height ) } );
	await c.sleepUntil( () => !fighting(), RECALL_SETTLE_MS );
}

// ============================================================================
// shops

/*
================
openShop
================
*/
export async function openShop( c: HeadlessClient ): Promise<void> {
	const gid = c.gameplay?.target ?? 0;
	if ( !gid ) throw new Error( "Select a merchant first." );
	// Always ask, even when the client still lists this merchant's goods:
	// the server sells only while the NPC's shop function is open, and
	// selecting the NPC again (every walk to it does) closes that function
	// while the client keeps the old list (commerceNpc, FunctionOpen). A
	// skipped open answered every purchase with "Inventory rejected: 2"
	// (playtest, 2026-11-27). The open is done when the server answered:
	// a buy sent while it is pending is dropped as "Inventory is busy".
	if ( !await inventoryIdle( c ) ) {
		throw new Error( "The bag is busy with another item move; try again in a moment." );
	}
	c.command( { kind: "shop-open", gid } );
	// Commands reach the client's worker a moment later: first see the open
	// go out (the bag turns busy), or the old list would read as opened.
	await c.sleepUntil( () => !!c.gameplay?.inventoryPending, SHOP_SENT_MS );
	const opened = await c.sleepUntil(
		() =>
			!c.gameplay?.inventoryPending && c.gameplay?.shop?.npc === gid &&
			(c.gameplay.shop.offers.length > 0 || !!c.gameplay.shop.error),
		SHOP_GOODS_MS
	);
	// Some shops open with nothing for sale on this server's data: still open.
	if ( !opened && c.gameplay?.shop?.npc !== gid ) {
		throw new Error( "The shop did not open (is the selected NPC a merchant?)." );
	}
}

export function shopText( c: HeadlessClient ): string {
	const shop = c.gameplay?.shop;
	if ( !shop ) return "No shop open.";
	const level = c.gameplay?.progression?.level ?? 0;
	// The level each item asks, when above the character's: a level-5
	// character spent 3750 of its 4544 gold on a level-8 glaive the list
	// gave no hint of (playtest, 2026-11-27).
	const lines = shop.offers.map( o => {
		const needs = offerLevel( o );
		return `  tab ${o.tab} slot ${o.slot}: ${offerName( o )} — ${o.price} gold${
			o.purchaseLimit ? ` (limit ${o.purchaseLimit})` : ""
		}${needs && needs > level ? ` — needs level ${needs}` : ""}`;
	} );
	const shopName = shop.name?.startsWith( "NPC_" ) ? nameForCodename( shop.name ) : text( shop.name ) ?? shop.name;
	if ( !shop.offers.length ) return `${shopName ? `${shopName}: ` : ""}the shop is open but lists no goods.`;
	return `${shopName ? `${shopName}: ` : ""}${shop.offers.length} goods${
		shop.error ? ` (error: ${shop.error})` : ""
	}\n${lines.join( "\n" )}`;
}

function offerName( o: { name: string; refObjId: number; } ): string {
	return o.name || nameForRef( o.refObjId );
}

function offerLevel( o: { refObjId: number; } ): number | undefined {
	const codename = codenameForRef( o.refObjId );
	return codename ? levelForCodename( codename ) : undefined;
}

/*
================
buy

Buy quantity of the open shop's goods matching name (or tab/slot), split
into lines the shop accepts. Returns the count bought and the gold spent.
================
*/
export async function buy(
	c: HeadlessClient,
	// ahead: buy even what the character's level cannot wear or use yet.
	query: { name?: string; tab?: number; slot?: number; ahead?: boolean; },
	quantity: number,
	keepGold = 0
): Promise<{ bought: number; spent: number; name: string; }> {
	const shop = c.gameplay?.shop;
	if ( !shop ) throw new Error( "No shop open." );
	const wanted = (query.name ?? "").toLowerCase();
	const kind = POTION_KINDS[wanted];
	const level = c.gameplay?.progression?.level ?? Infinity;
	const offer = query.tab !== undefined && query.slot !== undefined ?
		shop.offers.find( o => o.tab === query.tab && o.slot === query.slot ) :
		kind ?
		shop.offers.filter( o => kind.test( codenameForRef( o.refObjId ) ?? "" ) && (offerLevel( o ) ?? 0) <= level )
			.sort( ( a, b ) => Number( a.price ) - Number( b.price ) )[0] :
		shop.offers.find( o => searchKey( offerName( o ), codenameForRef( o.refObjId ) ).includes( wanted ) );
	if ( !offer ) throw new Error( `This shop does not sell "${query.name ?? `${query.tab}:${query.slot}`}".` );
	const needs = offerLevel( offer );
	if ( needs && needs > level && !query.ahead ) {
		throw new Error(
			`${
				offerName( offer )
			} needs level ${needs} and you are level ${level}: it cannot be worn or used yet. Buy it anyway with ahead=true, or pick something for your level.`
		);
	}
	const goldStart = Number( c.gameplay?.progression?.gold ?? 0 );
	// Buy what the purse allows rather than have the whole line refused
	// (playtest, 2026-11-27: 20 potions asked with 118 gold failed three
	// trips in a row with a guess at the cause).
	const price = Number( offer.price );
	if ( price > 0 && c.gameplay?.progression?.gold !== undefined ) {
		const affordable = Math.floor( Math.max( 0, goldStart - keepGold ) / price );
		if ( affordable < 1 ) {
			throw new Error(
				`Not enough gold: ${offerName( offer )} costs ${price} gold and you have ${goldStart}${
					keepGold ? ` (keeping ${keepGold} for travel and repairs)` : ""
				}.`
			);
		}
		quantity = Math.min( quantity, affordable );
	}
	const perLine = Math.max( 1, Math.min( offer.purchaseLimit ?? MAX_BUY_PER_LINE, MAX_BUY_PER_LINE ) );
	let bought = 0, reopened = false;
	while ( bought < quantity ) {
		const n = Math.min( perLine, quantity - bought );
		const gold = c.gameplay?.progression?.gold, errorBefore = c.gameplay?.error;
		if ( !await inventoryIdle( c ) ) {
			if ( bought === 0 ) throw new Error( "Purchase refused: the bag is still busy with another item move." );
			break;
		}
		c.command( { kind: "shop-buy", tab: offer.tab, slot: offer.slot, quantity: n } );
		const answered = await c.sleepUntil(
			() =>
				c.gameplay?.progression?.gold !== gold || !!c.gameplay?.shop?.error ||
				(!!c.gameplay?.error && c.gameplay.error !== errorBefore),
			5000
		);
		const refusal = c.gameplay?.shop?.error ??
			(c.gameplay?.error && c.gameplay.error !== errorBefore ? String( c.gameplay.error ) : undefined);
		if ( !answered || refusal ) {
			const r = refusal ? parseRefusal( refusal ) : undefined;
			// The shop closed under the purchase (refusals.ts 0x02): open it
			// again once and send the line again (owner, 2026-11-27: 56 lines
			// refused this way, each one the end of a trip).
			if ( r?.family === "inventory" && r.code === SHOP_CLOSED_REFUSAL && !reopened && shop.npc ) {
				reopened = true;
				if ( await reopenShop( c, shop.npc ) ) continue;
			}
			// Not enough gold for the line (0x0F): half the line, down to one.
			if ( r?.family === "inventory" && r.code === NO_GOLD_REFUSAL && n > 1 ) {
				quantity = bought + Math.floor( n / 2 );
				continue;
			}
			if ( bought === 0 ) {
				// Say what the game said, and what it means.
				throw new Error(
					`Purchase refused: ${refusal ?? "no answer from the server"}${
						r ? ` (${refusalMeaning( r )})` : ""
					}. Open the shop again (sro_shop_open) and retry; the bag has ${
						freeBagSlots( c ) ?? "?"
					} free slots and ${c.gameplay?.progression?.gold ?? "?"} gold.`
				);
			}
			break;
		}
		bought += n;
	}
	return { bought, spent: goldStart - Number( c.gameplay?.progression?.gold ?? 0 ), name: offerName( offer ) };
}

/*
================
reopenShop

Select the merchant again when another target took its place, and open
its shop (openShop). True when the shop is open again with no error.
================
*/
async function reopenShop( c: HeadlessClient, npc: number ): Promise<boolean> {
	try {
		if ( c.gameplay?.target !== npc ) {
			c.command( { kind: "select", gid: npc } );
			await c.sleepUntil( () => c.gameplay?.target === npc, SELECT_WAIT_MS );
		}
		await openShop( c );
		return c.gameplay?.shop?.npc === npc && !c.gameplay.shop.error;
	} catch {
		return false;
	}
}

/*
================
sell
================
*/
export async function sell(
	c: HeadlessClient,
	slot: number,
	quantity: number
): Promise<{ name: string; earned: number; }> {
	if ( !c.gameplay?.shop ) throw new Error( "No shop open." );
	const item = (c.gameplay.inventory ?? []).find( i => i.slot === slot );
	if ( !item || item.slot < BAG_FIRST_SLOT ) throw new Error( "No such bag item (equipped items cannot be sold)." );
	// The client drops a shop command sent while an item move (the shop's
	// own open) is still pending: wait, or the sale silently did nothing
	// (live run, 2026-11-27: five junk sales "for 0 gold" at a fresh shop).
	if ( !await inventoryIdle( c ) ) {
		throw new Error( "The bag is busy with another item move; try again in a moment." );
	}
	const gold = Number( c.gameplay?.progression?.gold ?? 0 );
	c.command( { kind: "shop-sell", slot, quantity: Math.min( quantity, item.quantity ) } );
	await c.sleepUntil(
		() => Number( c.gameplay?.progression?.gold ?? 0 ) !== gold || !!c.gameplay?.shop?.error,
		5000
	);
	if ( c.gameplay?.shop?.error ) throw new Error( `Sale refused: ${c.gameplay.shop.error}` );
	if (
		(c.gameplay?.inventory ?? []).some( i =>
			i.slot === slot && i.refObjId === item.refObjId && i.quantity === item.quantity
		)
	) {
		throw new Error( "The shop did not take the item (no answer from the server)." );
	}
	return { name: nameForCodename( item.codename ), earned: Number( c.gameplay?.progression?.gold ?? 0 ) - gold };
}

/*
================
repairAll

Repair every worn item at the selected smith. Returns what it cost, 0
when nothing was worn down. Throws when the smith did not answer: the
gold stayed and items are still worn, which used to read as "repaired
everything for 0 gold" (playtest, 2026-11-27).
================
*/
export async function repairAll( c: HeadlessClient ): Promise<number> {
	if ( !((c.gameplay?.targetCapabilities ?? 0) & SERVICE_REPAIR) ) {
		throw new Error( "The selected NPC does not repair (try a Blacksmith or Protector Trader)." );
	}
	const worn = () =>
		(c.gameplay?.inventory ?? []).filter( i => {
			const most = i.tooltip?.fields?.maxDurability ?? 0;
			return i.slot < BAG_FIRST_SLOT && most > 0 && i.durability !== undefined && i.durability < most;
		} );
	if ( !worn().length ) return 0;
	const gold = Number( c.gameplay?.progression?.gold ?? 0 );
	const share = ( i: ReturnType<typeof worn>[number] ) => i.durability! / i.tooltip!.fields!.maxDurability!;
	const lowestNow = () => Math.min( 1, ...worn().map( share ) );
	const spent = () => gold - Number( c.gameplay?.progression?.gold ?? 0 );
	// The first command after the shop opens can be dropped unanswered, as a
	// sale was (play, 2026-11-29): one that changed nothing goes once more.
	for ( let attempt = 0; attempt < REPAIR_ATTEMPTS; attempt++ ) {
		await openShop( c );
		await inventoryIdle( c );
		c.command( { kind: "shop-repair", mode: REPAIR_ALL_SLOTS, slot: 0 } );
		await c.sleepUntil( () => spent() !== 0 || !worn().length, REPAIR_WAIT_MS );
		if ( spent() !== 0 || lowestNow() >= REPAIRED_SHARE ) break;
	}
	const cost = spent();
	const left = worn();
	const lowest = lowestNow();
	// Nearly full and nothing to pay: the client reads a higher maximum than
	// the server repairs to, and the repair had worked (play, 2026-11-28/29).
	if ( cost <= 0 && left.length && lowest < UNREPAIRED_SHARE ) {
		throw new Error(
			`The smith did not repair: gold unchanged, ${left.length} worn item${
				left.length > 1 ? "s" : ""
			} still below full durability, the lowest at ${Math.round( lowest * 100 )}%${
				gold < 50 ? " (is the gold enough?)" : ""
			}. Try sro_repair again.`
		);
	}
	return cost;
}

// Every walk closes an open NPC first, so closing lives beside walking.
export { closeNpc };

/*
================
inventoryIdle

Wait until no item move is pending: the client drops shop commands sent
meanwhile. False when it is still busy after the wait.
================
*/
async function inventoryIdle( c: HeadlessClient ): Promise<boolean> {
	return !c.gameplay?.inventoryPending ||
		await c.sleepUntil( () => !c.gameplay?.inventoryPending, INVENTORY_IDLE_MS );
}

/*
================
restock

The whole trip: to the nearest NPC called npc, buy quantity of item, close.
================
*/
export async function restock(
	c: HeadlessClient,
	nav: NavQuery | null,
	npc: string,
	item: string,
	quantity: number,
	timeoutMs = APPROACH_MS,
	abort?: () => boolean,
	// Gold the trip must leave in the purse (automatic trips keep a share).
	keepGold = 0
): Promise<string> {
	const { npc: who } = await goToNpc( c, nav, { name: npc }, timeoutMs, abort );
	await openShop( c );
	const result = await buy( c, { name: item }, quantity, keepGold );
	closeNpc( c );
	// Fewer than asked: say why, or the model read the trip as a full one
	// (playtest, 2026-11-27: 15 asked, 1 bought, no word).
	const short = result.bought < quantity ?
		` (${quantity} asked; the gold${
			keepGold ? `, less ${keepGold} kept for travel and repairs,` : ""
		} covered ${result.bought})` :
		"";
	return `Bought ${result.bought} x ${result.name} from ${who.name} for ${result.spent} gold${short}.`;
}
