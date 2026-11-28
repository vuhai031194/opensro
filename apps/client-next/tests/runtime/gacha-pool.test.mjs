/*
===========================================================================

gacha-pool.test.mjs - the long Magic Pang prize list and its filter

LOCAL VSRO PATCH, port-only (server SRO_GACHA_ALL_SEALS): the published
list pages and filters in gacha-catalog.ts, the worker's gacha.ts rolls
only a prize of the shown page, and gacha-pool-panel.ts names its arrows.

===========================================================================
*/
import "../helpers/native-source-loader.mjs";
import { uiFixture } from "../helpers/ui-fixture.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const catalog = await import( "../../src/engine/foundation/gameplay/gacha-catalog.ts" );
const { createGacha } = await import(
	"../../src/engine/runtime/simulation/worker/session/world/gameplay/inventory/gacha/gacha.ts"
);
const { gachaFilterControl } = await import( "../../src/engine/runtime/ui/hud/gacha-pool-panel.ts" );

/** @type {any} */
const TICKET = { slot: 20, quantity: 1, typeFlags: 0xf6c };
const NPC_OPENED = Uint8Array.of( 1, 0, 0, 1, 0 );

// Weapons of degrees 1 and 3 (Sun), fourteen degree-3 Sun armors and one
// unsealed prize.
function list() {
	const row = ( entry, group, degree, seal ) => ({ entry, refObjId: 1000 + entry, quantity: 1, group, degree, seal });
	return [
		row( 1, 1, 1, 1 ),
		row( 3, 1, 3, 1 ),
		row( 153, 1, 3, 3 ),
		...Array.from( { length: 14 }, ( _, i ) => row( 500 + i, 3, 3, 3 ) ),
		row( 100007, 0, 0, 0 )
	];
}

test("An absent list is the native window; a malformed one is refused", () => {
	assert.deepEqual( catalog.decodeGachaPrizes( undefined ), [] );
	assert.equal( catalog.decodeGachaPrizes( list() ).length, 18 );
	const [first] = list();
	assert.equal( catalog.decodeGachaPrizes( [ { ...first, seal: 8 } ] ).length, 1, "the SET B seal" );
	for (
		const bad of [ {}, [ first, first ], [ { ...first, entry: 0 } ], [ { ...first, group: 9 } ], [ {
			...first,
			seal: 9
		} ] ]
	) assert.throws( () => catalog.decodeGachaPrizes( bad ) );
});

test("A page narrows by group, degree and seal, and never shows empty", () => {
	let view = catalog.gachaPoolPage( list(), catalog.GACHA_FIRST_FILTER );
	assert.deepEqual( view.filter, { group: 1, degree: 1, seal: 1, page: 0 } );
	// The unsealed group sorts last.
	assert.deepEqual( view.groups, [ 1, 3, 0 ] );
	assert.deepEqual( view.rows.map( row => row.entry ), [ 1 ] );
	view = catalog.gachaPoolPage( list(), catalog.gachaFilterStep( view, "degree", 1 ) );
	view = catalog.gachaPoolPage( list(), catalog.gachaFilterStep( view, "seal", -1 ) );
	assert.deepEqual( view.rows.map( row => row.entry ), [ 153 ], "the level 16 Sun weapon page" );
	// Another group keeps the degree and seal where it has them.
	view = catalog.gachaPoolPage( list(), catalog.gachaFilterStep( view, "group", 1 ) );
	assert.deepEqual( view.filter, { group: 3, degree: 3, seal: 3, page: 0 } );
	assert.equal( view.pages, 2 );
	assert.equal( view.rows.length, catalog.GACHA_PAGE_PRIZES );
	view = catalog.gachaPoolPage( list(), catalog.gachaFilterStep( view, "page", 1 ) );
	assert.deepEqual( view.rows.map( row => row.entry ), [ 512, 513 ] );
	assert.equal( catalog.gachaFilterStep( view, "page", 1 ).page, 1, "pages stop at the end" );
	// The groups wrap; the unsealed group has no degree or seal.
	view = catalog.gachaPoolPage( list(), catalog.gachaFilterStep( view, "group", 1 ) );
	assert.deepEqual( view.filter, { group: 0, degree: 0, seal: 0, page: 0 } );
});

test("The window rolls only a prize of the shown page and keeps its page mid-roll", () => {
	const gacha = createGacha();
	gacha.publish( catalog.decodeGachaPrizes( list() ) );
	gacha.open( 7 );
	assert.equal( gacha.opened( NPC_OPENED ), true );
	assert.throws( () => gacha.start( 153, 20, TICKET, 0 ), /unavailable/ );
	assert.equal( gacha.filter( "degree", 1 ), true );
	assert.equal( gacha.filter( "seal", 1 ), true );
	gacha.start( 153, 20, TICKET, 0 );
	assert.equal( gacha.filter( "group", 1 ), false );
	assert.equal( gacha.state().pool?.filter.group, 1 );
	gacha.reset();
	assert.equal( gacha.state().pool, undefined );
});

test("The panel's arrows name their filter step", () => {
	assert.deepEqual( gachaFilterControl( "gacha-filter:seal:next" ), { axis: "seal", step: 1 } );
	assert.deepEqual( gachaFilterControl( "gacha-filter:page:prev" ), { axis: "page", step: -1 } );
	assert.equal( gachaFilterControl( "gacha-filter:price:next" ), null );
});

test("The window draws the shown page with its panel, and an arrow asks the worker", () => {
	/** @type {any[]} */
	const sent = [];
	const f = uiFixture( command => sent.push( command ) );
	try {
		const pool = catalog.gachaPoolPage( list(), { group: 3, degree: 3, seal: 3, page: 0 } );
		// A pool row has no name symbol: its reference item names it.
		const prizes = pool.rows.map( row => ({ ...row, nameSymbol: "", item: { ...TICKET, name: "Sealed Plate" } }) );
		const gacha = { visible: true, phase: "idle", pool, prizes, error: null, result: null };
		for ( let t = 0; t < 1200; t += 100 ) f.ui.step( f.state, t );
		f.state.gameplay = /** @type {any} */ ({ ...f.state.gameplay, gacha });
		let scene;
		for ( let t = 1200; t < 2000; t += 100 ) scene = f.ui.step( f.state, t ) ?? scene;
		assert.ok( scene );
		const drawn = scene.controls;
		const find = id => {
			const control = drawn.find( row => row.id === id );
			assert.ok( control, id );
			return control;
		};
		const slots = drawn.filter( control => control.id.startsWith( "gacha-prize:" ) );
		assert.equal( slots.length, catalog.GACHA_PAGE_PRIZES );
		assert.equal( slots[0].id, "gacha-prize:500" );
		assert.equal( slots[0].label, "Sealed Plate x1" );
		const arrows = drawn.filter( control => control.id.startsWith( "gacha-filter:" ) );
		assert.equal( arrows.length, 8, "three steppers and the page arrows" );
		for ( const { id, rect: [x, y, width, height] } of arrows ) {
			assert.ok( x >= 0 && y >= 0 && x + width <= f.state.width && y + height <= f.state.height, id );
		}
		// The panel sits under the window, clear of Play and the bag.
		assert.ok( find( "gacha-filter:group:next" ).rect[1] > find( "gacha-play" ).rect[1] + 25 );
		assert.equal( find( "gacha-filter:page:prev" ).disabled, true );
		assert.equal( find( "gacha-filter:group:next" ).disabled, false );
		sent.length = 0;
		f.ui.event( { kind: "activate", id: "gacha-filter:page:next" } );
		assert.deepEqual( sent.map( c => c.command ), [ { kind: "gacha-filter", axis: "page", step: 1 } ] );
	} finally {
		f.dispose();
	}
});
