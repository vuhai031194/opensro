/*
===========================================================================

register-window.ts - the title Register popup and the login window beside it

Port-only, not native (server SRO_ACCOUNT_REGISTRATION; state in
register.ts). While registration is on, the login window and the Register
popup share one panel: wider and deeper than the native window, with a
message area under the three rows, and drawn larger on a screen with room
for it. Both swap in the same place, so they keep one size and position.

The panel is drawn from the native login window art so it reads as part of
the title: its corners and edges are cut from login_window_europe.png and
repeated to the panel's size, and each edit's box is the art's password
box, widened between its end caps. Off, the native login window draws
unchanged (title.ts).

It owns presentation only: what is typed, sent and answered belongs to
register.ts, and ui.ts routes the controls.

===========================================================================
*/
import type { UiControl, UiQuad, UiRect } from "@/engine/contracts/ui";
import { titleText, titleTextBox, type FontAtlas } from "@/engine/foundation/rendering/ui-glyphs";
import { buttonAccess, buttonTextColor } from "@/engine/foundation/ui/button-state";
import { zoomUiGroup } from "@/engine/foundation/ui/layout";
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

// The panel in native units, before the zoom: the native 288 x 140 window
// widened for longer edits and deepened by a message area.
const PANEL_WIDTH = 340;
const PANEL_HEIGHT = 172;
// The button row sits this far under the panel (the native 10) and is the
// native button's height.
const BUTTON_GAP = 10;
const BUTTON_HEIGHT = 41;
const GROUP_HEIGHT = PANEL_HEIGHT + BUTTON_GAP + BUTTON_HEIGHT;
// The edits: the native x and rows, wider. The server row keeps the native
// list button 7 past its box and 6 past the edits' end.
const EDIT_X = 110;
const EDIT_WIDTH = 186;
const EDIT_HEIGHT = 20;
const ROW_Y = [ 32, 60, 88 ] as const;
const LIST_BUTTON: UiRect = [ EDIT_X + EDIT_WIDTH - 42, 86, 48, 24 ];
const SERVER_WIDTH = LIST_BUTTON[0] - 7 - EDIT_X;
// Two lines of the label font, centred, clipped to the area.
const MESSAGE_AREA: UiRect = [ 22, 116, PANEL_WIDTH - 44, 40 ];
// The logo keeps the native 8 px over the panel.
const LOGO_GAP = 8;
// The largest zoom whose panel, button row and logo fit the playfield.
const ZOOMS = [ 1.6, 1.3, 1 ] as const;
// Connect / Register / Exit on the login row; Register / Cancel on the
// popup's, at the native two-button spacing.
const LOGIN_ROW = { connect: -146, register: -46, exit: 54 } as const;
const POPUP_ROW = { register: -100, cancel: 9 } as const;

// login_window_europe.png, 288 x 140: corners and edges never touch its
// edit boxes (x 106-247, y 31-109). Its top arcs reach y 44, the side
// edges are 13 wide, the bottom edge starts at y 126, and inside is black.
const ART_WIDTH = 288;
const ART_HEIGHT = 140;
const ART_INNER = 13;
// The password row's box with its black margin, cut into end caps and a
// middle that repeats: the box is x 106-247 for the edit at x 110 w 135.
const BOX_LEFT: UiRect = [ 100, 56, 12, 28 ];
const BOX_MIDDLE: UiRect = [ 112, 56, 128, 28 ];
const BOX_RIGHT: UiRect = [ 240, 56, 16, 28 ];

const ERROR_COLOR: UiQuad["color"] = [ 1, .45, .4, 1 ];
const STATUS_COLOR: UiQuad["color"] = [ 1, 1, 1, 1 ];
const NOTICE_COLOR: UiQuad["color"] = [ .55, 1, .55, 1 ];
const CONFIRM_CAPTION = "Confirm";

/*
================
RegisterPanelPlacement

Where the shared panel goes this frame: its top edge (native units start
there) and its zoom about the top centre.
================
*/
export interface RegisterPanelPlacement {
	readonly top: number;
	readonly zoom: number;
}

/*
================
registerPanelPlacement

The largest zoom whose panel, button row and the logo over it fit the
playfield, and the panel's top: the native anchor (cy + 6) when the group
fits under it, else raised until it does.
================
*/
export function registerPanelPlacement(
	screen: { readonly w: number; readonly cy: number; readonly top: number; readonly bottom: number; },
	logoHeight: number
): RegisterPanelPlacement {
	const high = screen.top + 8, low = screen.bottom - 8, room = low - high;
	const zoom =
		ZOOMS.find( z => PANEL_WIDTH * z <= screen.w - 16 && logoHeight + LOGO_GAP + GROUP_HEIGHT * z <= room ) ?? 1;
	return { zoom, top: Math.round( Math.max( high, Math.min( screen.cy + 6, low - GROUP_HEIGHT * zoom ) ) ) };
}

/*
================
RegisterWindowFrame

Where the title placed the panel this frame.
================
*/
export interface RegisterWindowFrame extends RegisterPanelPlacement {
	readonly full: UiRect;
	readonly cx: number;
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
native title helpers over them. Rects are in native units from the panel's
top-left corner; zoomed scales them about the panel's top centre.
================
*/
function createDrawing(
	nodes: Record<string, TitleNode>,
	font: FontAtlas,
	input: TitleInteraction,
	frame: RegisterWindowFrame
) {
	const output: RegisterOutput = { quads: [], controls: [], paths: [ font.image ] };
	const full = frame.full, x0 = frame.cx - PANEL_WIDTH / 2, y0 = frame.top;

	/*
	================
	at

	A panel rect on the screen, before the zoom.
	================
	*/
	function at( r: UiRect ): UiRect {
		return [ x0 + r[0], y0 + r[1], r[2], r[3] ];
	}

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
	tile

	The art's src rect repeated over dst, the last copy cut short: an
	edge keeps its texels' size at any panel size.
	================
	*/
	function tile( art: string, src: UiRect, dst: UiRect, alpha: number ) {
		for ( let dy = 0; dy < dst[3]; dy += src[3] ) {
			for ( let dx = 0; dx < dst[2]; dx += src[2] ) {
				const w = Math.min( src[2], dst[2] - dx ), h = Math.min( src[3], dst[3] - dy );
				image( art, [ dst[0] + dx, dst[1] + dy, w, h ], alpha, [
					src[0] / ART_WIDTH,
					src[1] / ART_HEIGHT,
					w / ART_WIDTH,
					h / ART_HEIGHT
				] );
			}
		}
	}

	/*
	================
	panel

	The login window art at the panel's size: black inside, then its
	corners, top arcs and edges.
	================
	*/
	function panel( art: string, alpha: number ) {
		const [x, y, w, h] = at( [ 0, 0, PANEL_WIDTH, PANEL_HEIGHT ] );
		output.quads.push( {
			rect: [ x + ART_INNER, y + ART_INNER, w - 2 * ART_INNER, h - 2 * ART_INNER ],
			color: [ 0, 0, 0, alpha ],
			uv: [ 0, 0, 1, 1 ],
			clip: full,
			texture: ""
		} );
		const right = x + w, bottom = y + h;
		tile( art, [ 0, 0, 64, 30 ], [ x, y, 64, 30 ], alpha );
		tile( art, [ 64, 0, 160, 30 ], [ x + 64, y, w - 128, 30 ], alpha );
		tile( art, [ 224, 0, 64, 30 ], [ right - 64, y, 64, 30 ], alpha );
		tile( art, [ 0, 30, 64, 14 ], [ x, y + 30, 64, 14 ], alpha );
		tile( art, [ 250, 30, 38, 14 ], [ right - 38, y + 30, 38, 14 ], alpha );
		tile( art, [ 0, 44, 20, 82 ], [ x, y + 44, 20, h - 58 ], alpha );
		tile( art, [ 268, 44, 20, 82 ], [ right - 20, y + 44, 20, h - 58 ], alpha );
		tile( art, [ 0, 126, 64, 14 ], [ x, bottom - 14, 64, 14 ], alpha );
		tile( art, [ 64, 126, 160, 14 ], [ x + 64, bottom - 14, w - 128, 14 ], alpha );
		tile( art, [ 224, 126, 64, 14 ], [ right - 64, bottom - 14, 64, 14 ], alpha );
	}

	/*
	================
	box

	The art's edit box around an edit rect (on the screen): 4 px out on the
	left, 2 on the right, as the native boxes sit.
	================
	*/
	function box( art: string, edit: UiRect, alpha: number ) {
		const [x, y, w] = edit;
		tile( art, BOX_LEFT, [ x - 10, y - 4, BOX_LEFT[2], BOX_LEFT[3] ], alpha );
		tile( art, BOX_MIDDLE, [ x + 2, y - 4, w - 7, BOX_MIDDLE[3] ], alpha );
		tile( art, BOX_RIGHT, [ x + w - 5, y - 4, BOX_RIGHT[2], BOX_RIGHT[3] ], alpha );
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
	message

	A status line in the message area: wrapped, each line centred, the block
	centred in the area, clipped to it so it never reaches the frame.
	================
	*/
	function message( style: TitleNode, value: string, alpha: number, color: UiQuad["color"] ) {
		if ( !value ) return;
		const area = at( MESSAGE_AREA ),
			lineHeight = (font.fonts[String( style.fontIndex ?? 0 )]?.recordHeight ?? 12) + 5,
			tint: UiQuad["color"] = [ color[0], color[1], color[2], color[3] * alpha ],
			text = ( rect: UiRect ) =>
				titleTextBox( font, value, rect, area, tint, { fontIndex: style.fontIndex, hAlign: 1 } );
		const lines = text( area ).length,
			// The last line's box is lineHeight; its glyphs end 5 px sooner.
			height = Math.min( area[3], lines * lineHeight - 5 );
		output.quads.push( ...text( [ area[0], area[1] + Math.floor( (area[3] - height) / 2 ), area[2], area[3] ] ) );
	}

	/*
	================
	edit

	One labelled row: its caption, box and edit, and the edit's control.
	================
	*/
	function edit(
		art: string,
		spec: {
			labelNode: TitleNode | undefined;
			caption: string;
			style: TitleNode;
			row: number;
			id: string;
			value: string;
			kind: "text" | "password";
			accessible: string;
			disabled: boolean;
			alpha: number;
		}
	) {
		const rect = at( [ EDIT_X, ROW_Y[spec.row]!, EDIT_WIDTH, EDIT_HEIGHT ] );
		if ( spec.labelNode ) {
			const r = spec.labelNode.rect;
			label( spec.labelNode, spec.caption, at( [ r.x, r.y, r.width, r.height ] ), spec.alpha );
		}
		box( art, rect, spec.alpha );
		if ( frame.interactive ) {
			output.controls.push( {
				id: spec.id,
				kind: spec.kind,
				value: spec.value,
				label: spec.accessible,
				rect,
				disabled: spec.disabled
			} );
		}
		output.quads.push(
			...titleEditQuads( font, {
				style: spec.style,
				rect,
				value: spec.value,
				kind: spec.kind,
				focused: input.focus === spec.id,
				selection: input.selection,
				now: input.now,
				alpha: spec.alpha
			} )
		);
	}

	/*
	================
	button

	A native title button (its _focus and _press art) with a caption of
	its own, at a screen rect.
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
			accessible?: string;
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
		if ( spec.caption ) label( n, spec.caption, [ r[0] + shift, r[1] + shift, r[2], r[3] ], spec.alpha, color );
		if ( spec.interactive ) {
			output.controls.push( {
				id: spec.id,
				kind: "button",
				label: spec.accessible ?? spec.caption,
				rect: spec.rect,
				disabled
			} );
		}
	}

	/*
	================
	rowButton

	A button on the row under the panel, x from the panel's centre.
	================
	*/
	function rowButton( name: string, dx: number ): UiRect {
		const n = nodes[name];
		return [ frame.cx + dx, y0 + PANEL_HEIGHT + BUTTON_GAP, n?.rect.width ?? 91, n?.rect.height ?? BUTTON_HEIGHT ];
	}

	/*
	================
	zoomed

	The zoom about the panel's top centre, applied to everything drawn.
	================
	*/
	function zoomed(): RegisterOutput {
		zoomUiGroup( output.quads, output.controls, 0, 0, [ frame.cx, y0 ], frame.zoom, full );
		return output;
	}

	return { output, at, image, tile, panel, box, label, message, edit, button, rowButton, zoomed };
}

/*
================
drawRegisterLogin

The login window in the shared panel: the ID and password rows, the server
row, the account-created line in the message area, and Connect / Register /
Exit on the button row. Its controls are the native login window's.
================
*/
export function drawRegisterLogin(
	nodes: Record<string, TitleNode>,
	font: FontAtlas,
	catalog: Record<string, string>,
	view: TitleRegisterView,
	input: TitleInteraction,
	frame: RegisterWindowFrame & {
		readonly account: string;
		readonly password: string;
		readonly server: string;
		readonly pending: boolean;
	}
): RegisterOutput {
	const drawing = createDrawing( nodes, font, input, frame ), { output, at } = drawing;
	const windowNode = nodes.GDR_STA_LOGINWINDOW, idEdit = nodes.GDR_EDIT_ID, passEdit = nodes.GDR_EDIT_PASS;
	if ( !windowNode?.ddj || !idEdit || !passEdit ) return output;
	const art = windowNode.ddj.publicPath, alpha = frame.alpha, locked = input.credentialsLocked === true;
	drawing.panel( art, alpha );
	const caption = ( node: TitleNode | undefined ) => node?.text ? catalog[node.text] ?? node.text : "";
	drawing.edit( art, {
		labelNode: nodes.GDR_STATIC1,
		caption: caption( nodes.GDR_STATIC1 ),
		style: idEdit,
		row: 0,
		id: "account",
		value: frame.account,
		kind: "text",
		accessible: "Account",
		disabled: locked,
		alpha
	} );
	drawing.edit( art, {
		labelNode: nodes.GDR_STATIC2,
		caption: caption( nodes.GDR_STATIC2 ),
		style: passEdit,
		row: 1,
		id: "password",
		value: frame.password,
		kind: "password",
		accessible: "Password",
		disabled: locked,
		alpha
	} );
	// The server row: its caption, the short box with the server's name,
	// and the list button. Only a login attempt locks the choice (title.ts).
	const serverLabel = nodes.GDR_STATIC3;
	if ( serverLabel ) {
		const r = serverLabel.rect;
		drawing.label( serverLabel, caption( serverLabel ), at( [ r.x, r.y, r.width, r.height ] ), alpha );
	}
	const serverRect = at( [ EDIT_X, ROW_Y[2], SERVER_WIDTH, EDIT_HEIGHT ] );
	drawing.box( art, serverRect, alpha );
	const serverName = nodes.GDR_STA_SERVER;
	if ( serverName && frame.server ) drawing.label( serverName, frame.server, serverRect, alpha );
	drawing.button( {
		name: "GDR_BTN_SERVER",
		id: "native:servers",
		caption: caption( nodes.GDR_BTN_SERVER ),
		accessible: caption( nodes.GDR_BTN_SERVER ) || "Select server",
		rect: at( LIST_BUTTON ),
		alpha,
		inhibited: locked,
		interactive: frame.interactive
	} );
	const style = nodes.GDR_STATIC4 ?? nodes.GDR_STATIC1;
	if ( style ) drawing.message( style, view.notice, alpha, NOTICE_COLOR );
	for (
		const [name, id, dx, text] of [
			[ "GDR_BTN_OK", "login", LOGIN_ROW.connect, caption( nodes.GDR_BTN_OK ) ],
			[ "GDR_BTN_OK", REGISTER_OPEN, LOGIN_ROW.register, "Register" ],
			[ "GDR_BTN_CANCEL", "logout", LOGIN_ROW.exit, caption( nodes.GDR_BTN_CANCEL ) ]
		] as const
	) {
		drawing.button( {
			name,
			id,
			caption: text,
			rect: drawing.rowButton( name, dx ),
			alpha,
			inhibited: frame.pending,
			interactive: frame.interactive
		} );
	}
	return drawing.zoomed();
}

/*
================
drawRegisterWindow

The popup in the same panel: three labelled edits, the status line in the
message area, and Register / Cancel on the button row.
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
	const drawing = createDrawing( nodes, font, input, frame ), { output } = drawing;
	const windowNode = nodes.GDR_STA_LOGINWINDOW, idEdit = nodes.GDR_EDIT_ID, passEdit = nodes.GDR_EDIT_PASS;
	if ( !windowNode?.ddj || !idEdit || !passEdit ) return output;
	const art = windowNode.ddj.publicPath, alpha = frame.alpha;
	drawing.panel( art, alpha );
	const rows = [
		[ "GDR_STATIC1", catalog.UIO_CTL_ID ?? "ID", idEdit, REGISTER_ID, view.id, "text", "New account ID" ],
		[
			"GDR_STATIC2",
			catalog.UIO_CTL_PASSWORD ?? "PW",
			passEdit,
			REGISTER_PASSWORD,
			view.password,
			"password",
			"New password"
		],
		[
			"GDR_STATIC3",
			CONFIRM_CAPTION,
			passEdit,
			REGISTER_CONFIRM,
			view.confirm,
			"password",
			"Confirm password"
		]
	] as const;
	rows.forEach( ( [labelName, caption, style, id, value, kind, accessible], row ) => {
		drawing.edit( art, {
			labelNode: nodes[labelName],
			caption,
			style,
			row,
			id,
			value,
			kind,
			accessible,
			disabled: view.pending,
			alpha
		} );
	} );
	const style = nodes.GDR_STATIC4 ?? nodes.GDR_STATIC1;
	if ( style ) drawing.message( style, view.message, alpha, view.error ? ERROR_COLOR : STATUS_COLOR );
	drawing.button( {
		name: "GDR_BTN_OK",
		id: REGISTER_SUBMIT,
		caption: "Register",
		rect: drawing.rowButton( "GDR_BTN_OK", POPUP_ROW.register ),
		alpha,
		inhibited: view.pending,
		interactive: frame.interactive
	} );
	drawing.button( {
		name: "GDR_BTN_CANCEL",
		id: REGISTER_CANCEL,
		caption: "Cancel",
		rect: drawing.rowButton( "GDR_BTN_CANCEL", POPUP_ROW.cancel ),
		alpha,
		inhibited: false,
		interactive: frame.interactive
	} );
	return drawing.zoomed();
}
