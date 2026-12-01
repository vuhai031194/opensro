/*
===========================================================================

muc-mai-overrides.ts - Tier-2 HD Stylized Texture Override registry & lazy loader

Port-only, not native. Maps canonical Silkroad /assets/... texture paths
(matching Logs/v6/raw-textures/manifest.json across the 8 hero material
groups M01-M08) to Vite-bundled static URLs under src/ (since vite.config.mjs
sets publicDir: false and proxies /assets to the remote origin).

Strict Muc Mai v6 section 3.1.B invariants:
  - Lazy-load ONLY when Muc Mai is enabled (Default triggers 0 fetches,
    0 decodes, and 0 B VRAM).
  - Synchronous request() using Promise chains (no async/await in frame
    closure) with AbortController + generation guards so toggling back to
    Default cancels in-flight loads and closes late bitmaps cleanly.
  - Loaded bitmaps are uploaded directly by images.ts with bypassStylizer =
    true (rgba8unorm + generateMips, zero Kuwahara / interior-ink re-filtering).

===========================================================================
*/

export type MucMaiOverrideGroup = "M01" | "M02" | "M03" | "M04" | "M05" | "M06" | "M07" | "M08";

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

// Canonical 8-group (M01-M08) Tier-2 HD override registry aligned with
// d:\Project\SilkRoad\Logs\v6\raw-textures\manifest.json (T73).
export const MUC_MAI_OVERRIDE_REGISTRY: readonly MucMaiOverrideEntry[] = Object.freeze( [
	{
		group: "M01",
		slotName: "01-jangan-plaza-stone",
		assetPath: "/assets/images/Map_extracted/tile2d/c_marble_jang_02.texture",
		preserveAlpha: false,
		url: null
	},
	{
		group: "M01",
		slotName: "01-jangan-plaza-stone",
		assetPath: "/assets/images/Map_extracted/tile2d/c_marble_jang_09.texture",
		preserveAlpha: false,
		url: null
	},
	{
		group: "M02",
		slotName: "02-jangan-railing-pillar",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_pondfen.texture",
		preserveAlpha: false,
		url: null
	},
	{
		group: "M02",
		slotName: "02-jangan-railing-pillar",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_pondfen02.texture",
		preserveAlpha: true,
		url: null
	},
	{
		group: "M03",
		slotName: "03-jangan-dragon-relief",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_dragon.texture",
		preserveAlpha: false,
		url: null
	},
	{
		group: "M03",
		slotName: "03-jangan-dragon-relief",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate03.texture",
		preserveAlpha: true,
		url: null
	},
	{
		group: "M04",
		slotName: "04-jangan-roof-wall",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate01.texture",
		preserveAlpha: false,
		url: null
	},
	{
		group: "M04",
		slotName: "04-jangan-roof-wall",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate02.texture",
		preserveAlpha: false,
		url: null
	},
	{
		group: "M05",
		slotName: "05-jangan-lacquer-wood",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_door.texture",
		preserveAlpha: false,
		url: null
	},
	{
		group: "M06",
		slotName: "06-grassland-grass",
		assetPath: "/assets/images/Map_extracted/tile2d/c_grass_hmfld_03.texture",
		preserveAlpha: false,
		url: null
	},
	{
		group: "M07",
		slotName: "07-grassland-dirt",
		assetPath: "/assets/images/Map_extracted/tile2d/c_dust_hmfld_03.texture",
		preserveAlpha: false,
		url: null
	},
	{
		group: "M08",
		slotName: "08-grassland-foliage",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/nature/common/tre_maple01_leaf_green.texture",
		preserveAlpha: true,
		url: null
	},
	{
		group: "M08",
		slotName: "08-grassland-foliage",
		assetPath: "/assets/world/outdoor/object-textures/prim/mtrl/nature/common/tree/tre_bank_leaf.texture",
		preserveAlpha: true,
		url: null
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
	let activeUrls = 0;
	for ( const entry of entries ) {
		const key = normalizeAssetPath( entry.assetPath );
		if ( !key ) continue;
		byPath.set( key, entry );
		groups.add( entry.group );
		if ( entry.url ) activeUrls++;
	}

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

	Starts a lazy load for assetPath if it has a configured static URL and is
	not already pending or failed in the current Muc Mai activation cycle.
	================
	*/
	function request(
		assetPath: string | undefined,
		onLoaded: ( bitmap: ImageBitmap, entry: MucMaiOverrideEntry ) => void
	): boolean {
		if ( disposed || !assetPath ) return false;
		const key = normalizeAssetPath( assetPath );
		const entry = byPath.get( key );
		if ( !entry || !entry.url || pending.has( key ) || failed.has( key ) ) return false;
		const epoch = generation;
		const controller = new AbortController();
		pending.set( key, controller );
		loadBitmap( entry.url, controller.signal ).then(
			bitmap => {
				if ( pending.get( key ) === controller ) pending.delete( key );
				if ( disposed || epoch !== generation ) {
					bitmap.close?.();
					return;
				}
				loadedCount++;
				onLoaded( bitmap, entry );
			},
			() => {
				if ( pending.get( key ) === controller ) pending.delete( key );
				if ( disposed || epoch !== generation ) return;
				failed.add( key );
				failedCount++;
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
