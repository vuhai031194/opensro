/*
===========================================================================

anime-overrides.ts - Tier-2 HD Anime Texture Override registry & lazy loader

Port-only, not native. Isolated Tier-2 HD texture override owner for Visual
mode "anime" (Makoto Shinkai x Ghibli / Genshin High-Craft Cel), strictly
separated from muc-mai-overrides.ts:
  - Stage 1 keeps ANIME_OVERRIDE_REGISTRY empty (awaiting Stage 2 $2D
    21 HD PNGs after Gate T0 approval) so Anime renders purely through
    Tier-1 real-time GPU stylization with 0 fetches and 0 cross-leak from
    Muc Mai overrides.
  - Lazy-load ONLY when Visual === "anime" (Default and Muc Mai trigger 0
    fetches, 0 decodes, and 0 B VRAM).
  - Canonical-URL deduplication, synchronous request() using Promise chains,
    and AbortController + generation guards for clean cross-mode switching.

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

// Stage 1: empty registry awaiting Stage 2 $2D Gate T0 21 HD Anime PNGs (M01-M11).
export const ANIME_OVERRIDE_REGISTRY: readonly AnimeOverrideEntry[] = Object.freeze( [] );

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
