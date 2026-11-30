/*
===========================================================================

visual-style-lifecycle.test.mjs - visual style GPU owner, frame pass order and glyph checks

Exercises createVisualStyle against strict GPU resource tracking (lazy
allocation, Default off no-op, bind-group reuse, resize retirement, dispose),
verifies createFrame runs visualStyle on the 3D scene BEFORE world labels and
UI (including alongside bloom and brightness), and verifies "Mực Mài" renders
without '?' replacement glyphs.

===========================================================================
*/
import "../helpers/native-source-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createStrictGpu, GPU_BUFFER_USAGE, GPU_TEXTURE_USAGE } from "../helpers/strict-gpu.mjs";
const { createVisualStyle } = await import( "../../src/engine/runtime/renderer/device/visual-style.ts" );
const { createFrame } = await import( "../../src/engine/runtime/renderer/frame/frame.ts" );
const { createUi } = await import( "../../src/engine/runtime/ui/ui.ts" );
const { drawableGlyph, titleText } = await import( "../../src/engine/foundation/rendering/ui-glyphs.ts" );
const { expandTextRuns } = await import( "../../src/engine/foundation/rendering/text-run.ts" );
globalThis.GPUBufferUsage = GPU_BUFFER_USAGE;
globalThis.GPUTextureUsage = GPU_TEXTURE_USAGE;

test("Default owns nothing, muc-mai allocates lazily, caches depth bind group, and disposes cleanly", () => {
	const gpu = createStrictGpu(), pipelines = [], shaders = [], bindGroups = [], passes = [];
	const device = {
		...gpu.device,
		createShaderModule( descriptor ) {
			shaders.push( descriptor );
			return gpu.device.createShaderModule();
		},
		createRenderPipeline( descriptor ) {
			pipelines.push( descriptor );
			return gpu.device.createRenderPipeline();
		},
		createBindGroup( descriptor ) {
			bindGroups.push( descriptor );
			return gpu.device.createBindGroup( descriptor );
		}
	};
	const stage = createVisualStyle( /** @type {any} */ (device), "bgra8unorm" );
	const output = gpu.device.createTexture( { label: "canvas", size: [ 32, 32 ] } );
	const depthA = gpu.device.createTexture( { label: "depth-a", size: [ 32, 32 ] } );
	const depthB = gpu.device.createTexture( { label: "depth-b", size: [ 64, 64 ] } );
	const depthViewA = depthA.createView();
	const depthViewB = depthB.createView();
	/*
	================
	encode
	================
	*/
	function encode( draw, depthView ) {
		const encoder = gpu.device.createCommandEncoder();
		const tracked = {
			...encoder,
			beginRenderPass( descriptor ) {
				passes.push( descriptor );
				return encoder.beginRenderPass( descriptor );
			}
		};
		draw.encode( tracked, output.createView(), depthView );
		gpu.device.queue.submit( [ encoder.finish() ] );
	}
	try {
		assert.equal( stage.prepare( 32, 32, "default" ), undefined );
		assert.equal( stage.prepare( 32, 32, undefined ), undefined );
		assert.equal( pipelines.length, 0, "Default compiles no visual-style pipeline" );
		assert.equal( shaders.length, 0, "Default compiles no shader module" );
		const first = stage.prepare( 32, 32, "muc-mai" );
		assert.ok( first, "muc-mai returns a VisualStyleDraw" );
		assert.equal( pipelines.length, 1 );
		assert.equal( shaders.length, 1 );
		encode( first, depthViewA );
		assert.equal( passes[0].label, "visual-style" );
		assert.equal( passes[0].colorAttachments[0].loadOp, "clear" );
		assert.equal( bindGroups.length, 1 );
		// Repeating with the same depth view reuses the cached bind group.
		encode( stage.prepare( 32, 32, "muc-mai" ), depthViewA );
		assert.equal( bindGroups.length, 1, "steady-state frames allocate no new bind group" );
		// Resizing retires the previous target and rebinds without recompiling.
		const resized = stage.prepare( 64, 64, "muc-mai" );
		assert.throws( () => encode( first, depthViewA ), /Stale visual style target/ );
		encode( resized, depthViewB );
		assert.equal( pipelines.length, 1, "resize rebinds without recompiling the pipeline" );
		assert.equal( bindGroups.length, 2 );
		// Switching back to Default retires the intermediate target.
		assert.equal( stage.prepare( 64, 64, "default" ), undefined );
		assert.throws( () => encode( resized, depthViewB ), /Stale visual style target/ );
	} finally {
		stage.dispose();
		output.destroy();
		depthA.destroy();
		depthB.destroy();
	}
	assert.equal( gpu.live(), 0, "all GPU textures released on dispose" );
	assert.throws( () => stage.prepare( 32, 32, "muc-mai" ), /Visual style owner disposed/ );
});

/*
================
recordingCommands
================
*/
function recordingCommands() {
	const passes = [];
	const bundleEncoder = () => ({
		setPipeline() {},
		setBindGroup() {},
		setVertexBuffer() {},
		setIndexBuffer() {},
		draw() {},
		drawIndexed() {},
		finish: () => ({ bundle: true })
	});
	const encoder = {
		beginRenderPass( descriptor ) {
			const row = {
				label: descriptor.label,
				color: descriptor.colorAttachments?.[0]?.view,
				depthStoreOp: descriptor.depthStencilAttachment?.depthStoreOp,
				bundles: 0
			};
			passes.push( row );
			return {
				setBlendConstant() {},
				setPipeline() {},
				setBindGroup() {},
				setVertexBuffer() {},
				setIndexBuffer() {},
				draw() {},
				drawIndexed() {},
				executeBundles( bundles ) {
					row.bundles += bundles.length;
				},
				end() {}
			};
		},
		beginComputePass: () => ({
			setPipeline() {},
			setBindGroup() {},
			dispatchWorkgroups() {},
			end() {}
		}),
		finish: () => ({})
	};
	return { passes, commands: { createBundleEncoder: bundleEncoder, createEncoder: () => encoder, submit() {} } };
}

/** @type {any} */
const WORLD_LABELS = { layer: "world", count: 1, first: 0, pipeline: {}, binding: {} };
/** @type {any} */
const UI_DRAW = { count: 1, first: 0, pipeline: {}, binding: {} };

/*
================
drawComposedFrame
================
*/
function drawComposedFrame( commands, experimental, bloom ) {
	return createFrame( /** @type {any} */ (commands) ).draw(
		/** @type {any} */ ("view"),
		undefined,
		undefined,
		/** @type {any} */ ("scene-depth"),
		[],
		[ WORLD_LABELS, UI_DRAW ],
		[],
		undefined,
		undefined,
		undefined,
		undefined,
		[],
		1,
		undefined,
		bloom,
		undefined,
		experimental
	);
}

test("visualStyle runs on the 3D scene with stored depth BEFORE world labels and UI", () => {
	const { passes, commands } = recordingCommands();
	let sampledDepth = null;
	drawComposedFrame( commands, {
		visualStyle: {
			view: "visual-view",
			encode( _encoder, output, depth ) {
				sampledDepth = depth;
				passes.push( { label: "visual-style", color: output, bundles: 0 } );
			}
		}
	} );
	assert.deepEqual(
		passes.map( pass => pass.label ),
		[ "main-pass", "visual-style", "hud-after-flares" ],
		"3D scene -> visual-style -> world labels & UI"
	);
	assert.equal( passes[0].color, "visual-view", "3D scene renders into visualStyle intermediate" );
	assert.equal( passes[0].depthStoreOp, "store", "scene depth is stored for visualStyle" );
	assert.equal( sampledDepth, "scene-depth", "visualStyle receives scene depth" );
	assert.equal( passes[1].color, "view", "visualStyle writes presented frame before UI" );
	assert.equal( passes[2].color, "view", "HUD and world labels draw directly onto presented frame" );
	assert.equal( passes[2].bundles, 2, "world labels and UI draw untouched after visualStyle" );
});

test("visualStyle composes cleanly between bloom and brightness without touching UI", () => {
	const { passes, commands } = recordingCommands();
	drawComposedFrame(
		commands,
		{
			visualStyle: {
				view: "visual-view",
				encode( _encoder, output ) {
					passes.push( { label: "visual-style", color: output, bundles: 0 } );
				}
			},
			brightness: {
				view: "brightness-view",
				encode( _encoder, output ) {
					passes.push( { label: "brightness-gamma", color: output, bundles: 0 } );
				}
			}
		},
		{
			view: "bloom-view",
			encode( _encoder, output ) {
				passes.push( { label: "bloom", color: output, bundles: 0 } );
			}
		}
	);
	assert.deepEqual(
		passes.map( pass => pass.label ),
		[ "main-pass", "bloom", "visual-style", "hud-after-flares", "brightness-gamma" ]
	);
	assert.equal( passes[0].color, "bloom-view" );
	assert.equal( passes[1].color, "visual-view", "bloom resolves into visualStyle intermediate" );
	assert.equal( passes[2].color, "brightness-view", "visualStyle resolves into brightness intermediate" );
	assert.equal( passes[3].color, "brightness-view", "HUD draws over stylized scene into brightness intermediate" );
	assert.equal( passes[4].color, "view", "brightness gamma remains the final display ramp" );
});

test("Mực Mài composes Vietnamese horn and dot-below glyphs without '?' replacement", () => {
	const mk = ( x, y, w = 5, h = 7, ox = 1, oy = 7, adv = 7 ) => ({
		x,
		y,
		width: w,
		height: h,
		originX: ox,
		originY: oy,
		advanceX: adv
	});
	const glyphs = {
		"32": mk( 0, 0, 0, 0, 0, 0, 3 ),
		"39": mk( 10, 0, 1, 3, 1, 9, 2 ), // '
		"46": mk( 20, 0, 1, 1, 1, 1, 3 ), // .
		"63": mk( 30, 0, 5, 8, 1, 8, 7 ), // ?
		"77": mk( 40, 0, 7, 8, 1, 8, 9 ), // M
		"99": mk( 50, 0, 5, 7, 1, 7, 7 ), // c
		"105": mk( 60, 0, 1, 8, 1, 8, 3 ), // i
		"117": mk( 70, 0, 5, 7, 1, 7, 7 ), // u
		"224": mk( 80, 0, 5, 10, 1, 10, 7 ) // à
	};
	const atlas = {
		image: "/assets/fonts/native-ui-font-atlas.png",
		atlasWidth: 100,
		atlasHeight: 20,
		fonts: { "0": { recordHeight: 11, ascent: 10, descent: 3, glyphs } }
	};
	assert.equal( drawableGlyph( glyphs, "ự" ), glyphs["117"], "ự measures as u, not ?" );
	const quads = expandTextRuns(
		titleText( atlas, "Mực Mài", [ 0, 0, 200, 20 ], [ 0, 0, 200, 20 ], [ 1, 1, 1, 1 ] )
	);
	const replacementUvX = glyphs["63"].x / atlas.atlasWidth;
	assert.ok( quads.every( q => q.uv[0] !== replacementUvX ), "zero '?' replacement quads in Mực Mài" );
	// 7 characters + 2 composite diacritic quads for 'ự' (horn + dot-below) = 9 quads.
	assert.equal( quads.length, 9 );
});

test("UI Option Video tab keeps Visual selection in videoDraft until Apply/OK and resets on Default", () => {
	const saved = [];
	const entity = { gid: 1, kind: "local-player", name: "Player", heading: 0, regionId: 257, x: 0, y: 0, z: 0 };
	const state = {
		session: { phase: "world", revision: 1, character: "Player" },
		gameplay: { localGid: 1, pose: { ...entity, angle: 0 }, vitals: [], inventory: [], target: 0 },
		entities: [ entity ],
		width: 1600,
		height: 900,
		worldReady: true
	};
	const ui = createUi( {
		assets: {
			available: () => 0,
			request: () => 1,
			take: () => null,
			cancel: () => {}
		},
		commands: () => {},
		publish: () => {},
		texture: () => {},
		base: "https://fixture.invalid/",
		apiBase: "https://fixture.invalid/",
		saveVideo: value => saved.push( value )
	} );
	try {
		ui.step( /** @type {any} */ (state), 0 );
		ui.event( { kind: "activate", id: "open-window:Option" } );
		ui.event( { kind: "activate", id: "option-video-combo:-4" } );
		ui.event( { kind: "activate", id: "option-video-choice:-4:1" } );
		assert.equal( saved.length, 0, "choosing Mực Mài does not apply before Apply/OK" );
		ui.event( { kind: "activate", id: "option-cancel" } );
		assert.equal( saved.length, 0, "Cancel discards videoDraft" );
		ui.event( { kind: "activate", id: "open-window:Option" } );
		ui.event( { kind: "activate", id: "option-video-choice:-4:1" } );
		ui.event( { kind: "activate", id: "option-apply" } );
		assert.equal( saved.length, 1 );
		assert.equal( saved[0].visualStyle, "muc-mai", "Apply commits visualStyle" );
		ui.event( { kind: "activate", id: "option-default" } );
		assert.equal( saved.length, 1, "Default updates draft without immediate save" );
		ui.event( { kind: "activate", id: "option-ok" } );
		assert.equal( saved.length, 2 );
		assert.equal( saved[1].visualStyle, "default", "Default + OK restores default" );
	} finally {
		ui.dispose();
	}
});
