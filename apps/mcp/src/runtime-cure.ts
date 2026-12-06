/*
===========================================================================

runtime-cure.ts - cure pills for the effects on the character

The MCP drank HP and MP potions but never a cure, so freezes and damage
over time ran their whole course (owner, 2026-11-29). Two kinds of pill,
each on its own server reuse lane:

- cure points (ITEM_ETC_CURE_ALL_*, the mall's cure bags): freeze,
  frostbite, burn, shock, poison and zombie. Each point takes a fixed time
  off the effect, so the smallest pill that ends what is left is drunk.
- grade (ITEM_ETC_CURE_RANDOM_*): one of the other bad states, at a chance
  that falls as the effect's grade passes the pill's.

===========================================================================
*/
import { BAG_FIRST_SLOT } from "./actions";
import { careForAttackPet } from "./attack-pet";
import { type CureItem, cureItem, nameForCodename } from "./names";
import type { Runtime } from "./runtime";
import { shopsClosed } from "./shop-gate";

type AbnormalRecord = NonNullable<
	NonNullable<Runtime["client"]["gameplay"]>["abnormalRecords"]
>[number];

// Milliseconds of an effect one cure point removes, by abnormal bit:
// freeze, frostbite, burn, shock, poison, zombie (server abnormal/roll.go).
const MS_PER_POINT = [ 97, 250, 750, 500, 1000, 750 ] as const;
const ZOMBIE_BIT = 5;
// An effect this close to its end is left to run out.
const NEARLY_OVER_MS = 2500;
// The server's reuse lanes are 1.1 s and 20.1 s.
const POINTS_GAP_MS = 1200;
const GRADE_GAP_MS = 20500;
// Damage over time (burn, poison) the monsters put back on: cured again
// this soon only while hurt, or a minute eats the whole stock (play,
// 2026-11-29: six pills for one poisoning spot).
const DOT_BITS: ReadonlySet<number> = new Set( [ 2, 4 ] );
const DOT_AGAIN_MS = 10000;
const DOT_HURT_SHARE = 0.6;
const NO_PILL_GAP_MS = 10 * 60000;
// A hunt where effects strike goes for pills under PILLS_URGENT, up to
// PILLS_STOCK, at most every PILL_TRIP_GAP_MS.
const PILLS_URGENT = 40;
const PILLS_STOCK = 250;
const PILL_TRIP_GAP_MS = 10 * 60000;
const pillTripAt = new WeakMap<Runtime, number>();

/*
================
zombied

Whether the character is a zombie: every HP it would be healed is dealt as
damage (server action/itemuse.go).
================
*/
export function zombied( c: Runtime["client"] ): boolean {
	const g = c.gameplay, me = c.localGid();
	const mask = g?.vitals?.find( v => v.gid === me )?.abnormal ?? 0;
	if ( mask & 2 ** ZOMBIE_BIT ) return true;
	return (g?.abnormalRecords ?? []).some( r =>
		r.bit === ZOMBIE_BIT && r.durationMs - r.elapsedMs > c.simTimeMs - r.receivedAtMs
	);
}

/*
================
heldPills

The bag's cure items, each with its slot.
================
*/
function heldPills( rt: Runtime ): { slot: number; codename: string; cure: CureItem; }[] {
	const out: { slot: number; codename: string; cure: CureItem; }[] = [];
	for ( const item of rt.client.gameplay?.inventory ?? [] ) {
		const codename = item.codename ?? "", cure = cureItem( codename );
		if ( cure && item.slot >= BAG_FIRST_SLOT && item.quantity > 0 ) {
			out.push( { slot: item.slot, codename, cure } );
		}
	}
	return out;
}

/*
================
curePillCount

Cure-point pills and bag drinks in the bag.
================
*/
export function curePillCount( c: Runtime["client"] ): number {
	return (c.gameplay?.inventory ?? [])
		.filter( i => i.slot >= BAG_FIRST_SLOT && cureItem( i.codename ?? "" )?.kind === "points" )
		.reduce( ( sum, i ) => sum + i.quantity, 0 );
}

/*
================
pointsPill

The smallest held pill that ends every one of these effects in one drink,
else the strongest.
================
*/
function pointsPill( rt: Runtime, effects: readonly { bit: number; leftMs: number; }[] ) {
	const pills = heldPills( rt ).flatMap( p => p.cure.kind === "points" ? [ { ...p, points: p.cure.points } ] : [] );
	const strength = ( points: readonly number[] ) => points.reduce( ( sum, n ) => sum + n, 0 );
	pills.sort( ( a, b ) => strength( a.points ) - strength( b.points ) );
	return pills.find( p => effects.every( e => p.points[e.bit]! * MS_PER_POINT[e.bit]! >= e.leftMs ) ) ??
		pills.at( -1 );
}

/*
================
gradePill

A held pill whose mask covers one of these effects: the weakest whose grade
reaches the effect's, else the strongest.
================
*/
function gradePill( rt: Runtime, effects: readonly AbnormalRecord[] ) {
	const pills = heldPills( rt ).flatMap( p =>
		p.cure.kind === "grade" && effects.some( e => (p.cure.kind === "grade" ? p.cure.mask : 0) & 2 ** e.bit ) ?
			[ { ...p, grade: p.cure.grade } ] :
			[]
	).sort( ( a, b ) => a.grade - b.grade );
	const worst = Math.max( 0, ...effects.map( e => e.grade ) );
	return pills.find( p => p.grade >= worst ) ?? pills.at( -1 );
}

/*
================
pillTrip

In the middle of a hunt that has met effects: go for universal pills before
they run out, between fights; at once when none are left and the character
is a zombie, which no HP potion can be drunk against. Pills were bought only
on the way out of town, and a hunt of hours never went: a level-69 archer
died twice in two minutes with none (playtest, 2026-11-30). True when the
hunt was handed over.
================
*/
export function pillTrip( rt: Runtime, fighting: boolean, now: number ): boolean {
	if ( !rt.curedAt.points && !rt.curedAt.none ) return false;
	const held = curePillCount( rt.client );
	if ( held >= PILLS_URGENT ) return false;
	const dying = !held && zombied( rt.client );
	if ( fighting && !dying ) return false;
	if ( now - (pillTripAt.get( rt ) ?? -Infinity) < PILL_TRIP_GAP_MS ) return false;
	// A co-operator's Herbalist answers another window: no walk for nothing.
	if ( shopsClosed( rt ) || rt.restockAffordable( "cure-pill" ) ) return false;
	pillTripAt.set( rt, now );
	rt.client.note(
		"no-potion",
		`${held} universal pills left${dying ? " and the character is a zombie" : ""}: going to buy more`
	);
	return rt.runTask(
		"low on universal pills: restock",
		() => rt.restockTrip( "Herbalist", "cure-pill", PILLS_STOCK - held )
	);
}

/*
================
cureTick

Drink a fitting cure for the effects on the character, one per lane and
gap, and see to the attack pet's own. True when one was drunk.
================
*/
export function cureTick( this: Runtime, now: number ): boolean {
	careForAttackPet( this, now );
	const records = this.client.gameplay?.abnormalRecords ?? [];
	if ( !records.length ) return false;
	const simNow = this.client.simTimeMs;
	const effects = records.map( r => ({
		...r,
		leftMs: r.durationMs - r.elapsedMs - Math.max( 0, simNow - r.receivedAtMs )
	}) );
	const me = this.client.localVitals();
	const hurt = !!me?.maxHp && (me.hp ?? me.maxHp) < me.maxHp * DOT_HURT_SHARE;
	const plain = effects.filter( e =>
		e.bit < MS_PER_POINT.length && e.leftMs > NEARLY_OVER_MS &&
		(hurt || !DOT_BITS.has( e.bit ) || now - this.curedAt.dot >= DOT_AGAIN_MS)
	);
	if ( plain.length && now - this.curedAt.points >= POINTS_GAP_MS ) {
		const pill = pointsPill( this, plain );
		if ( pill && this.useItem( pill.slot, false ) ) {
			this.curedAt.points = now;
			if ( plain.some( e => DOT_BITS.has( e.bit ) ) ) this.curedAt.dot = now;
			this.client.note( "potion", `Drank ${nameForCodename( pill.codename )} against a status effect` );
			return true;
		}
		if ( !pill && now - this.curedAt.none > NO_PILL_GAP_MS ) {
			this.curedAt.none = now;
			this.client.note(
				"no-potion",
				"A freeze or damage-over-time effect is on and the bag holds no universal pill: buy some at the Herbalist"
			);
		}
	}
	const other = effects.filter( e => e.bit >= MS_PER_POINT.length && e.leftMs > NEARLY_OVER_MS );
	if ( !other.length || now - this.curedAt.grade < GRADE_GAP_MS ) return false;
	const pill = gradePill( this, other );
	if ( !pill || !this.useItem( pill.slot, false ) ) return false;
	this.curedAt.grade = now;
	this.client.note( "potion", `Drank ${nameForCodename( pill.codename )} against a status effect` );
	return true;
}
