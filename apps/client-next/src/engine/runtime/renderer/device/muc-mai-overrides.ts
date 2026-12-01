/*
===========================================================================

muc-mai-overrides.ts - Tier-2 HD Stylized Texture Override registry & lazy loader

Port-only, not native. Maps canonical Silkroad /assets/... texture paths
(matching Logs/v6/raw-textures/manifest.json & raw-textures-wave2/manifest-wave2.json
across the 11 hero material groups M01-M11) to Vite-bundled static URLs under src/
(since vite.config.mjs sets publicDir: false and proxies /assets to the remote origin).

Strict Muc Mai v6 section 3.1.B invariants:
  - Lazy-load ONLY when Muc Mai is enabled (Default triggers 0 fetches,
    0 decodes, and 0 B VRAM).
  - Canonical-URL deduplication: multiple assetPaths sharing one static PNG
    URL trigger at most 1 fetch, 1 decode, and 1 shared GPUTexture in images.ts.
  - Synchronous request() using Promise chains (no async/await in frame
    closure) with AbortController + generation guards so toggling back to
    Default cancels in-flight loads and closes late bitmaps cleanly.
  - Loaded bitmaps are uploaded directly by images.ts with bypassStylizer =
    true (rgba8unorm + generateMips, zero Kuwahara / interior-ink re-filtering).

===========================================================================
*/

export type MucMaiOverrideGroup = "M01" | "M02" | "M03" | "M04" | "M05" | "M06" | "M07" | "M08" | "M09" | "M10" | "M11";

export interface MucMaiOverrideEntry {
	readonly group: MucMaiOverrideGroup;
	readonly slotName: string;
	readonly assetPath: string;
	readonly preserveAlpha: boolean;
	// Static Vite asset URL (new URL("./muc-mai-overrides/<file>.png", import.meta.url).href)
	// once the Tier-2 HD texture is authored and placed in src/; null skips network load
	// cleanly and falls back to Tier-1 GPU real-time stylization.
	readonly url: string | null;
}

export interface MucMaiOverrideStats {
	readonly configuredGroups: number;
	readonly configuredPaths: number;
	readonly activeUrls: number;
	readonly pendingCount: number;
	readonly loadedCount: number;
	readonly failedCount: number;
}

export type OverrideBitmapLoader = ( url: string, signal: AbortSignal ) => Promise<ImageBitmap>;

/*
================
normalizeAssetPath
================
*/
export function normalizeAssetPath( assetPath: string ): string {
	const cleaned = assetPath.trim().replaceAll( "\\", "/" ).toLowerCase();
	if ( !cleaned ) return "";
	return cleaned.startsWith( "/" ) ? cleaned : "/" + cleaned;
}

// Shared static Vite URLs for seamless M01/M06/M07 terrain tiles so Jangan
// marble (01, 04, 06, 07, 07_1, 08, 08_1; 05 & 10 intentionally kept raw) and
// Grassland region 0x60a6 grass/dirt variants reuse the exact AD-approved PNGs
// via canonical-URL deduplication without duplicating assets or VRAM.
// M08 foliage is NEVER aliased (locked 1:1 to UV/alpha).
const M01_MARBLE_02_URL = new URL( "./muc-mai-overrides/01-jangan-plaza-stone__c_marble_jang_02.png", import.meta.url )
	.href;
const M01_MARBLE_09_URL = new URL( "./muc-mai-overrides/01-jangan-plaza-stone__c_marble_jang_09.png", import.meta.url )
	.href;
const M06_GRASS_URL = new URL( "./muc-mai-overrides/06-grassland-grass__c_grass_hmfld_03.png", import.meta.url ).href;
const M07_DIRT_URL = new URL( "./muc-mai-overrides/07-grassland-dirt__c_dust_hmfld_03.png", import.meta.url ).href;

// Canonical 11-group (M01-M11) Tier-2 HD override registry aligned with
// d:\Project\SilkRoad\Logs\v6\hd-textures\hd-manifest.json (Wave 1, M01-M08)
// and hd-textures-wave2\hd-manifest-wave2.json (Wave 2, M09-M11), plus
// verified seamless M01 marble & M06/M07 grass/dirt tile2d aliases.
export const MUC_MAI_OVERRIDE_REGISTRY: readonly MucMaiOverrideEntry[] = Object.freeze( [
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
		url: new URL( "./muc-mai-overrides/02-jangan-railing-pillar__cj_jang_pondfen.png", import.meta.url ).href
	},
	{
		group: "M02",
		slotName: "02-jangan-railing-pillar",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_pondfen02.texture",
		preserveAlpha: true,
		url: new URL( "./muc-mai-overrides/02-jangan-railing-pillar__cj_jang_pondfen02.png", import.meta.url ).href
	},
	{
		group: "M03",
		slotName: "03-jangan-dragon-relief",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_dragon.texture",
		preserveAlpha: false,
		url: new URL( "./muc-mai-overrides/03-jangan-dragon-relief__cj_jang_dragon.png", import.meta.url ).href
	},
	{
		group: "M03",
		slotName: "03-jangan-dragon-relief",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate03.texture",
		preserveAlpha: true,
		url: new URL( "./muc-mai-overrides/03-jangan-dragon-relief__cj_jang_gate03.png", import.meta.url ).href
	},
	{
		group: "M04",
		slotName: "04-jangan-roof-wall",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate01.texture",
		preserveAlpha: false,
		url: new URL( "./muc-mai-overrides/04-jangan-roof-wall__cj_jang_gate01.png", import.meta.url ).href
	},
	{
		group: "M04",
		slotName: "04-jangan-roof-wall",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate02.texture",
		preserveAlpha: false,
		url: new URL( "./muc-mai-overrides/04-jangan-roof-wall__cj_jang_gate02.png", import.meta.url ).href
	},
	{
		group: "M05",
		slotName: "05-jangan-lacquer-wood",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_door.texture",
		preserveAlpha: false,
		url: new URL( "./muc-mai-overrides/05-jangan-lacquer-wood__cj_door.png", import.meta.url ).href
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
		url: new URL( "./muc-mai-overrides/08-grassland-foliage__tre_maple01_leaf_green.png", import.meta.url ).href
	},
	{
		group: "M08",
		slotName: "08-grassland-foliage",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/nature/common/tree/tre_bank_leaf.texture",
		preserveAlpha: true,
		url: new URL( "./muc-mai-overrides/08-grassland-foliage__tre_bank_leaf.png", import.meta.url ).href
	},
	{
		group: "M09",
		slotName: "09-jangan-plaza-floor",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate07.texture",
		preserveAlpha: false,
		url: new URL( "./muc-mai-overrides/09-jangan-plaza-floor__cj_jang_gate07.png", import.meta.url ).href
	},
	{
		group: "M09",
		slotName: "09-jangan-plaza-floor",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate06.texture",
		preserveAlpha: false,
		url: new URL( "./muc-mai-overrides/09-jangan-plaza-floor__cj_jang_gate06.png", import.meta.url ).href
	},
	{
		group: "M10",
		slotName: "10-jangan-stairs",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate08.texture",
		preserveAlpha: false,
		url: new URL( "./muc-mai-overrides/10-jangan-stairs__cj_jang_gate08.png", import.meta.url ).href
	},
	{
		group: "M10",
		slotName: "10-jangan-stairs",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_stair.texture",
		preserveAlpha: false,
		url: new URL( "./muc-mai-overrides/10-jangan-stairs__cj_stair.png", import.meta.url ).href
	},
	{
		group: "M11",
		slotName: "11-jangan-city-wall",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_wall01.texture",
		preserveAlpha: false,
		url: new URL( "./muc-mai-overrides/11-jangan-city-wall__cj_wall01.png", import.meta.url ).href
	},
	{
		group: "M11",
		slotName: "11-jangan-city-wall",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_wall02.texture",
		preserveAlpha: false,
		url: new URL( "./muc-mai-overrides/11-jangan-city-wall__cj_wall02.png", import.meta.url ).href
	},
	{
		group: "M11",
		slotName: "11-jangan-city-wall",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_wall03.texture",
		preserveAlpha: false,
		url: new URL( "./muc-mai-overrides/11-jangan-city-wall__cj_wall03.png", import.meta.url ).href
	},
	{
		group: "M11",
		slotName: "11-jangan-city-wall",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_wall05.texture",
		preserveAlpha: false,
		url: new URL( "./muc-mai-overrides/11-jangan-city-wall__cj_wall05.png", import.meta.url ).href
	}
] );

/*
================
fetchOverrideBitmap

Default browser loader: fetches a static Vite PNG URL and decodes it to an
ImageBitmap without async/await in the frame closure.
================
*/
function fetchOverrideBitmap( url: string, signal: AbortSignal ): Promise<ImageBitmap> {
	return fetch( url, { credentials: "omit", signal } )
		.then( response => {
			if ( !response.ok ) throw Error( `Muc Mai override fetch failed (${response.status}): ${url}` );
			return response.blob();
		} )
		.then( blob => createImageBitmap( blob ) );
}

/*
================
createMucMaiOverrides

Owns lookup and lazy asynchronous loading of Tier-2 HD override bitmaps.
Zero network or decode activity occurs until request() is invoked under
Muc Mai visual mode.
================
*/
export function createMucMaiOverrides(
	entries: readonly MucMaiOverrideEntry[] = MUC_MAI_OVERRIDE_REGISTRY,
	loadBitmap: OverrideBitmapLoader = fetchOverrideBitmap
) {
	const byPath = new Map<string, MucMaiOverrideEntry>();
	const groups = new Set<MucMaiOverrideGroup>();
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
	function lookup( assetPath: string | undefined ): MucMaiOverrideEntry | undefined {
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

	Starts a lazy load for assetPath's canonical static URL if it is not already
	pending or failed in the current Muc Mai activation cycle. Multiple paths
	aliased to the same canonical URL trigger at most one fetch/decode.
	================
	*/
	function request(
		assetPath: string | undefined,
		onLoaded: ( bitmap: ImageBitmap, entry: MucMaiOverrideEntry ) => void,
		onFailed?: ( entry: MucMaiOverrideEntry ) => void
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
	function stats(): MucMaiOverrideStats {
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
