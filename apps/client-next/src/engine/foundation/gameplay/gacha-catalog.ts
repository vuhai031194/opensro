/*
===========================================================================

gacha-catalog.ts - Magic Pang selected prize rows and ticket classification

Owns the twelve visible set-1 prize entries for NPC 9251 (gachanpcmap.txt:
visible set 1, lottery set 2) and the item-type mask for Magic Pang tickets.
Port-only, not native: when the server runs with SRO_GACHA_POOL_V2=on (the
default in apps/server/internal/game/item/gacha/catalog.go), entries 1..6
serve the degree-9 Seal of Star weapons and shield (4146, 4038, 4110, 4074,
4182, 4218); when the server runs with SRO_GACHA_POOL_V2=off, entries 1..6
fall back to the retail v1.150 gachaitemset.txt set (4140, 4035, 4104, 4071,
4176, 4215).

LOCAL VSRO PATCH, port-only (server SRO_GACHA_ALL_SEALS): the server may
publish a longer prize list with the references. This file decodes it and
filters it into the twelve-slot pages the window draws, by the three lists
the window's panel steps through: group, degree and seal.

===========================================================================
*/

export interface GachaCatalogPrize {
	readonly entry: number;
	readonly refObjId: number;
	readonly quantity: number;
	readonly nameSymbol: string;
}

const GACHA_TICKET_TYPE_MASK = 0xfffe;
const GACHA_TICKET_TYPE_FLAGS = 0x0f6c;

const GACHA_POOL_V1_FIRST_REF = 4140;
const GACHA_POOL_V2_FIRST_REF = 4146;

/*
================
gachaPrizes

Returns the twelve set-1 Magic Pang prize definitions. Defaults to Pool V2
(SRO_GACHA_POOL_V2=on) and falls back to the retail v1.150 pool when passed
false or a server reference map that published the v1.150 reward set without
the Pool V2 set.
================
*/
export function gachaPrizes( poolV2OrRefs: boolean | ReadonlyMap<number, unknown> = true ): GachaCatalogPrize[] {
	const names: Readonly<Record<number, string>> = {
		3783: "SN_ITEM_MALL_RESURRECTION_100P_SCROLL",
		3884: "SN_ITEM_MALL_GOLD_TIME_SERVICE_TICKET_4W",
		4035: "SN_ITEM_CH_SWORD_08_A_RARE",
		4038: "SN_ITEM_CH_SWORD_09_A_RARE",
		4071: "SN_ITEM_CH_BLADE_08_A_RARE",
		4074: "SN_ITEM_CH_BLADE_09_A_RARE",
		4104: "SN_ITEM_CH_SPEAR_07_A_RARE",
		4110: "SN_ITEM_CH_SPEAR_09_A_RARE",
		4140: "SN_ITEM_CH_TBLADE_07_A_RARE",
		4146: "SN_ITEM_CH_TBLADE_09_A_RARE",
		4176: "SN_ITEM_CH_BOW_07_A_RARE",
		4182: "SN_ITEM_CH_BOW_09_A_RARE",
		4215: "SN_ITEM_CH_SHIELD_08_A_RARE",
		4218: "SN_ITEM_CH_SHIELD_09_A_RARE",
		5912: "SN_ITEM_MALL_HP_SUPERSET_5_BAG",
		5913: "SN_ITEM_MALL_MP_SUPERSET_5_BAG",
		6855: "SN_ITEM_ETC_ARCHEMY_MAGICSTONE_ATHANASIA_09",
		6891: "SN_ITEM_ETC_ARCHEMY_MAGICSTONE_ASTRAL_09"
	};
	const v1WeaponEntries: readonly (readonly [number, number, number])[] = [
		[ 1, 4140, 1 ],
		[ 2, 4035, 1 ],
		[ 3, 4104, 1 ],
		[ 4, 4071, 1 ],
		[ 5, 4176, 1 ],
		[ 6, 4215, 1 ]
	];
	const v2WeaponEntries: readonly (readonly [number, number, number])[] = [
		[ 1, 4146, 1 ],
		[ 2, 4038, 1 ],
		[ 3, 4110, 1 ],
		[ 4, 4074, 1 ],
		[ 5, 4182, 1 ],
		[ 6, 4218, 1 ]
	];
	const sharedConsumableEntries: readonly (readonly [number, number, number])[] = [
		[ 7, 6891, 1 ],
		[ 8, 6855, 1 ],
		[ 9, 3884, 1 ],
		[ 10, 5912, 1000 ],
		[ 11, 5913, 1000 ],
		[ 12, 3783, 11 ]
	];
	const usePoolV2 = typeof poolV2OrRefs === "boolean" ?
		poolV2OrRefs :
		poolV2OrRefs.has( GACHA_POOL_V2_FIRST_REF ) || !poolV2OrRefs.has( GACHA_POOL_V1_FIRST_REF );
	const weaponEntries = usePoolV2 ? v2WeaponEntries : v1WeaponEntries;

	return [ ...weaponEntries, ...sharedConsumableEntries ].map( ( [entry, refObjId, quantity] ) => ({
		entry,
		refObjId,
		quantity,
		nameSymbol: names[refObjId]!
	}) );
}

// ============================================================================

// The window draws one page of this many prizes.
export const GACHA_PAGE_PRIZES = 12;
// The server's group numbers (item/gacha/vsro_seals.go), as captions.
export const GACHA_GROUP_LABELS = [
	"Other items",
	"Chinese weapons and shield",
	"Chinese accessories",
	"Chinese armor (male)",
	"Chinese armor (female)",
	"European weapons and shields",
	"European accessories",
	"European armor (male)",
	"European armor (female)"
] as const;
// Seal numbers; 0 is a prize without one. 4..6 are the HONOR variants and
// 7..8 the two degree-11 SET families.
export const GACHA_SEAL_LABELS = [
	"No seal",
	"Seal of Star",
	"Seal of Moon",
	"Seal of Sun",
	"Honor - Seal of Star",
	"Honor - Seal of Moon",
	"Honor - Seal of Sun",
	"Set A",
	"Set B"
] as const;
const MAX_PRIZE_LIST = 16384;
const MAX_DEGREE = 255;
const MAX_UINT32 = 0xffffffff;

export interface GachaPoolPrize {
	readonly entry: number;
	readonly refObjId: number;
	readonly quantity: number;
	readonly group: number;
	readonly degree: number;
	readonly seal: number;
}

export interface GachaFilter {
	readonly group: number;
	readonly degree: number;
	readonly seal: number;
	// Zero-based.
	readonly page: number;
}

export type GachaFilterAxis = "group" | "degree" | "seal" | "page";

/*
================
GachaPoolPage

One filtered page: the filter as clamped to what the list holds, its page
count, the values each axis offers and the rows the slots draw.
================
*/
export interface GachaPoolPage {
	readonly filter: GachaFilter;
	readonly pages: number;
	readonly groups: readonly number[];
	readonly degrees: readonly number[];
	readonly seals: readonly number[];
	readonly rows: readonly GachaPoolPrize[];
}

// The page a session's list opens on: Chinese weapons, the lowest degree.
export const GACHA_FIRST_FILTER = { group: 1, degree: 1, seal: 1, page: 0 } as const;

/*
================
decodeGachaPrizes

The references' gachaPrizes: absent is the native twelve-prize window.
================
*/
export function decodeGachaPrizes( value: unknown ): readonly GachaPoolPrize[] {
	if ( value === undefined ) return [];
	if ( !Array.isArray( value ) || value.length > MAX_PRIZE_LIST ) throw Error( "Invalid Magic Pang prize list" );
	const entries = new Set<number>();
	const word = ( n: unknown, low: number, high: number ): n is number =>
		Number.isInteger( n ) && (n as number) >= low && (n as number) <= high;
	return value.map( raw => {
		const row = raw as Partial<GachaPoolPrize> | null;
		if (
			!row || typeof row !== "object" || !word( row.entry, 1, MAX_UINT32 ) || entries.has( row.entry ) ||
			!word( row.refObjId, 1, MAX_UINT32 ) || !word( row.quantity, 1, MAX_UINT32 ) ||
			!word( row.group, 0, GACHA_GROUP_LABELS.length - 1 ) || !word( row.degree, 0, MAX_DEGREE ) ||
			!word( row.seal, 0, GACHA_SEAL_LABELS.length - 1 )
		) throw Error( "Invalid Magic Pang prize" );
		entries.add( row.entry );
		return {
			entry: row.entry,
			refObjId: row.refObjId,
			quantity: row.quantity,
			group: row.group,
			degree: row.degree,
			seal: row.seal
		};
	} );
}

/*
================
gachaPoolPage

Narrows the list by group, then degree, then seal. A value the narrowed
list lacks falls back to its first one, so a step on one axis never leaves
an empty page. The unsealed group and seal sort last.
================
*/
export function gachaPoolPage( prizes: readonly GachaPoolPrize[], wanted: GachaFilter ): GachaPoolPage {
	const values = ( rows: readonly GachaPoolPrize[], key: "group" | "degree" | "seal" ) =>
		[ ...new Set( rows.map( row => row[key] ) ) ].sort( ( a, b ) => (a || Infinity) - (b || Infinity) );
	const pick = ( offered: readonly number[], value: number ) => offered.includes( value ) ? value : offered[0] ?? 0;
	const groups = values( prizes, "group" ), group = pick( groups, wanted.group );
	const grouped = prizes.filter( row => row.group === group );
	const degrees = values( grouped, "degree" ), degree = pick( degrees, wanted.degree );
	const graded = grouped.filter( row => row.degree === degree );
	const seals = values( graded, "seal" ), seal = pick( seals, wanted.seal );
	const sealed = graded.filter( row => row.seal === seal );
	const pages = Math.max( 1, Math.ceil( sealed.length / GACHA_PAGE_PRIZES ) );
	const page = Math.max( 0, Math.min( pages - 1, wanted.page ) );
	return {
		filter: { group, degree, seal, page },
		pages,
		groups,
		degrees,
		seals,
		rows: sealed.slice( page * GACHA_PAGE_PRIZES, (page + 1) * GACHA_PAGE_PRIZES )
	};
}

/*
================
gachaFilterStep

One arrow press. The three lists wrap around; pages stop at their ends.
The degree and seal stay while the group changes, where it has them.
================
*/
export function gachaFilterStep( view: GachaPoolPage, axis: GachaFilterAxis, step: 1 | -1 ): GachaFilter {
	const filter = view.filter;
	if ( axis === "page" ) {
		return { ...filter, page: Math.max( 0, Math.min( view.pages - 1, filter.page + step ) ) };
	}
	const offered = axis === "group" ? view.groups : axis === "degree" ? view.degrees : view.seals;
	if ( !offered.length ) return filter;
	const index = offered.indexOf( filter[axis] );
	return { ...filter, [axis]: offered[(index + step + offered.length) % offered.length]!, page: 0 };
}

/*
================
isGachaTicket

Matches the 3.3.13.14 Magic Pang ticket type word (0x0f6c; bit 0 is ignored
in native type-flag comparisons).
================
*/
export function isGachaTicket( flags: number ): boolean {
	return (flags & GACHA_TICKET_TYPE_MASK) === GACHA_TICKET_TYPE_FLAGS;
}
