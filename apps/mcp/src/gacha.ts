/*
===========================================================================

gacha.ts - Seal of Sun gear from the Magic POP machine

Gear decides how fast a character levels: with the weapon and the six
armour pieces Seal of Sun of its degree it farms monsters five levels above
it (farm.ts). The owner's rule (2026-11-30): a new character draws the full
degree-1 set, then only the weapon (a shield beside a sword or blade) of
each degree it can wear; the armour comes from better drops. Drawn by hand
with raw commands, one set took over an hour of no training; this is that
errand, the same window commands the player's client sends: open the
machine, page its prize list to the piece, roll one Magic POP card, and
hand the coupons to the Magic POP Guide.

Cards and coupons take one bag slot each, so the cards are bought a few at
a time, more the longer the draw goes on, and the coupons exchanged when the
bag fills. A roll takes some 4.6 s whatever is done; 381 cards for a degree 8
bow took 7.7 s each, the rest spent opening the machine again after every five
cards, selling across the town and storing after each sale (play, 2026-12-03).

===========================================================================
*/
import {
	BAG_FIRST_SLOT,
	closeNpc,
	freeBagSlots,
	goToNpc,
	inTown,
	nearestPlace,
	openShop,
	recallToTown
} from "./actions";
import type { SavedBuild } from "./builds";
import type { HeadlessClient } from "./client";
import { buyMallItem } from "./mall";
import { distance } from "./geo";
import { TWO_HANDED_KINDS } from "./gear";
import { WEAPON_PARTS } from "./loot";
import type { NavQuery } from "./nav";
import { codenameForRef } from "./names";
import { bodySex, junkNow, sellJunk, storeAway, storeNow, wearUpgrades } from "./outfit";
import { openStorage } from "./storage";
import { tally } from "./tally";

const MACHINE = "npc_ch_gacha_machine";
const GUIDE = "npc_ch_gacha_operator";
const CARD = "ITEM_MALL_GACHA_CARD";
const COUPON = /^ITEM_MALL_GACHA_CARD_(WIN|LOSE)/;
// The server's prize-list filter numbers (item/gacha/vsro_seals.go): the
// European groups follow the Chinese ones in the same order.
const WEAPON_GROUP = 1;
const ARMOUR_GROUP_MALE = 3;
const ARMOUR_GROUP_FEMALE = 4;
const EUROPEAN_GROUPS_AFTER = 4;
const SUN_SEAL = 3;
// The weapon, a shield beside a one-handed one, and the six armour pieces:
// the owner's full set.
const ARMOUR_PARTS = [ "HA", "SA", "BA", "LA", "AA", "FA" ] as const;
// Weapon masteries and the weapons each fights with (the weapon the
// mastery's skills ask for in skilldata), the first drawn when none of them
// is worn. Owner, 2026-12-08: European characters draw too; their
// masteries (builds.ts MASTERY) start at 513.
const WEAPONS: Readonly<Record<number, readonly string[]>> = {
	257: [ "SWORD", "BLADE" ],
	258: [ "SPEAR", "TBLADE" ],
	259: [ "BOW" ],
	513: [ "SWORD", "TSWORD", "AXE" ],
	514: [ "TSTAFF" ],
	515: [ "CROSSBOW", "DAGGER" ],
	516: [ "DARKSTAFF" ],
	517: [ "HARP" ],
	518: [ "STAFF" ]
};
const FIRST_EUROPEAN_MASTERY = 513;
const WORN_WEAPON = /^ITEM_(?:CH|EU)_([A-Z]+)_\d\d_/;
// Cards bought at once: at least CARD_BATCH, then a share of those rolled so
// far, so that a win leaves few over. And the bag slots left for what the guide
// hands out.
const CARD_BATCH = 5;
const CARD_BATCH_MOST = 15;
const CARD_BATCH_SHARE = 3;
const SPARE_SLOTS = 3;
// The errand ends with at least this many slots free, so the hunt that
// follows does not go straight back to town with the prizes.
const SLOTS_LEFT_AT_END = 10;
const FILTER_STEPS = 24;
const OPEN_WAIT_MS = 6000;
const FILTER_WAIT_MS = 3000;
const ROLL_WAIT_MS = 20000;
const ITEM_WAIT_MS = 6000;
const WALK_MS = 240000;
// Rolls or exchanges in a row that went wrong before the errand gives up.
const FAILS_ALLOWED = 4;
// Shops to sell at, the nearest of them: the accessory shop is a few steps from
// Jangan's machine.
const SHOPS = [ "Blacksmith", "Herbalist", "Accessory Trader", "Protector Trader" ] as const;

export type GachaPieces = "set" | "weapon";

// What the owner's rule draws of a degree.
export function defaultPieces( degree: number ): GachaPieces {
	return degree === 1 ? "set" : "weapon";
}

export interface GachaOrder {
	readonly degree: number;
	readonly pieces: GachaPieces;
	// Cards this call may roll.
	readonly maxCards: number;
}

export interface WantedPiece {
	readonly name: string;
	readonly group: number;
	readonly degree: number;
	readonly codename: RegExp;
}

/*
================
wantedPieces

The Seal of Sun codenames an order asks for: the weapon of the build's
weapon masteries, wherever the build lists them, of the kind worn (a blade
user drew a sword; a Force or Lightning build first drew nothing, playtest
2026-11-30); a shield beside a one-handed weapon, at every degree (owner,
2026-12-01); and for a set the six armour pieces of the character's cloth, protector or heavy line and
gender, as its worn armour shows them (cloth for a full-INT build with
none worn). A build of European masteries draws European gear from the
European groups: drawn as Chinese gear, it asked for no piece it could
wear (owner, 2026-12-08).
================
*/
export function wantedPieces(
	order: Pick<GachaOrder, "degree" | "pieces">,
	build: SavedBuild | undefined,
	worn: readonly string[],
	female: boolean
): WantedPiece[] {
	const dd = String( order.degree ).padStart( 2, "0" );
	const masteries = build?.masteries.filter( m => WEAPONS[m] ) ?? [];
	if ( !masteries.length ) {
		throw new Error( "The build names no weapon mastery: save one with sro_build action=set" );
	}
	const race = masteries[0]! >= FIRST_EUROPEAN_MASTERY ? "EU" : "CH";
	const groups = race === "EU" ? EUROPEAN_GROUPS_AFTER : 0;
	const kinds = masteries.flatMap( m => WEAPONS[m]! );
	const weapon = worn.map( c => WORN_WEAPON.exec( c )?.[1] ).find( k => !!k && kinds.includes( k ) ) ?? kinds[0]!;
	const piece = ( name: string, group: number, codename: string ): WantedPiece => ({
		name: `D${order.degree} ${name}`,
		group: group + groups,
		degree: order.degree,
		codename: new RegExp( `^ITEM_${race}_${codename}_C_RARE$` )
	});
	const out = [ piece( weapon.toLowerCase(), WEAPON_GROUP, `${weapon}_${dd}` ) ];
	if ( !TWO_HANDED_KINDS.has( WEAPON_PARTS[`${race}_${weapon}`] ?? 0 ) ) {
		out.push( piece( "shield", WEAPON_GROUP, `SHIELD_${dd}` ) );
	}
	if ( order.pieces === "weapon" ) return out;
	const armour = worn.map( c => /^ITEM_(?:CH|EU)_[MW]_(CLOTHES|LIGHT|HEAVY)_/.exec( c )?.[1] ).find( Boolean ) ??
		(build?.stats === "str" ? "HEAVY" : "CLOTHES");
	for ( const part of ARMOUR_PARTS ) {
		out.push( piece(
			`${armour.toLowerCase()} ${part}`,
			female ? ARMOUR_GROUP_FEMALE : ARMOUR_GROUP_MALE,
			`${female ? "W" : "M"}_${armour}_${dd}_${part}`
		) );
	}
	return out;
}

/*
================
bagItems
================
*/
function bagItems( c: HeadlessClient ) {
	return (c.gameplay?.inventory ?? []).map( i => ({
		slot: i.slot,
		quantity: i.quantity,
		codename: i.codename ?? codenameForRef( i.refObjId ) ?? ""
	}) );
}

/*
================
drawsFemale

Which armour the character wears: as the game says its body is (sex), else
as its model or its worn armour shows. Drops in the bag say nothing: one
woman's piece picked up made a man draw a woman's set over the set he held,
which the bag clearing then sold (playtest, 2026-11-30: degrees 2 to 4 drawn
again, 203,000 gold of them sold).
================
*/
export function drawsFemale( sex: string | undefined, model: string, worn: readonly string[] ): boolean {
	if ( sex ) return sex === "W";
	return /_WOMAN_/.test( model ) || worn.some( codename => /^ITEM_(?:CH|EU)_W_/.test( codename ) );
}

/*
================
missingPieces

The wanted pieces held nowhere: not worn, not in the bag, not in the
storage as last seen.
================
*/
export function missingPieces( wanted: readonly WantedPiece[], held: readonly string[] ): WantedPiece[] {
	return wanted.filter( w => !held.some( codename => w.codename.test( codename ) ) );
}

/*
================
openMachine

Stand at the machine with its window open. A mall purchase drops the
selection, and the server opens the window only for the selected machine.
================
*/
async function openMachine( c: HeadlessClient, nav: NavQuery | null, abort: () => boolean ) {
	const { npc } = await goToNpc( c, nav, { name: MACHINE }, WALK_MS, abort );
	if ( c.gameplay?.gacha?.visible && c.gameplay.gacha.npc === npc.gid ) return;
	if ( c.gameplay?.gacha?.visible ) c.command( { kind: "gacha-close" } );
	c.command( { kind: "gacha-open", gid: npc.gid } );
	if ( !await c.sleepUntil( () => !!c.gameplay?.gacha?.visible, OPEN_WAIT_MS ) ) {
		throw new Error( "The Magic POP window did not open" );
	}
}

/*
================
pageTo

Page the prize list to the piece; its entry, or undefined when the list
holds no such prize.
================
*/
async function pageTo( c: HeadlessClient, wanted: WantedPiece ): Promise<number | undefined> {
	const page = () => c.gameplay?.gacha?.pool;
	const step = async ( axis: "group" | "degree" | "seal" | "page", way: 1 | -1 ) => {
		const before = JSON.stringify( page()?.filter );
		c.command( { kind: "gacha-filter", axis, step: way } );
		await c.sleepUntil( () => JSON.stringify( page()?.filter ) !== before, FILTER_WAIT_MS );
	};
	const axes = [ [ "group", wanted.group ], [ "degree", wanted.degree ], [ "seal", SUN_SEAL ] ] as const;
	for ( const [axis, want] of axes ) {
		for ( let i = 0; i < FILTER_STEPS && page() && page()!.filter[axis] !== want; i++ ) await step( axis, 1 );
		if ( page()?.filter[axis] !== want ) return undefined;
	}
	const found = () => page()?.rows.find( r => wanted.codename.test( codenameForRef( r.refObjId ) ?? "" ) )?.entry;
	for ( let i = 0; i < (page()?.pages ?? 1); i++ ) {
		const entry = found();
		if ( entry !== undefined ) return entry;
		await step( "page", 1 );
	}
	return found();
}

/*
================
rollOnce

Roll the card in slot for the prize entry: "win", "lose", or undefined when
the server answered with neither.
================
*/
async function rollOnce( c: HeadlessClient, entry: number, slot: number ): Promise<"win" | "lose" | undefined> {
	const gacha = () => c.gameplay?.gacha;
	const card = () => bagItems( c ).find( i => i.slot === slot )?.codename ?? "";
	c.command( { kind: "gacha-roll", entry, slot } );
	tally( c, "gachaDraws" );
	await c.sleepUntil( () => gacha()?.phase === "rolling" || gacha()?.phase === "waiting", FILTER_WAIT_MS );
	await c.sleepUntil( () => COUPON.test( card() ), ROLL_WAIT_MS );
	const coupon = COUPON.exec( card() )?.[1];
	return coupon === "WIN" ? "win" : coupon === "LOSE" ? "lose" : undefined;
}

/*
================
exchangeCoupons

Hand every coupon to the Magic POP Guide. The coupons left.
================
*/
export async function exchangeCoupons(
	c: HeadlessClient,
	nav: NavQuery | null,
	abort: () => boolean
): Promise<number> {
	const coupons = () => bagItems( c ).filter( i => COUPON.test( i.codename ) ).length;
	if ( !coupons() ) return 0;
	if ( c.gameplay?.gacha?.visible ) c.command( { kind: "gacha-close" } );
	closeNpc( c );
	const { npc } = await goToNpc( c, nav, { name: GUIDE }, WALK_MS, abort );
	let left = coupons(), fails = 0;
	while ( left && fails < FAILS_ALLOWED && !abort() ) {
		c.command( { kind: "gacha-exchange", gid: npc.gid } );
		await c.sleepUntil( () => coupons() < left, ITEM_WAIT_MS );
		if ( coupons() < left ) fails = 0;
		else {
			fails++;
			await goToNpc( c, nav, { gid: npc.gid }, WALK_MS, abort );
		}
		left = coupons();
	}
	closeNpc( c );
	return left;
}

/*
================
cardsToBuy

How many cards the next purchase takes.
================
*/
export function cardsToBuy( rolled: number, room: number, left: number ): number {
	const batch = Math.min( CARD_BATCH_MOST, Math.max( CARD_BATCH, Math.floor( rolled / CARD_BATCH_SHARE ) ) );
	return Math.min( batch, room, left );
}

// The shop nearest the character by the world's directory.
function nearestShop( c: HeadlessClient ): string {
	const here = c.localPosition()?.point;
	const far = ( name: string ) => {
		const place = nearestPlace( c, name );
		return here && place ? distance( here, place.at ) : Infinity;
	};
	return [ ...SHOPS ].sort( ( a, b ) => far( a ) - far( b ) )[0]!;
}

/*
================
makeRoom

Sell the junk when exchanging the coupons alone did not free the slots a
batch of cards needs, and store what is kept when the sale does not free need
slots either.
================
*/
async function makeRoom(
	c: HeadlessClient,
	nav: NavQuery | null,
	build: SavedBuild | undefined,
	abort: () => boolean,
	remember: () => void,
	need: number
) {
	if ( junkNow( c, build, false ).length ) {
		await goToNpc( c, nav, { name: nearestShop( c ) }, WALK_MS, abort );
		await openShop( c );
		await sellJunk( c, build, false );
		closeNpc( c );
	}
	if ( (freeBagSlots( c ) ?? 0) >= need || !storeNow( c, build ).length ) return;
	await openStorage( c, nav, abort );
	try {
		await storeAway( c, build, abort );
	} finally {
		// Unrecorded, the sealed pieces stored here were never fetched: a level-25
		// archer still wore no degree 3 (playtest, 2026-11-29). Cut off in the
		// middle too: a degree 4 bow lay there unknown (play, 2026-12-03).
		remember();
	}
	closeNpc( c );
}

/*
================
roomForCards

The bag's free slots for cards. While the world is entered again the bag's
size is not known for a moment: read as full then, a bag half empty was
cleared into the storage (play, 2026-12-03).
================
*/
async function roomForCards( c: HeadlessClient ): Promise<number> {
	await c.sleepUntil( () => freeBagSlots( c ) !== undefined, ITEM_WAIT_MS );
	return (freeBagSlots( c ) ?? 0) - SPARE_SLOTS;
}

// ============================================================================

// The errand's steps, as its report names them.
type GachaStep =
	| "looking in the storage"
	| "rolling"
	| "buying cards"
	| "at the machine"
	| "at the guide"
	| "clearing the bag";

/*
================
stepClock

Time the errand by step, so a slow draw shows which step cost it.
================
*/
export function stepClock( now: () => number = Date.now ) {
	const spent = new Map<GachaStep, number>();
	const started = now();
	return {
		async time<T>( step: GachaStep, work: () => Promise<T> ): Promise<T> {
			const from = now();
			try {
				return await work();
			} finally {
				spent.set( step, (spent.get( step ) ?? 0) + now() - from );
			}
		},
		report(): string {
			const seconds = ( ms: number ) => `${Math.round( ms / 1000 )} s`;
			const parts = [ ...spent ].sort( ( a, b ) => b[1] - a[1] ).map( ( [step, ms] ) =>
				`${step} ${seconds( ms )}`
			);
			return `took ${seconds( now() - started )}${parts.length ? ` (${parts.join( ", " )})` : ""}`;
		}
	};
}

/*
================
goldNote

The gold the errand cost or earned: its bag clearing sells junk and stores
the sealed pieces, and the storage takes a fee for each. Drawing sets ahead
of their level took 65,000 of a level-1 archer's 100,000 gold with no word
of it (playtest, 2026-11-29).
================
*/
export function goldNote( before: number, after: number ): string {
	if ( after === before ) return "";
	return after > before ?
		`gold +${after - before} (sales less storage fees)` :
		`gold -${
			before - after
		}, now ${after}: the storage takes a keeping fee for each piece stored (some 2,500 for a degree 3 sealed piece, 7,000-9,000 for degree 5), so draw a set when it can soon be worn`;
}

/*
================
lookInStorage

Read the storage before the first card of a session is bought: the record
may be from another session, and a level-13 archer
drew degrees 2 to 4 a second time (playtest, 2026-11-29). A storage that
cannot be opened stops the errand rather than draw blind.
================
*/
async function lookInStorage( deps: GachaDeps ) {
	await openStorage( deps.client, deps.nav, deps.abort );
	deps.remember();
	closeNpc( deps.client );
}

export interface GachaDeps {
	readonly client: HeadlessClient;
	readonly nav: NavQuery | null;
	readonly build: SavedBuild | undefined;
	// The gear the storage held when last seen.
	readonly stored: () => readonly string[];
	// Called with the storage open, after the errand put something in it.
	readonly remember: () => void;
	// Whether this session has read the storage: every later deposit is
	// recorded, so one reading is enough.
	readonly storageRead: () => boolean;
	readonly abort: () => boolean;
}

/*
================
gachaTrip

Roll until every piece of the order is held, the cards run out of budget,
the mall refuses a card, or the bag cannot be freed. The errand's report.
================
*/
export async function gachaTrip( deps: GachaDeps, order: GachaOrder ): Promise<string> {
	const { client: c, nav, build, abort } = deps;
	const held = () => [ ...bagItems( c ).map( i => i.codename ), ...deps.stored() ];
	// The body and the armour line come from the character and what it wears,
	// never from the bag.
	const worn = bagItems( c ).filter( i => i.slot < BAG_FIRST_SLOT ).map( i => i.codename );
	const me = codenameForRef( c.localEntity()?.refObjId ?? 0 ) ?? "";
	const wanted = wantedPieces( order, build, worn, drawsFemale( bodySex( c ), me, worn ) );
	const clock = stepClock();
	const gold = () => Number( c.gameplay?.progression?.gold ?? 0 );
	const goldBefore = gold();
	const trade = () => clock.time( "at the guide", () => exchangeCoupons( c, nav, abort ) );
	const atMachine = () => clock.time( "at the machine", () => openMachine( c, nav, abort ) );
	// From the field the return scroll first, however near the town: the
	// walk does not fight back, and one of 477 units, under the distance a
	// scroll is read at by itself, was a death in half a minute (playtest,
	// 2026-11-30).
	if ( missingPieces( wanted, held() ).length && !inTown( c ) ) await recallToTown( c );
	// Coupons left from before hold prizes not yet counted.
	await trade();
	let todo = missingPieces( wanted, held() );
	if ( todo.length && !deps.storageRead() ) {
		await clock.time( "looking in the storage", () => lookInStorage( deps ) );
		todo = missingPieces( wanted, held() );
	}
	if ( !todo.length ) return `Degree ${order.degree} ${order.pieces}: every piece is already held`;
	const won: string[] = [];
	let rolled = 0, fails = 0, stop = "";
	await atMachine();
	while ( todo.length && !stop && !abort() ) {
		const piece = todo[0]!;
		if ( rolled >= order.maxCards ) {
			stop = `the ${order.maxCards}-card budget is used`;
			break;
		}
		let card = bagItems( c ).find( i => i.slot >= BAG_FIRST_SLOT && i.codename === CARD );
		if ( !card ) {
			let room = await roomForCards( c );
			if ( room < 1 ) {
				await trade();
				room = await roomForCards( c );
				if ( room < CARD_BATCH ) {
					await clock.time(
						"clearing the bag",
						() => makeRoom( c, nav, build, abort, deps.remember, CARD_BATCH_MOST + SPARE_SLOTS )
					);
					room = await roomForCards( c );
				}
				if ( room < 1 ) {
					stop = "the bag cannot be freed: clear the bag and the storage (sro_storage action=clean)";
					break;
				}
			} else {
				try {
					const count = cardsToBuy( rolled, room, order.maxCards - rolled );
					await clock.time( "buying cards", () => buyMallItem( c, [ CARD ], count ) );
				} catch ( error ) {
					stop = error instanceof Error ? error.message : String( error );
					break;
				}
				await clock.time(
					"buying cards",
					() => c.sleepUntil( () => bagItems( c ).some( i => i.codename === CARD ), ITEM_WAIT_MS )
				);
			}
			await atMachine();
			card = bagItems( c ).find( i => i.slot >= BAG_FIRST_SLOT && i.codename === CARD );
			if ( !card ) {
				if ( ++fails >= FAILS_ALLOWED ) stop = "the bought cards never reached the bag";
				continue;
			}
		}
		const entry = await clock.time( "at the machine", () => pageTo( c, piece ) );
		if ( entry === undefined ) {
			won.push( `${piece.name} is not on the machine` );
			todo = todo.slice( 1 );
			continue;
		}
		const slot = card.slot;
		const result = await clock.time( "rolling", () => rollOnce( c, entry, slot ) );
		if ( !result ) {
			if ( ++fails >= FAILS_ALLOWED ) stop = "the machine kept refusing the roll";
			await atMachine();
			continue;
		}
		fails = 0;
		rolled++;
		if ( result === "win" ) {
			won.push( piece.name );
			todo = todo.slice( 1 );
			c.note( "loot", `Magic POP: won ${piece.name} (Seal of Sun) after ${rolled} cards` );
		}
	}
	if ( c.gameplay?.gacha?.visible ) c.command( { kind: "gacha-close" } );
	const left = await trade();
	// Worn at once: left for the next fight, a drawn set lay ten minutes in the
	// bag while the character did quests and bought shop armour (playtest,
	// 2026-11-30).
	const dressed = abort() ? [] : await wearUpgrades( c, build, false, new Set(), abort ).catch( () => [] );
	for ( const line of dressed ) c.note( "task", line );
	// A level-1 archer finished its draw with 3 slots free and the hunt spent
	// two minutes on a full bag's trip at once (playtest, 2026-11-29).
	if ( !abort() && (freeBagSlots( c ) ?? SLOTS_LEFT_AT_END) < SLOTS_LEFT_AT_END ) {
		await clock.time( "clearing the bag", () => makeRoom( c, nav, build, abort, deps.remember, SLOTS_LEFT_AT_END ) )
			.catch( error => {
				stop ||= `the bag was not cleared: ${error instanceof Error ? error.message : String( error )}`;
			} );
	}
	return [
		`Degree ${order.degree} ${order.pieces}: rolled ${rolled} cards, got ${won.join( ", " ) || "nothing"}`,
		todo.length ? `still missing ${todo.map( w => w.name ).join( ", " )}` : "complete",
		stop,
		left ? `${left} coupons not exchanged` : "",
		goldNote( goldBefore, gold() ),
		clock.report()
	].filter( Boolean ).join( "; " );
}
