/*
===========================================================================

anime-overrides.ts - Tier-2 HD Anime Texture Override registry & lazy loader

Port-only, not native. Isolated Tier-2 HD texture override owner for Visual
mode "anime" (Makoto Shinkai x Ghibli / Genshin High-Craft Cel), strictly
separated from muc-mai-overrides.ts:
  - Maps all 11 hero material groups M01-M11 (21 AD-approved HD Anime PNGs
    + 15 seamless terrain aliases = 36 mapped asset paths) to isolated static
    Vite URLs under ./anime-overrides/.
  - Lazy-load ONLY when Visual === "anime" (Default and Muc Mai trigger 0
    fetches, 0 decodes, and 0 B VRAM).
  - Canonical-URL deduplication, synchronous request() using Promise chains,
    and AbortController + generation guards for clean cross-mode switching.
  - Loaded bitmaps upload directly via images.ts with bypassStylizer = true
    (rgba8unorm + generateMips, zero double-filtering).

===========================================================================
*/
import {
	type MucMaiOverrideEntry,
	type MucMaiOverrideGroup,
	type MucMaiOverrideStats,
	normalizeAssetPath,
	type OverrideBitmapLoader
} from "./muc-mai-overrides";

export type AnimeOverrideGroup = MucMaiOverrideGroup;
export type AnimeOverrideEntry = MucMaiOverrideEntry;
export type AnimeOverrideStats = MucMaiOverrideStats;

// Shared static Vite URLs for seamless M01/M06/M07 Anime terrain tiles so
// Jangan marble (01, 04, 06, 07, 07_1, 08, 08_1; 05 & 10 intentionally kept
// raw) and Grassland region 0x60a6 grass/dirt variants reuse the exact
// AD-approved PNGs via canonical-URL deduplication without duplicating VRAM.
// M08 foliage is NEVER aliased (locked 1:1 to UV/alpha).
const M01_MARBLE_02_URL = new URL( "./anime-overrides/01-jangan-plaza-stone__c_marble_jang_02.png", import.meta.url )
	.href;
const M01_MARBLE_09_URL = new URL( "./anime-overrides/01-jangan-plaza-stone__c_marble_jang_09.png", import.meta.url )
	.href;
const M06_GRASS_URL = new URL( "./anime-overrides/06-grassland-grass__c_grass_hmfld_03.png", import.meta.url ).href;
const M07_DIRT_URL = new URL( "./anime-overrides/07-grassland-dirt__c_dust_hmfld_03.png", import.meta.url ).href;

// Canonical 11-group (M01-M11) Stage 2 Anime Tier-2 HD override registry
// aligned with d:\Project\SilkRoad\Logs\anime-v1\hd-textures\hd-manifest.json
// (21 AD-approved HD Anime PNGs + 7 M01 marble aliases + 8 M06/M07 aliases = 36 paths).
export const ANIME_OVERRIDE_REGISTRY: readonly AnimeOverrideEntry[] = Object.freeze( [
	{
		group: "M01",
		slotName: "01-jangan-plaza-stone",
		assetPath: "/assets/images/Map_extracted/tile2d/c_marble_jang_02.texture",
		preserveAlpha: false,
		url: M01_MARBLE_02_URL
	},
	{
		group: "M01",
		slotName: "01-jangan-plaza-stone",
		assetPath: "/assets/images/Map_extracted/tile2d/c_marble_jang_09.texture",
		preserveAlpha: false,
		url: M01_MARBLE_09_URL
	},
	{
		group: "M01",
		slotName: "01-jangan-plaza-stone",
		assetPath: "/assets/images/Map_extracted/tile2d/c_marble_jang_07_1.texture",
		preserveAlpha: false,
		url: M01_MARBLE_09_URL
	},
	{
		group: "M01",
		slotName: "01-jangan-plaza-stone",
		assetPath: "/assets/images/Map_extracted/tile2d/c_marble_jang_01.texture",
		preserveAlpha: false,
		url: M01_MARBLE_02_URL
	},
	{
		group: "M01",
		slotName: "01-jangan-plaza-stone",
		assetPath: "/assets/images/Map_extracted/tile2d/c_marble_jang_04.texture",
		preserveAlpha: false,
		url: M01_MARBLE_02_URL
	},
	{
		group: "M01",
		slotName: "01-jangan-plaza-stone",
		assetPath: "/assets/images/Map_extracted/tile2d/c_marble_jang_06.texture",
		preserveAlpha: false,
		url: M01_MARBLE_02_URL
	},
	{
		group: "M01",
		slotName: "01-jangan-plaza-stone",
		assetPath: "/assets/images/Map_extracted/tile2d/c_marble_jang_07.texture",
		preserveAlpha: false,
		url: M01_MARBLE_02_URL
	},
	{
		group: "M01",
		slotName: "01-jangan-plaza-stone",
		assetPath: "/assets/images/Map_extracted/tile2d/c_marble_jang_08.texture",
		preserveAlpha: false,
		url: M01_MARBLE_02_URL
	},
	{
		group: "M01",
		slotName: "01-jangan-plaza-stone",
		assetPath: "/assets/images/Map_extracted/tile2d/c_marble_jang_08_1.texture",
		preserveAlpha: false,
		url: M01_MARBLE_02_URL
	},
	{
		group: "M02",
		slotName: "02-jangan-railing-pillar",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_pondfen.texture",
		preserveAlpha: false,
		url: new URL( "./anime-overrides/02-jangan-railing-pillar__cj_jang_pondfen.png", import.meta.url ).href
	},
	{
		group: "M02",
		slotName: "02-jangan-railing-pillar",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_pondfen02.texture",
		preserveAlpha: true,
		url: new URL( "./anime-overrides/02-jangan-railing-pillar__cj_jang_pondfen02.png", import.meta.url ).href
	},
	{
		group: "M03",
		slotName: "03-jangan-dragon-relief",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_dragon.texture",
		preserveAlpha: false,
		url: new URL( "./anime-overrides/03-jangan-dragon-relief__cj_jang_dragon.png", import.meta.url ).href
	},
	{
		group: "M03",
		slotName: "03-jangan-dragon-relief",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate03.texture",
		preserveAlpha: true,
		url: new URL( "./anime-overrides/03-jangan-dragon-relief__cj_jang_gate03.png", import.meta.url ).href
	},
	{
		group: "M04",
		slotName: "04-jangan-roof-wall",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate01.texture",
		preserveAlpha: false,
		url: new URL( "./anime-overrides/04-jangan-roof-wall__cj_jang_gate01.png", import.meta.url ).href
	},
	{
		group: "M04",
		slotName: "04-jangan-roof-wall",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate02.texture",
		preserveAlpha: false,
		url: new URL( "./anime-overrides/04-jangan-roof-wall__cj_jang_gate02.png", import.meta.url ).href
	},
	{
		group: "M05",
		slotName: "05-jangan-lacquer-wood",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_door.texture",
		preserveAlpha: false,
		url: new URL( "./anime-overrides/05-jangan-lacquer-wood__cj_door.png", import.meta.url ).href
	},
	{
		group: "M06",
		slotName: "06-grassland-grass",
		assetPath: "/assets/images/Map_extracted/tile2d/c_grass_hmfld_03.texture",
		preserveAlpha: false,
		url: M06_GRASS_URL
	},
	{
		group: "M06",
		slotName: "06-grassland-grass",
		assetPath: "/assets/images/Map_extracted/tile2d/c_grass_fld_03.texture",
		preserveAlpha: false,
		url: M06_GRASS_URL
	},
	{
		group: "M06",
		slotName: "06-grassland-grass",
		assetPath: "/assets/images/Map_extracted/tile2d/c_grass_fld_08.texture",
		preserveAlpha: false,
		url: M06_GRASS_URL
	},
	{
		group: "M06",
		slotName: "06-grassland-grass",
		assetPath: "/assets/images/Map_extracted/tile2d/c_grass_hmfld_01.texture",
		preserveAlpha: false,
		url: M06_GRASS_URL
	},
	{
		group: "M06",
		slotName: "06-grassland-grass",
		assetPath: "/assets/images/Map_extracted/tile2d/c_grass_fld_11.texture",
		preserveAlpha: false,
		url: M06_GRASS_URL
	},
	{
		group: "M06",
		slotName: "06-grassland-grass",
		assetPath: "/assets/images/Map_extracted/tile2d/c_grass_fld_05.texture",
		preserveAlpha: false,
		url: M06_GRASS_URL
	},
	{
		group: "M07",
		slotName: "07-grassland-dirt",
		assetPath: "/assets/images/Map_extracted/tile2d/c_dust_hmfld_03.texture",
		preserveAlpha: false,
		url: M07_DIRT_URL
	},
	{
		group: "M07",
		slotName: "07-grassland-dirt",
		assetPath: "/assets/images/Map_extracted/tile2d/c_grass_fld_04.texture",
		preserveAlpha: false,
		url: M07_DIRT_URL
	},
	{
		group: "M07",
		slotName: "07-grassland-dirt",
		assetPath: "/assets/images/Map_extracted/tile2d/c_dust_fld_01.texture",
		preserveAlpha: false,
		url: M07_DIRT_URL
	},
	{
		group: "M07",
		slotName: "07-grassland-dirt",
		assetPath: "/assets/images/Map_extracted/tile2d/c_dust_fld_03.texture",
		preserveAlpha: false,
		url: M07_DIRT_URL
	},
	{
		group: "M08",
		slotName: "08-grassland-foliage",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/nature/common/tre_maple01_leaf_green.texture",
		preserveAlpha: true,
		url: new URL( "./anime-overrides/08-grassland-foliage__tre_maple01_leaf_green.png", import.meta.url ).href
	},
	{
		group: "M08",
		slotName: "08-grassland-foliage",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/nature/common/tree/tre_bank_leaf.texture",
		preserveAlpha: true,
		url: new URL( "./anime-overrides/08-grassland-foliage__tre_bank_leaf.png", import.meta.url ).href
	},
	{
		group: "M09",
		slotName: "09-jangan-plaza-floor",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate07.texture",
		preserveAlpha: false,
		url: new URL( "./anime-overrides/09-jangan-plaza-floor__cj_jang_gate07.png", import.meta.url ).href
	},
	{
		group: "M09",
		slotName: "09-jangan-plaza-floor",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate06.texture",
		preserveAlpha: false,
		url: new URL( "./anime-overrides/09-jangan-plaza-floor__cj_jang_gate06.png", import.meta.url ).href
	},
	{
		group: "M10",
		slotName: "10-jangan-stairs",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate08.texture",
		preserveAlpha: false,
		url: new URL( "./anime-overrides/10-jangan-stairs__cj_jang_gate08.png", import.meta.url ).href
	},
	{
		group: "M10",
		slotName: "10-jangan-stairs",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_stair.texture",
		preserveAlpha: false,
		url: new URL( "./anime-overrides/10-jangan-stairs__cj_stair.png", import.meta.url ).href
	},
	{
		group: "M11",
		slotName: "11-jangan-city-wall",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_wall01.texture",
		preserveAlpha: false,
		url: new URL( "./anime-overrides/11-jangan-city-wall__cj_wall01.png", import.meta.url ).href
	},
	{
		group: "M11",
		slotName: "11-jangan-city-wall",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_wall02.texture",
		preserveAlpha: false,
		url: new URL( "./anime-overrides/11-jangan-city-wall__cj_wall02.png", import.meta.url ).href
	},
	{
		group: "M11",
		slotName: "11-jangan-city-wall",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_wall03.texture",
		preserveAlpha: false,
		url: new URL( "./anime-overrides/11-jangan-city-wall__cj_wall03.png", import.meta.url ).href
	},
	{
		group: "M11",
		slotName: "11-jangan-city-wall",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_wall05.texture",
		preserveAlpha: false,
		url: new URL( "./anime-overrides/11-jangan-city-wall__cj_wall05.png", import.meta.url ).href
	}
] );

/*
================
fetchAnimeOverrideBitmap

Default browser loader for Anime Tier-2 static Vite PNG URLs.
================
*/
function fetchAnimeOverrideBitmap( url: string, signal: AbortSignal ): Promise<ImageBitmap> {
	return fetch( url, { credentials: "omit", signal } )
		.then( response => {
			if ( !response.ok ) throw Error( `Anime override fetch failed (${response.status}): ${url}` );
			return response.blob();
		} )
		.then( blob => createImageBitmap( blob ) );
}

/*
================
createAnimeOverrides

Owns lookup and lazy asynchronous loading of Tier-2 HD Anime override bitmaps.
Zero network or decode activity occurs unless Visual === "anime" and an entry
with a non-null static URL is requested.
================
*/
export function createAnimeOverrides(
	entries: readonly AnimeOverrideEntry[] = ANIME_OVERRIDE_REGISTRY,
	loadBitmap: OverrideBitmapLoader = fetchAnimeOverrideBitmap
) {
	const byPath = new Map<string, AnimeOverrideEntry>();
	const groups = new Set<AnimeOverrideGroup>();
	const uniqueUrls = new Set<string>();
	for ( const entry of entries ) {
		const key = normalizeAssetPath( entry.assetPath );
		if ( !key ) continue;
		byPath.set( key, entry );
		groups.add( entry.group );
		if ( entry.url ) uniqueUrls.add( entry.url );
	}
	const activeUrls = uniqueUrls.size;

	const pending = new Map<string, AbortController>();
	const failed = new Set<string>();
	let generation = 0;
	let loadedCount = 0;
	let failedCount = 0;
	let disposed = false;

	/*
	================
	lookup
	================
	*/
	function lookup( assetPath: string | undefined ): AnimeOverrideEntry | undefined {
		if ( !assetPath ) return undefined;
		return byPath.get( normalizeAssetPath( assetPath ) );
	}

	/*
	================
	cancelAll
	================
	*/
	function cancelAll() {
		generation++;
		for ( const controller of pending.values() ) controller.abort();
		pending.clear();
		failed.clear();
	}

	/*
	================
	request

	Starts a lazy load for assetPath's canonical static URL if not already
	pending or failed in the current Anime activation cycle.
	================
	*/
	function request(
		assetPath: string | undefined,
		onLoaded: ( bitmap: ImageBitmap, entry: AnimeOverrideEntry ) => void,
		onFailed?: ( entry: AnimeOverrideEntry ) => void
	): boolean {
		if ( disposed || !assetPath ) return false;
		const key = normalizeAssetPath( assetPath );
		const entry = byPath.get( key );
		if ( !entry || !entry.url ) return false;
		const url = entry.url;
		if ( pending.has( url ) || failed.has( url ) ) return false;
		const epoch = generation;
		const controller = new AbortController();
		pending.set( url, controller );
		loadBitmap( url, controller.signal ).then(
			bitmap => {
				if ( pending.get( url ) === controller ) pending.delete( url );
				if ( disposed || epoch !== generation ) {
					bitmap.close?.();
					return;
				}
				loadedCount++;
				onLoaded( bitmap, entry );
			},
			() => {
				if ( pending.get( url ) === controller ) pending.delete( url );
				if ( disposed || epoch !== generation ) return;
				failed.add( url );
				failedCount++;
				onFailed?.( entry );
			}
		);
		return true;
	}

	/*
	================
	stats
	================
	*/
	function stats(): AnimeOverrideStats {
		return {
			configuredGroups: groups.size,
			configuredPaths: byPath.size,
			activeUrls,
			pendingCount: pending.size,
			loadedCount,
			failedCount
		};
	}

	/*
	================
	dispose
	================
	*/
	function dispose() {
		if ( disposed ) return;
		disposed = true;
		cancelAll();
	}

	return {
		lookup,
		request,
		cancelAll,
		stats,
		dispose
	};
}
