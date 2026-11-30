/*
===========================================================================

runtime-scrolls.ts - the bag's buff scrolls: kept running, the surplus sold

The gacha's losing cards pay out scrolls that speed the training up, and
they lay in the bag until it was full (owner, 2026-11-29). While a hunt
runs, every effect that can run beside the others is kept on, one read at a
time: the server refuses an effect whose casting state another holds
(skilldata column 19), so the Trigger scroll (hit and evasion) stands
against the single two, and damage, damage taken, max HP, max MP, STR and
INT each stand alone. More than SCROLL_KEEP of one kind is sold on a town
trip (owner, 2026-11-29). The speed scrolls are the speed tick's
(runtime-supplies.ts). A refusal ("cannot be used together") benches the
scroll (useItem).

===========================================================================
*/
import type { InventoryItem } from "@/engine/contracts/gameplay";
import { BAG_FIRST_SLOT } from "./actions";
import { nameForCodename } from "./names";
import type { Runtime } from "./runtime";

const MINUTE = 60000;
const CHECK_MS = 10000;
// A read the bag does not show by the next check was lost; after this many
// in a row the effect waits MISSED_WAIT_MS.
const MISSES_ALLOWED = 3;
const MISSED_WAIT_MS = 5 * MINUTE;
// A bought damage scroll and the last of its package stay for giants and
// uniques (damageScroll); a bag without one buys the next (ensureStock).
const DAMAGE_RESERVE = 3;
// Scrolls of one kind kept; a town trip sells the rest.
export const SCROLL_KEEP = 20;

// An item that gives a buff, how long it lasts, and how many must be held
// before it is read here (1 when not given).
type ScrollItem = readonly [codename: string, lasts: number, keep?: number];

export interface ScrollBuff {
	readonly key: string;
	// The casting states the effect holds: one effect a state.
	readonly states: readonly number[];
	// The items that give it, the best first.
	readonly items: readonly ScrollItem[];
	// The effect's skill, while it is on the character.
	readonly effect: RegExp;
}

export const SCROLL_BUFFS: readonly ScrollBuff[] = [
	{
		key: "aim",
		states: [ 14, 15 ],
		items: [
			[ "ITEM_ETC_E051123_AGILITY_SCROLL", 60 * MINUTE ],
			[ "ITEM_ETC_E051111_GINSENG_PEPERO", 60 * MINUTE ]
		],
		effect: /^SKILL_ETC_(E051123_AGILITY_SCROLL|E051111_GINSENG_PEPERO)/
	},
	{
		key: "hit",
		states: [ 14 ],
		items: [
			[ "ITEM_ETC_E090930_HIT_SUPER_SCROLL", 60 * MINUTE ],
			[ "ITEM_ETC_E051123_HIT_SCROLL", 60 * MINUTE ],
			[ "ITEM_ETC_E051111_ALMOND_PEPERO", 60 * MINUTE ]
		],
		effect: /^SKILL_ETC_(E090930_HIT_SUPER_SCROLL|E051123_HIT_SCROLL|E051111_ALMOND_PEPERO)/
	},
	{
		key: "evasion",
		states: [ 15 ],
		items: [
			[ "ITEM_ETC_E090930_EVATION_SUPER_SCROLL", 60 * MINUTE ],
			[ "ITEM_ETC_E051123_EVATION_SCROLL", 60 * MINUTE ],
			[ "ITEM_ETC_E051111_WHITECHOCO_PEPERO", 60 * MINUTE ]
		],
		effect: /^SKILL_ETC_(E090930_EVATION_SUPER_SCROLL|E051123_EVATION_SCROLL|E051111_WHITECHOCO_PEPERO)/
	},
	{
		key: "damage",
		states: [ 94 ],
		items: [
			[ "ITEM_EVENT_RENT_DAMAGE_INC_20P_SCROLL", 30 * MINUTE ],
			[ "ITEM_EVENT_DAMAGE_INC_20P_SCROLL", 30 * MINUTE ],
			[ "ITEM_MALL_DAMAGE_INC_20P_SCROLL", 30 * MINUTE, DAMAGE_RESERVE + 1 ]
		],
		effect: /^SKILL_MALL_DAMAGE_INC_/
	},
	{
		key: "guard",
		states: [ 9, 10 ],
		items: [
			[ "ITEM_EVENT_RENT_DAMAGE_ABS_20P_SCROLL", 30 * MINUTE ],
			[ "ITEM_EVENT_DAMAGE_ABS_20P_SCROLL", 30 * MINUTE ],
			[ "ITEM_MALL_DAMAGE_ABS_20P_SCROLL", 30 * MINUTE ]
		],
		effect: /^SKILL_MALL_DAMAGE_ABS_/
	},
	{
		key: "hp",
		states: [ 25 ],
		items: [
			[ "ITEM_ETC_E051123_HP500_SCROLL", 30 * MINUTE ],
			[ "ITEM_ETC_E050715_ICEDVERMICELLI_VERYCOOL", 60 * MINUTE ]
		],
		effect: /^SKILL_(ETC_E051123_HP500_SCROLL|E050715_HP_INC_)/
	},
	{
		key: "mp",
		states: [ 26 ],
		items: [
			[ "ITEM_ETC_E051123_MP500_SCROLL", 30 * MINUTE ],
			[ "ITEM_ETC_E050715_ICEDVERMICELLI_COOL", 60 * MINUTE ]
		],
		effect: /^SKILL_(ETC_E051123_MP500_SCROLL|E050715_MP_INC_)/
	},
	{
		key: "strength",
		states: [ 38 ],
		items: [
			[ "ITEM_EVENT_RENT_E080723_STRENGTH_SCROLL", 60 * MINUTE ],
			[ "ITEM_ETC_E080723_STRENGTH_SCROLL", 60 * MINUTE ]
		],
		effect: /^SKILL_ETC_E080723_STRENGTH_SCROLL/
	},
	{
		key: "intellect",
		states: [ 39 ],
		items: [
			[ "ITEM_EVENT_RENT_E080723_MENTAL_SCROLL", 60 * MINUTE ],
			[ "ITEM_ETC_E080723_MENTAL_SCROLL", 60 * MINUTE ]
		],
		effect: /^SKILL_ETC_E080723_MENTAL_SCROLL/
	}
];

// The speed scrolls (read by the speed tick), capped like the rest.
const SPEED_SCROLL_KINDS: readonly string[] = [
	"ITEM_ETC_E051123_SPEED_UP_SCROLL",
	"ITEM_ETC_E090930_SPEED_UP_SUPER_SCROLL",
	"ITEM_MALL_MOVE_SPEED_UP_50",
	"ITEM_MALL_MOVE_SPEED_UP_100"
];

const SCROLL_KINDS: ReadonlySet<string> = new Set( [
	...SCROLL_BUFFS.flatMap( buff => buff.items.map( ( [codename] ) => codename ) ),
	...SPEED_SCROLL_KINDS
] );

/*
================
scrollSurplus

The bag's buff scrolls above SCROLL_KEEP of each kind, taken from the later
stacks first: what the shop may have.
================
*/
export function scrollSurplus( bag: readonly InventoryItem[] ): { item: InventoryItem; quantity: number; }[] {
	const stacks = bag
		.filter( i => i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && SCROLL_KINDS.has( i.codename ?? "" ) )
		.sort( ( a, b ) => b.slot - a.slot );
	const over = new Map<string, number>();
	for ( const i of stacks ) over.set( i.codename!, (over.get( i.codename! ) ?? -SCROLL_KEEP) + i.quantity );
	const out: { item: InventoryItem; quantity: number; }[] = [];
	for ( const item of stacks ) {
		const quantity = Math.min( item.quantity, over.get( item.codename! )! );
		if ( quantity <= 0 ) continue;
		over.set( item.codename!, over.get( item.codename! )! - quantity );
		out.push( { item, quantity } );
	}
	return out;
}

/*
================
effectOn

Whether an effect of the buff shows on the character. Item effects the
skill catalogue does not list are known by their clock alone.
================
*/
function effectOn( rt: Runtime, buff: ScrollBuff ): boolean {
	const g = rt.client.gameplay;
	return (g?.buffSlots ?? []).some( s =>
		s.state === "active" &&
		buff.effect.test( g?.skillCatalog?.find( row => row.id === s.effect.skill )?.name ?? "" )
	);
}

// Whether the scroll effect of this key runs on the character now.
export function scrollRunning( rt: Runtime, key: string ): boolean {
	const buff = SCROLL_BUFFS.find( b => b.key === key );
	return !!buff && effectOn( rt, buff );
}

// The read waiting to be seen in the bag, and each effect's reads lost in
// a row.
interface Readings {
	pending?: { readonly key: string; readonly codename: string; readonly held: number; };
	readonly misses: Map<string, number>;
}
const readings = new WeakMap<Runtime, Readings>();

/*
================
heldOf
================
*/
function heldOf( bag: readonly InventoryItem[], codename: string ): number {
	return bag.filter( i => i.codename === codename ).reduce( ( sum, i ) => sum + i.quantity, 0 );
}

/*
================
confirmRead

A read counts only once the bag holds one scroll fewer: one sent on arrival
from a teleport was dropped without a word, and the effect was believed on
for its hour (play, 2026-11-29). A lost read is made again.
================
*/
function confirmRead( rt: Runtime, reads: Readings, bag: readonly InventoryItem[], now: number ) {
	const read = reads.pending;
	if ( !read ) return;
	reads.pending = undefined;
	if ( heldOf( bag, read.codename ) < read.held ) {
		reads.misses.delete( read.key );
		return;
	}
	const misses = (reads.misses.get( read.key ) ?? 0) + 1;
	if ( misses < MISSES_ALLOWED ) {
		reads.misses.set( read.key, misses );
		rt.scrollUntil.delete( read.key );
	} else {
		reads.misses.delete( read.key );
		rt.scrollUntil.set( read.key, now + MISSED_WAIT_MS );
	}
	rt.client.note( "hunt", `${nameForCodename( read.codename )} was not taken: reading it again later` );
}

/*
================
scrollTick

Read the scroll of one effect that is off and has its casting states free.
True when one was read.
================
*/
export function scrollTick( this: Runtime, now: number ): boolean {
	if ( now < this.scrollCheckAt || this.held() ) return false;
	this.scrollCheckAt = now + CHECK_MS;
	if ( !this.client.gameplay?.progression?.level ) return false;
	const bag = (this.client.gameplay.inventory ?? []).filter( i => i.slot >= BAG_FIRST_SLOT && i.quantity > 0 );
	let reads = readings.get( this );
	if ( !reads ) readings.set( this, reads = { misses: new Map() } );
	confirmRead( this, reads, bag, now );
	const running = ( buff: ScrollBuff ) => now < (this.scrollUntil.get( buff.key ) ?? 0) || effectOn( this, buff );
	const taken = new Set( SCROLL_BUFFS.filter( running ).flatMap( buff => buff.states ) );
	for ( const buff of SCROLL_BUFFS ) {
		if ( buff.states.some( state => taken.has( state ) ) ) continue;
		for ( const [codename, lasts, keep = 1] of buff.items ) {
			const stacks = bag.filter( i => i.codename === codename );
			const held = heldOf( bag, codename );
			if ( held < keep ) continue;
			if ( !this.useItem( stacks[0]!.slot ) ) continue;
			reads.pending = { key: buff.key, codename, held };
			this.scrollUntil.set( buff.key, now + lasts );
			this.client.note( "hunt", `Read ${nameForCodename( codename )}` );
			return true;
		}
	}
	return false;
}
