/*
===========================================================================

guide-catalog.ts - the general guide's articles from the native help index

Turns the published help index rows into the guide window's categories and
articles, refusing rows the native guide could not draw. The port adds one
closing line to the controls article (CLOSING_ARTICLE).

===========================================================================
*/
import { guideTokens, type GuideToken } from "./guide-content";

/*
================
GuideArticle
================
*/
export interface GuideArticle {
	readonly id: number;
	readonly title: string;
	readonly tokens: readonly GuideToken[];
	readonly parent: number;
	readonly depth: 0 | 1;
}

// Rows at and above this id are event articles, owned elsewhere.
const FIRST_EVENT_ROW = 50000;
// "Mouse controlling", the first article under Controls.
export const CLOSING_ARTICLE = 3001;
// The port's closing line, published with the native guide art
// (scripts/build/shared/cifResources.mjs PORT_GUIDE_IMAGES).
const CLOSING_IMAGE = "/assets/images/Media_extracted/interface/guide/gd_control.png";

/*
================
articleTokens
================
*/
function articleTokens( id: number, content: string ): readonly GuideToken[] {
	const tokens = guideTokens( content );
	if ( id !== CLOSING_ARTICLE ) return tokens;
	return [
		...tokens,
		{ kind: "break" },
		{ kind: "break" },
		{ kind: "image", path: CLOSING_IMAGE }
	];
}

/*
================
generalGuideArticles
================
*/
export function generalGuideArticles(
	value: unknown,
	text: Readonly<Record<string, unknown>>
): readonly GuideArticle[] {
	const rows = (value as { rows?: unknown; }).rows;
	if ( !Array.isArray( rows ) ) throw Error( "Missing guide index" );
	// LOCAL VSRO PATCH (vsro-local): the modded VSRO guide index breaks the v1.150
	// contract (bad rows, duplicates, orphans, stale counts); keep what is usable.
	const articles: GuideArticle[] = [];
	const ids = new Set<number>();
	for ( const row of rows ) {
		if ( !row.enabled || row.id >= FIRST_EVENT_ROW ) continue;
		if (
			!Number.isSafeInteger( row.id ) || row.id <= 0 || (row.depth !== 0 && row.depth !== 1) ||
			!Number.isSafeInteger( row.parentOrCount ) || typeof text[row.menuKey] !== "string" ||
			(row.depth === 1 && typeof row.englishContent !== "string") || ids.has( row.id )
		) {
			continue;
		}
		ids.add( row.id );
		articles.push( {
			id: row.id,
			parent: row.parentOrCount,
			depth: row.depth,
			title: text[row.menuKey] as string,
			tokens: row.depth === 1 ? articleTokens( row.id, row.englishContent ) : []
		} );
	}
	return articles.filter( a => a.depth === 0 || articles.some( p => p.depth === 0 && p.id === a.parent ) );
}
