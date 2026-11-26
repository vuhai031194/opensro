/*
===========================================================================

title-edit.ts - one title edit's text, selection band and caret

The login window's account and password edits and the port-only Register
popup's three edits (runtime/ui/title/register-window.ts) draw one way:
the value (masked for a password) in the edit's authored font and
alignment, clipped to its client area, with the selection band and the
blinking caret while it has focus. Shared so the two windows cannot
drift apart.

===========================================================================
*/
import type { UiQuad, UiRect } from "@/engine/contracts/ui";
import { titleText, type FontAtlas } from "@/engine/foundation/rendering/ui-glyphs";

// A password draws at most this many mask characters.
const MAX_MASK_CHARS = 24;
// The caret shows for one half of each period.
const CARET_BLINK_MS = 500;
// The native edit's line is the font's record height plus this.
const LINE_PADDING = 5;
const SELECTION_COLOR = [ .2, .4, .8, .6 ] as const;

/*
================
TitleEditStyle

What an edit takes from its authored layout node: font, alignment and
the client inset (the title layout's TitleNode carries all of it).
================
*/
export interface TitleEditStyle {
	readonly fontIndex?: number;
	readonly hAlign?: number;
	readonly vAlign?: number;
	readonly clientRect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number; };
}

/*
================
TitleEdit

One edit to draw: its style, the screen rectangle, the value and how it
shows, and the frame's focus state.
================
*/
export interface TitleEdit {
	readonly style: TitleEditStyle;
	readonly rect: UiRect;
	readonly value: string;
	readonly kind: "text" | "password";
	readonly focused: boolean;
	readonly selection?: readonly number[];
	readonly now: number;
	readonly alpha: number;
}

/*
================
titleEditQuads

The selection band and caret (when focused) under the value's glyphs.
================
*/
export function titleEditQuads( font: FontAtlas, edit: TitleEdit ): UiQuad[] {
	const { style, rect, alpha } = edit,
		c = style.clientRect,
		display = edit.kind === "password" ? "*".repeat( Math.min( edit.value.length, MAX_MASK_CHARS ) ) : edit.value;
	const area: UiRect = c ?
		[
			rect[0] + c.x,
			rect[1] + c.y,
			Math.max( 0, rect[2] - c.x - c.width ),
			Math.max( 0, rect[3] - c.y - c.height )
		] :
		rect;
	const quads: UiQuad[] = [];
	if ( edit.focused ) {
		const face = font.fonts[String( style.fontIndex ?? 0 )]!,
			width = ( s: string ) =>
				Array.from( s ).reduce(
					( sum, ch ) => sum + (face.glyphs[String( ch.codePointAt( 0 ) )] ?? face.glyphs["63"])!.advanceX,
					0
				);
		const line = face.recordHeight + LINE_PADDING,
			start = Math.min( display.length, edit.selection?.[0] ?? display.length ),
			end = Math.min( display.length, edit.selection?.[1] ?? start );
		const x = area[0] +
				(style.hAlign === 1 ? Math.floor( (area[2] - width( display )) / 2 ) : 0) +
				width( display.slice( 0, start ) ),
			y = area[1] + Math.floor( (area[3] - line) / 2 );
		if ( end > start ) {
			quads.push( {
				rect: [ x, y, width( display.slice( start, end ) ), line ],
				uv: [ 0, 0, 1, 1 ],
				clip: area,
				texture: "",
				color: [ SELECTION_COLOR[0], SELECTION_COLOR[1], SELECTION_COLOR[2], SELECTION_COLOR[3] * alpha ]
			} );
		}
		if ( Math.floor( edit.now / CARET_BLINK_MS ) % 2 === 0 ) {
			quads.push( {
				rect: [ x, y, 1, line ],
				uv: [ 0, 0, 1, 1 ],
				clip: area,
				texture: "",
				color: [ 1, 1, 1, alpha ]
			} );
		}
	}
	quads.push(
		...titleText( font, display, area, area, [ 1, 1, 1, alpha ], {
			fontIndex: style.fontIndex,
			hAlign: style.hAlign ?? 0,
			vAlign: style.vAlign,
			overflow: "clip"
		} )
	);
	return quads;
}
