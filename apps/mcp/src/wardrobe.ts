/*
===========================================================================

wardrobe.ts - stored gear is worn once the level allows

The gacha pays a degree's whole set before the character can wear it, and
the pieces waited in the account storage until somebody took them out by
hand: a level 30 still wore degree 2 (play, 2026-11-28; owner's gacha
rule, 2026-11-29). The runtime remembers what the storage holds, and when
a better piece can be worn it fetches the set, wears it and stores what
came off.

===========================================================================
*/
import type { InventoryItem } from "@/engine/contracts/gameplay";

// The level each degree's weapon, arm armour and ring are worn from.
const DEGREE_LEVELS = [ 1, 8, 16, 24, 32, 42, 52, 64, 76, 90, 101 ] as const;
// Levels past that for the other parts (itemdata, the _RARE rows); degree 1
// is worn from level 1 whatever the part.
const PART_LEVELS: Readonly<Record<string, number>> = {
	SA: 1,
	FA: 2,
	CA: 3,
	HA: 3,
	LA: 4,
	BA: 5,
	EARRING: 2,
	NECKLACE: 4
};
const PIECE =
	/^ITEM_CH_(?:([WM]_(?:CLOTHES|LIGHT|HEAVY))_(\d\d)_([A-Z]{2})|(BOW|SWORD|BLADE|SPEAR|TBLADE|SHIELD|NECKLACE|EARRING|RING)_(\d\d))_/;
const SUN = /_C_RARE$/;
// Equipment sockets come before the bag.
const WORN_SLOTS = 13;
// Rings are worn in pairs, in these sockets.
const RINGS = "RING";
const RING_SOCKETS = [ 11, 12 ] as const;

export interface Piece {
	// What it replaces: a weapon or accessory kind, or an armour class and part.
	readonly key: string;
	readonly degree: number;
	readonly sun: boolean;
	readonly requires: number;
}

export function piece( codename: string ): Piece | undefined {
	const m = PIECE.exec( codename );
	if ( !m ) return undefined;
	const part = m[3] ?? m[4]!, degree = Number( m[2] ?? m[5] );
	const base = DEGREE_LEVELS[degree - 1];
	if ( base === undefined ) return undefined;
	return {
		key: m[1] ? `${m[1]}_${part}` : part,
		degree,
		sun: SUN.test( codename ),
		requires: degree === 1 ? 1 : base + (PART_LEVELS[part] ?? 0)
	};
}

/*
================
rank

A worn or stored piece's worth for its socket: the degree first, a Sun
seal above a plain piece of the same degree.
================
*/
function rank( p: Piece ): number {
	return p.degree * 2 + Number( p.sun );
}

/*
================
ringSockets

The ring sockets for count new rings, the weakest worn first (an empty one
before any). Worn by activation, two new rings took the same socket and the
older ring stayed on the other (play, 2026-11-29).
================
*/
export function ringSockets( inventory: readonly InventoryItem[], count: number ): number[] {
	const worth = ( socket: number ) => {
		const worn = inventory.find( i => i.slot === socket );
		const p = piece( worn?.codename ?? "" );
		return !worn ? 0 : p ? rank( p ) : 1;
	};
	return [ ...RING_SOCKETS ].sort( ( a, b ) => worth( a ) - worth( b ) ).slice( 0, count );
}

/*
================
dueFromStorage

The stored pieces to wear now: for each socket the best the level allows,
Sun seals and the plain ones stored to wait for their level, when its rank
beats what is worn there (the trip then compares the stats). A socket with
nothing of the kind (another weapon, another armour class) is left alone.
================
*/
export function dueFromStorage(
	stored: readonly string[],
	inventory: readonly InventoryItem[],
	level: number
): string[] {
	const worn = new Map<string, number[]>();
	for ( const item of inventory ) {
		const p = item.slot < WORN_SLOTS ? piece( item.codename ?? "" ) : undefined;
		if ( p ) worn.set( p.key, [ ...(worn.get( p.key ) ?? []), rank( p ) ] );
	}
	const ready = stored.flatMap( codename => {
		const p = piece( codename );
		return p && p.requires <= level ? [ { codename, p } ] : [];
	} ).sort( ( a, b ) => rank( b.p ) - rank( a.p ) );
	const due: string[] = [];
	for ( const [key, ranks] of worn ) {
		// The weakest worn of the kind goes first; two rings may each be replaced.
		const left = [ ...ranks ].sort( ( a, b ) => a - b ).slice( 0, key === RINGS ? 2 : 1 );
		const taken = new Set<number>();
		for ( const current of left ) {
			const i = ready.findIndex( ( r, j ) => r.p.key === key && rank( r.p ) > current && !taken.has( j ) );
			if ( i < 0 ) break;
			taken.add( i );
			due.push( ready[i]!.codename );
		}
	}
	return due;
}
