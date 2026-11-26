/*
===========================================================================

register-window.ts - the title Register popup and its login-row button

Port-only, not native (server SRO_ACCOUNT_REGISTRATION; state in
register.ts). Drawn from the native login window's own art so it reads
as part of the title: the popup is the login window frame in the login
window's place, with ID, password and confirm rows and its Register and
Cancel buttons on the Connect/Exit row. The frame's third row is the
short server box; the popup draws the password row's full-width box over
it (the same texture, one row down), so all three edits match.

It owns presentation only: what is typed, sent and answered belongs to
register.ts, and ui.ts routes the controls.

===========================================================================
*/
import type { UiControl, UiQuad, UiRect } from "@/engine/contracts/ui";
import { titleText, type FontAtlas } from "@/engine/foundation/rendering/ui-glyphs";
import { buttonAccess, buttonTextColor } from "@/engine/foundation/ui/button-state";
import { titleEditQuads } from "@/engine/foundation/ui/title-edit";
import {
	REGISTER_CANCEL,
	REGISTER_CONFIRM,
	REGISTER_ID,
	REGISTER_OPEN,
	REGISTER_PASSWORD,
	REGISTER_SUBMIT,
	type TitleRegisterView
} from "@/engine/foundation/ui/title-register";
import type { TitleInteraction, TitleNode } from "./internal/title-contract";

// login_window_europe.png: the edit rows are ROW_PITCH apart, and the band
// x 100-255, y 56-83 holds the password row's box on plain black. Drawn
// ROW_PITCH lower it covers the third row's short server box exactly.
const ROW_PITCH = 28;
const BOX_BAND: UiRect = [ 100, 56, 156, 28 ];
// The status line: the window's unused fourth row (GDR_STATIC4, y 116).
const STATUS_ROW: UiRect = [ 36, 113, 216, 18 ];
const ERROR_COLOR: UiQuad["color"] = [ 1, .45, .4, 1 ];
const STATUS_COLOR: UiQuad["color"] = [ 1, 1, 1, 1 ];
const NOTICE_COLOR: UiQuad["color"] = [ .55, 1, .55, 1 ];
const CONFIRM_CAPTION = "Confirm";

/*
================
RegisterWindowFrame

Where the title placed the login window and its button row this frame.
================
*/
export interface RegisterWindowFrame {
	readonly full: UiRect;
	readonly login: UiRect;
	readonly cx: number;
	readonly buttonY: number;
	readonly alpha: number;
	readonly interactive: boolean;
}

/*
================
RegisterOutput
================
*/
export interface RegisterOutput {
	readonly quads: UiQuad[];
	readonly controls: UiControl[];
	readonly paths: string[];
}

/*
================
createDrawing

The quads, controls and texture paths one draw call collects, with the
native title helpers over them.
================
*/
function createDrawing( nodes: Record<string, TitleNode>, font: FontAtlas, input: TitleInteraction, full: UiRect ) {
	const output: RegisterOutput = { quads: [], controls: [], paths: [ font.image ] };

	/*
	================
	image
	================
	*/
	function image( path: string, rect: UiRect, alpha: number, uv: UiRect = [ 0, 0, 1, 1 ] ) {
		output.paths.push( path );
		output.quads.push( { rect, color: [ 1, 1, 1, alpha ], uv, clip: full, texture: path } );
	}

	/*
	================
	label
	================
	*/
	function label( node: TitleNode, value: string, rect: UiRect, alpha: number, color?: UiQuad["color"] ) {
		const c = node.fontColor,
			base: UiQuad["color"] = color ??
				(c ? [ c.r / 255, c.g / 255, c.b / 255, c.a / 255 ] : [ 1, 1, 1, 1 ]);
		output.quads.push(
			...titleText( font, value, rect, full, [ base[0], base[1], base[2], base[3] * alpha ], {
				fontIndex: node.fontIndex,
				hAlign: node.hAlign ?? 0,
				vAlign: node.vAlign
			} )
		);
	}

	/*
	================
	button

	A native title button (its _focus and _press art) with a caption of
	its own; the authored caption key belongs to the login's buttons.
	================
	*/
	function button(
		spec: {
			name: string;
			id: string;
			caption: string;
			rect: UiRect;
			alpha: number;
			inhibited: boolean;
			interactive: boolean;
		}
	) {
		const n = nodes[spec.name];
		if ( !n?.ddj ) return;
		const path = n.ddj.publicPath,
			access = buttonAccess( spec.inhibited, false ),
			disabled = access !== "enabled",
			focused = input.hover === spec.id || input.focus === spec.id,
			pressed = input.pressed === spec.id && !disabled;
		const focusPath = path.replace( /\.png$/, "_focus.png" ), pressPath = path.replace( /\.png$/, "_press.png" );
		output.paths.push( path, focusPath, pressPath );
		image( pressed ? pressPath : !disabled && focused ? focusPath : path, spec.rect, spec.alpha );
		const c = n.fontColor,
			color = buttonTextColor( c ? [ c.r / 255, c.g / 255, c.b / 255, c.a / 255 ] : [ 1, 1, 1, 1 ], access ),
			shift = pressed ? 1 : 0,
			r = spec.rect;
		label( n, spec.caption, [ r[0] + shift, r[1] + shift, r[2], r[3] ], spec.alpha, color );
		if ( spec.interactive ) {
			output.controls.push( { id: spec.id, kind: "button", label: spec.caption, rect: spec.rect, disabled } );
		}
	}

	return { output, image, label, button };
}

/*
================
drawRegisterEntry

The login window's part: the Register button at rect on the Connect/Exit
row, and the created-account line in the window's fourth row.
================
*/
export function drawRegisterEntry(
	nodes: Record<string, TitleNode>,
	font: FontAtlas,
	view: TitleRegisterView,
	input: TitleInteraction,
	frame: RegisterWindowFrame & { readonly rect: UiRect; readonly pending: boolean; }
): RegisterOutput {
	const drawing = createDrawing( nodes, font, input, frame.full );
	drawing.button( {
		name: "GDR_BTN_OK",
		id: REGISTER_OPEN,
		caption: "Register",
		rect: frame.rect,
		alpha: frame.alpha,
		inhibited: frame.pending,
		interactive: frame.interactive
	} );
	const style = nodes.GDR_STATIC4;
	if ( view.notice && style ) {
		const l = frame.login;
		drawing.label(
			style,
			view.notice,
			[ l[0] + STATUS_ROW[0], l[1] + STATUS_ROW[1], STATUS_ROW[2], STATUS_ROW[3] ],
			frame.alpha,
			NOTICE_COLOR
		);
	}
	return drawing.output;
}

/*
================
drawRegisterWindow

The popup in the login window's place: three labelled edits, the status
line, and Register / Cancel on the button row.
================
*/
export function drawRegisterWindow(
	nodes: Record<string, TitleNode>,
	font: FontAtlas,
	catalog: Record<string, string>,
	view: TitleRegisterView,
	input: TitleInteraction,
	frame: RegisterWindowFrame
): RegisterOutput {
	const drawing = createDrawing( nodes, font, input, frame.full ), { output } = drawing;
	const windowNode = nodes.GDR_STA_LOGINWINDOW, idEdit = nodes.GDR_EDIT_ID, passEdit = nodes.GDR_EDIT_PASS;
	if ( !windowNode?.ddj || !idEdit || !passEdit ) return output;
	const l = frame.login, alpha = frame.alpha, art = windowNode.ddj.publicPath;
	const at = ( r: { x: number; y: number; width: number; height: number; }, dy = 0 ): UiRect => [
		l[0] + r.x,
		l[1] + r.y + dy,
		r.width,
		r.height
	];
	drawing.image( art, l, alpha );
	drawing.image( art, [ l[0] + BOX_BAND[0], l[1] + BOX_BAND[1] + ROW_PITCH, BOX_BAND[2], BOX_BAND[3] ], alpha, [
		BOX_BAND[0] / windowNode.rect.width,
		BOX_BAND[1] / windowNode.rect.height,
		BOX_BAND[2] / windowNode.rect.width,
		BOX_BAND[3] / windowNode.rect.height
	] );
	const rows = [
		[ "GDR_STATIC1", catalog.UIO_CTL_ID ?? "ID", idEdit, 0, REGISTER_ID, view.id, "text", "New account ID" ],
		[
			"GDR_STATIC2",
			catalog.UIO_CTL_PASSWORD ?? "PW",
			passEdit,
			0,
			REGISTER_PASSWORD,
			view.password,
			"password",
			"New password"
		],
		[
			"GDR_STATIC3",
			CONFIRM_CAPTION,
			passEdit,
			ROW_PITCH,
			REGISTER_CONFIRM,
			view.confirm,
			"password",
			"Confirm password"
		]
	] as const;
	for ( const [labelName, caption, edit, dy, id, value, kind, accessible] of rows ) {
		const labelNode = nodes[labelName];
		if ( labelNode ) drawing.label( labelNode, caption, at( labelNode.rect ), alpha );
		const rect = at( edit.rect, dy );
		if ( frame.interactive ) {
			output.controls.push( { id, kind, value, label: accessible, rect, disabled: view.pending } );
		}
		output.quads.push(
			...titleEditQuads( font, {
				style: edit,
				rect,
				value,
				kind,
				focused: input.focus === id,
				selection: input.selection,
				now: input.now,
				alpha
			} )
		);
	}
	const style = nodes.GDR_STATIC4;
	if ( view.message && style ) {
		drawing.label(
			style,
			view.message,
			[ l[0] + STATUS_ROW[0], l[1] + STATUS_ROW[1], STATUS_ROW[2], STATUS_ROW[3] ],
			alpha,
			view.error ? ERROR_COLOR : STATUS_COLOR
		);
	}
	const ok = nodes.GDR_BTN_OK, cancel = nodes.GDR_BTN_CANCEL;
	if ( ok ) {
		drawing.button( {
			name: "GDR_BTN_OK",
			id: REGISTER_SUBMIT,
			caption: "Register",
			rect: [ frame.cx - 100, frame.buttonY, ok.rect.width, ok.rect.height ],
			alpha,
			inhibited: view.pending,
			interactive: frame.interactive
		} );
	}
	if ( cancel ) {
		drawing.button( {
			name: "GDR_BTN_CANCEL",
			id: REGISTER_CANCEL,
			caption: "Cancel",
			rect: [ frame.cx + 9, frame.buttonY, cancel.rect.width, cancel.rect.height ],
			alpha,
			inhibited: false,
			interactive: frame.interactive
		} );
	}
	return output;
}
