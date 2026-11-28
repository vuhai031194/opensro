/*
===========================================================================

gacha-pool-panel.ts - the Magic Pang window's long prize list controls

LOCAL VSRO PATCH, port-only (server SRO_GACHA_ALL_SEALS). The native
window draws twelve prize slots. With a longer list published, this panel
under the window steps the category, degree and seal, and two arrows at the
layout's page spinner (GDR_GHACHA_SPIN_PAGE) turn the pages. It draws only:
the worker owns the filter (gameplay/inventory/gacha/gacha.ts).

===========================================================================
*/
import type { UiQuad, UiRect } from "@/engine/contracts/ui";
import type { GachaPrizeRow } from "@/engine/contracts/item-process";
import { GACHA_GROUP_LABELS, GACHA_SEAL_LABELS } from "@/engine/foundation/gameplay/gacha-catalog";
import type { GachaFilterAxis, GachaPoolPage } from "@/engine/foundation/gameplay/gacha-catalog";
import type { UiAuthoredFrame } from "../frame/frame-contract";

// The panel's height under the window; the window centres with it.
export const GACHA_POOL_PANEL_HEIGHT = 74;
// The panel spans the prize side of the window (GDR_GHACHA_FRAME).
const PANEL_LEFT = 18;
const PANEL_WIDTH = 455;
const PANEL_MARGIN = 10;
const ROW_TOP = 8;
const ROW_PITCH = 33;
const BUTTON_WIDTH = 30;
const BUTTON_HEIGHT = 25;
// The gap between the degree stepper and the seal stepper.
const COLUMN_GAP = 6;
const ARROW_SIZE = 16;
const IFCOMMON = "/assets/images/Media_extracted/interface/ifcommon/";
const FILL: UiQuad["color"] = [ .02, .03, .025, .94 ];
const EDGE: UiQuad["color"] = [ .55, .45, .24, .85 ];

export interface GachaPoolPaint {
	button(
		frame: UiAuthoredFrame,
		spec: { id: string; value: string; x: number; y: number; width: number; disabled?: boolean; }
	): void;
	rect( frame: UiAuthoredFrame, spec: { r: UiRect; color: UiQuad["color"]; } ): void;
	image( frame: UiAuthoredFrame, spec: { r: UiRect; path: string; } ): void;
}

export interface GachaPoolView {
	readonly pool: GachaPoolPage;
	readonly rows: readonly GachaPrizeRow[];
	readonly busy: boolean;
	// The window's origin and height, and the layout's page spinner rect.
	readonly x: number;
	readonly y: number;
	readonly height: number;
	readonly spinner: UiRect;
}

/*
================
gachaFilterControl

The filter command a control id names, or null.
================
*/
export function gachaFilterControl( id: string ): { axis: GachaFilterAxis; step: 1 | -1; } | null {
	const match = /^gacha-filter:(group|degree|seal|page):(prev|next)$/.exec( id );
	return match ? { axis: match[1] as GachaFilterAxis, step: match[2] === "next" ? 1 : -1 } : null;
}

/*
================
degreeCaption

"Degree 3 (Lv 16)": the lowest level the page's items ask for. European
armor asks it of a mastery (requirement types 513 and up), not of the
character, and counts the same.
================
*/
function degreeCaption( view: GachaPoolView ): string {
	const degree = view.pool.filter.degree;
	if ( !degree ) return "No degree";
	const levels = view.rows.flatMap( row => {
		const level = row.item?.tooltip?.fields.requiredLevel;
		return level ? [ level ] : [];
	} );
	return levels.length ? `Degree ${degree} (Lv ${Math.min( ...levels )})` : `Degree ${degree}`;
}

/*
================
drawGachaPool
================
*/
export function drawGachaPool( frame: UiAuthoredFrame, paint: GachaPoolPaint, view: GachaPoolView ): void {
	const { pool, busy } = view;
	const text = ( value: string, r: UiRect ) =>
		frame.quads.push(
			...frame.text.quads( value, r, r, frame.white, { hAlign: 1, vAlign: 1, overflow: "ellipsis" } )
		);
	const panel: UiRect = [ view.x + PANEL_LEFT, view.y + view.height, PANEL_WIDTH, GACHA_POOL_PANEL_HEIGHT ];
	frame.blocks.push( panel );
	paint.rect( frame, { r: panel, color: FILL } );
	for (
		const line of [
			[ panel[0], panel[1], panel[2], 1 ],
			[ panel[0], panel[1] + panel[3] - 1, panel[2], 1 ],
			[ panel[0], panel[1], 1, panel[3] ],
			[ panel[0] + panel[2] - 1, panel[1], 1, panel[3] ]
		] as UiRect[]
	) paint.rect( frame, { r: line, color: EDGE } );
	// A stepper: the previous arrow, the value and the next arrow.
	const stepper = ( axis: GachaFilterAxis, caption: string, values: number, x: number, y: number, width: number ) => {
		for ( const [side, left] of [ [ "prev", x ], [ "next", x + width - BUTTON_WIDTH ] ] as const ) {
			const disabled = busy || values < 2, art = side === "prev" ? "left" : "right";
			paint.button( frame, {
				id: `gacha-filter:${axis}:${side}`,
				value: "",
				x: left,
				y,
				width: BUTTON_WIDTH,
				disabled
			} );
			paint.image( frame, {
				r: [
					left + (BUTTON_WIDTH - ARROW_SIZE) / 2,
					y + Math.floor( (BUTTON_HEIGHT - ARROW_SIZE) / 2 ),
					ARROW_SIZE,
					ARROW_SIZE
				],
				path: IFCOMMON + `com_${art}_arrow${disabled ? "_disable" : ""}.png`
			} );
		}
		text( caption, [ x + BUTTON_WIDTH, y, width - 2 * BUTTON_WIDTH, BUTTON_HEIGHT ] );
	};
	const left = panel[0] + PANEL_MARGIN, full = panel[2] - 2 * PANEL_MARGIN, top = panel[1] + ROW_TOP;
	const half = Math.floor( (full - COLUMN_GAP) / 2 ), second = top + ROW_PITCH;
	stepper( "group", GACHA_GROUP_LABELS[pool.filter.group] ?? "", pool.groups.length, left, top, full );
	stepper( "degree", degreeCaption( view ), pool.degrees.length, left, second, half );
	stepper(
		"seal",
		GACHA_SEAL_LABELS[pool.filter.seal] ?? "",
		pool.seals.length,
		left + full - half,
		second,
		half
	);
	if ( pool.pages < 2 ) return;
	const [sx, sy, sw, sh] = view.spinner;
	for (
		const [side, x, end] of [
			[ "prev", sx, pool.filter.page === 0 ],
			[ "next", sx + sw - ARROW_SIZE, pool.filter.page + 1 >= pool.pages ]
		] as const
	) {
		const disabled = busy || end, r: UiRect = [ x, sy, ARROW_SIZE, sh ];
		paint.image( frame, {
			r,
			path: IFCOMMON + `com_${side === "prev" ? "left" : "right"}_arrow${disabled ? "_disable" : ""}.png`
		} );
		frame.controls.push( {
			id: `gacha-filter:page:${side}`,
			label: side === "prev" ? "Previous page" : "Next page",
			kind: "button",
			rect: r,
			disabled
		} );
	}
	text( `${pool.filter.page + 1}/${pool.pages}`, [ sx + ARROW_SIZE, sy, sw - 2 * ARROW_SIZE, sh ] );
}
