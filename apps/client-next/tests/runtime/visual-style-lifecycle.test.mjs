/*
===========================================================================

visual-style-lifecycle.test.mjs - visual style v3 3-pass MRT owner, frame pass order,
pipeline writeMask, and glyph checks

Exercises createVisualStyle against strict GPU resource tracking (lazy
allocation of sceneColor/filterATex/lineATex/filterBTex/normalMat/msaaNormalMat,
Default off no-op, bind-group reuse, resize & MSAA retirement, dispose), verifies
createFrame attaches MRT target 1 to main-pass, suppresses 2005 flares, and runs
visualStyle on the 3D scene BEFORE world labels and UI, verifies lazy ink-wash
pipeline siblings use writeMask: 0 on non-depth-writing draws, and verifies
"Mực Mài" renders without '?' replacement glyphs.

===========================================================================
*/
import "../helpers/native-source-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createStrictGpu, GPU_BUFFER_USAGE, GPU_TEXTURE_USAGE } from "../helpers/strict-gpu.mjs";
const { createVisualStyle } = await import( "../../src/engine/runtime/renderer/device/visual-style.ts" );
const { createPipelines } = await import( "../../src/engine/runtime/renderer/device/pipelines.ts" );
const { createFrame } = await import( "../../src/engine/runtime/renderer/frame/frame.ts" );
const { createUi } = await import( "../../src/engine/runtime/ui/ui.ts" );
const { drawableGlyph, titleText } = await import( "../../src/engine/foundation/rendering/ui-glyphs.ts" );
const { expandTextRuns } = await import( "../../src/engine/foundation/rendering/text-run.ts" );
globalThis.GPUBufferUsage = GPU_BUFFER_USAGE;
globalThis.GPUTextureUsage = GPU_TEXTURE_USAGE;

test("Default owns nothing, muc-mai v3 allocates 3-pass MRT targets + optional MSAA lazily, caches bind groups, and releases everything on Default/dispose", () => {
	const gpu = createStrictGpu(), pipelines = [], shaders = [], bindGroups = [], passes = [], writes = [];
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
		},
		queue: {
			...gpu.device.queue,
			writeBuffer( buffer, offset, data ) {
				writes.push( {
					buffer,
					offset,
					data: new Float32Array( data.buffer, data.byteOffset, data.byteLength / 4 ).slice()
				} );
				return gpu.device.queue.writeBuffer( buffer );
			}
		}
	};
	const stage = createVisualStyle( /** @type {any} */ (device), "bgra8unorm" );
	const output = gpu.device.createTexture( { label: "canvas", size: [ 32, 32 ] } );
	const depthA = gpu.device.createTexture( { label: "depth-a", size: [ 32, 32 ] } );
	const depthB = gpu.device.createTexture( { label: "depth-b", size: [ 64, 64 ] } );
	const depthViewA = depthA.createView();
	const depthViewB = depthB.createView();
	const baselineLive = gpu.live(); // output + depthA + depthB
	const camera = /** @type {any} */ ({ eye: [ 0, 0, 0 ], target: [ 0, 0, 1 ], fov: Math.PI / 3, near: 1, far: 3500 });
	/*
	================
	encode
	================
	*/
	function encode( draw, depthView, timing ) {
		const encoder = gpu.device.createCommandEncoder();
		const tracked = {
			...encoder,
			beginRenderPass( descriptor ) {
				passes.push( descriptor );
				return encoder.beginRenderPass( descriptor );
			}
		};
		draw.encode( tracked, output.createView(), depthView, timing );
		gpu.device.queue.submit( [ encoder.finish() ] );
	}
	try {
		assert.equal( stage.prepare( 32, 32, "default", camera ), undefined );
		assert.equal( stage.prepare( 32, 32, undefined, camera ), undefined );
		assert.equal( pipelines.length, 0, "Default compiles no visual-style pipeline" );
		assert.equal( shaders.length, 0, "Default compiles no shader module" );
		assert.equal( gpu.live(), baselineLive, "Default allocates zero GPU textures or buffers" );

		const first = stage.prepare( 32, 32, "muc-mai", camera, [ 0.85, 0.82, 0.78 ] );
		assert.ok( first, "muc-mai returns a VisualStyleDraw" );
		assert.ok( first.normalMatView, "muc-mai v3 exposes MRT normalMatView" );
		assert.equal( first.msaaNormalMatView, undefined, "single-sampled mode allocates no 4x normalMat" );
		assert.equal( pipelines.length, 3, "3-pass Muc Mai v3 compiles filter-a + filter-b + composite pipelines" );
		assert.equal( shaders.length, 3, "3-pass Muc Mai v3 compiles filter-a + filter-b + composite shaders" );
		assert.equal( pipelines[0].fragment.targets.length, 2, "filter-a writes MRT filterATex + lineATex" );
		assert.equal( pipelines[0].fragment.targets[0].format, "rgba16float" );
		assert.equal( pipelines[0].fragment.targets[1].format, "r8unorm" );
		assert.equal( writes.length, 1, "uniforms written lazily on first prepare" );
		// sceneColor + filterATex + lineATex + filterBTex + normalMat + uniformBuffer = 6 owned GPU resources
		assert.equal(
			gpu.live(),
			baselineLive + 6,
			"allocates sceneColor, filterA, lineA, filterB, normalMat, and uniform buffer"
		);
		// Verify camera near/far linearization units (10 units = 1 metre: 1->0.1m, 3500->350m).
		assert.ok( Math.abs( writes[0].data[0] - 0.1 ) < 1e-5, "near converted to metres (0.1 m)" );
		assert.ok( Math.abs( writes[0].data[1] - 350.0 ) < 1e-4, "far converted to metres (350 m)" );
		assert.ok(
			Math.abs( writes[0].data[47] - 1.0 ) < 1e-5,
			"skyWarmPreserve defaults to 1.0 (protects warm Xuan sky)"
		);
		assert.ok( Math.abs( writes[0].data[48] - 0.5 ) < 1e-5, "saturationScale defaults to 0.5" );

		const timedPasses = [];
		const fakeTiming = {
			pass( name ) {
				timedPasses.push( name );
				return { querySet: {}, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 };
			}
		};
		encode( first, depthViewA, fakeTiming );
		assert.deepEqual(
			passes.map( p => p.label ),
			[ "visual-style-filter-a", "visual-style-filter-b", "visual-style-composite" ],
			"exactly 3 fullscreen passes in filter-a -> filter-b -> composite order"
		);
		assert.deepEqual( timedPasses, [ "visual-style-filter-a", "visual-style-filter-b", "visual-style-composite" ] );
		assert.equal( passes[0].colorAttachments.length, 2, "filter-a binds 2 MRT attachments (filterA + lineA)" );
		assert.equal( passes[0].colorAttachments[0].loadOp, "clear" );
		assert.equal( passes[1].colorAttachments[0].loadOp, "clear" );
		assert.equal( passes[2].colorAttachments[0].loadOp, "clear" );
		assert.equal( bindGroups.length, 3, "1 filter-b + 1 composite + 1 filter-a bind group" );

		// Steady-state frames reuse all bind groups and skip redundant uniform uploads.
		encode( stage.prepare( 32, 32, "muc-mai", camera, [ 0.85, 0.82, 0.78 ] ), depthViewA );
		assert.equal( bindGroups.length, 3, "steady-state frames allocate no new bind group" );
		assert.equal( writes.length, 1, "steady-state frames skip identical uniform upload" );

		// Turning on MSAA 4x allocates transient msaaNormalMat cleanly (+1 texture).
		const msaaDraw = stage.prepare( 32, 32, "muc-mai", camera, [ 0.85, 0.82, 0.78 ], 32, 32, true );
		assert.ok( msaaDraw?.msaaNormalMatView, "MSAA mode allocates 4x msaaNormalMatView" );
		assert.equal( gpu.live(), baselineLive + 7, "MSAA adds 1 transient msaaNormalMat texture" );

		// Resizing retires old targets and disables MSAA cleanly without recompiling pipelines.
		const resized = stage.prepare( 64, 64, "muc-mai", camera, [ 0.85, 0.82, 0.78 ], 64, 64, false );
		assert.throws( () => encode( first, depthViewA ), /Stale visual style target/ );
		assert.equal( gpu.live(), baselineLive + 6, "old textures and MSAA target retired on resize" );
		encode( resized, depthViewB );
		assert.equal( pipelines.length, 3, "resize rebinds without recompiling pipelines" );
		assert.equal( writes.length, 2, "resize updates invWidth/invHeight uniform" );

		// Switching back to Default retires sceneColor, filterA, lineA, filterB, normalMat, and uniformBuffer completely.
		assert.equal( stage.prepare( 64, 64, "default", camera ), undefined );
		assert.equal( gpu.live(), baselineLive, "switching back to Default frees all stage textures and buffers" );
		assert.throws( () => encode( resized, depthViewB ), /Stale visual style target/ );
	} finally {
		stage.dispose();
		output.destroy();
		depthA.destroy();
		depthB.destroy();
	}
	assert.equal( gpu.live(), 0, "all GPU textures and buffers released on dispose" );
	assert.throws( () => stage.prepare( 32, 32, "muc-mai", camera ), /Visual style owner disposed/ );
});

test("createPipelines compiles zero ink-wash shaders at Default and sets writeMask: 0 on non-depth-writing MRT targets", async () => {
	const gpu = createStrictGpu(), shaders = [], pipelines = [];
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
		createRenderPipelineAsync( descriptor ) {
			pipelines.push( descriptor );
			return Promise.resolve( gpu.device.createRenderPipeline() );
		}
	};
	const owner = createPipelines( /** @type {any} */ (device), "bgra8unorm" );
	await owner.ready;
	const startupShaders = shaders.length;
	assert.ok(
		shaders.every( s => !String( s.label ?? "" ).startsWith( "ink-wash-" ) ),
		"Default startup compiles zero ink-wash shader modules"
	);

	// Requesting an opaque depth-writing MRT pipeline writes full normalMat (no writeMask: 0).
	const beforePipelines = pipelines.length;
	owner.geometry(
		{ blend: null, cull: true, depthWrite: true, depthCompare: "less-equal" },
		{ inkWash: true, inkWashMrt: true }
	);
	assert.equal( shaders.length, startupShaders + 1, "lazily compiles ink-wash MRT geometry shader on first use" );
	const opaqueDesc = pipelines[beforePipelines];
	assert.equal( opaqueDesc.fragment.targets.length, 2, "MRT pipeline declares 2 color targets" );
	assert.equal( opaqueDesc.fragment.targets[1].format, "rgba8unorm" );
	assert.equal( opaqueDesc.fragment.targets[1].writeMask, undefined, "depth-writing draw writes full MRT target 1" );

	// Requesting a non-depth-writing MRT pipeline (lightmap/decal/particle) masks target 1 writes off.
	owner.geometry(
		{ blend: { source: 1, destination: 3 }, cull: false, depthWrite: false, depthCompare: "less-equal" },
		{ inkWash: true, inkWashMrt: true }
	);
	const overlayDesc = pipelines[beforePipelines + 1];
	assert.equal( overlayDesc.fragment.targets.length, 2, "overlay MRT pipeline declares 2 color targets" );
	assert.equal(
		overlayDesc.fragment.targets[1].writeMask,
		0,
		"non-depth-writing draw keeps writeMask: 0 on target 1"
	);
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
				attachments: descriptor.colorAttachments ?? [],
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
function drawComposedFrame( commands, experimental, bloom, flares ) {
	return createFrame( /** @type {any} */ (commands) ).draw(
		/** @type {any} */ ("view"),
		undefined,
		undefined,
		/** @type {any} */ ("scene-depth"),
		[],
		[ WORLD_LABELS, UI_DRAW ],
		[],
		flares,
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

test("visualStyle attaches MRT normalMatView on main-pass, skips 2005 flares, and runs BEFORE world labels and UI", () => {
	const { passes, commands } = recordingCommands();
	let sampledDepth = null;
	const fakeFlares = /** @type {any} */ ({
		compute: {},
		binding: {},
		entries: [ { pipeline: {}, binding: {}, index: 0, count: 6 } ]
	});
	drawComposedFrame(
		commands,
		{
			visualStyle: {
				view: "visual-view",
				normalMatView: "normal-mat-view",
				encode( _encoder, output, depth ) {
					sampledDepth = depth;
					passes.push( { label: "visual-style", color: output, attachments: [], bundles: 0 } );
				}
			}
		},
		undefined,
		fakeFlares
	);
	assert.deepEqual(
		passes.map( pass => pass.label ),
		[ "main-pass", "visual-style", "hud-after-flares" ],
		"3D scene (MRT) -> visual-style (flares suppressed) -> world labels & UI"
	);
	assert.equal( passes[0].color, "visual-view", "3D scene renders into visualStyle intermediate" );
	assert.equal( passes[0].attachments.length, 2, "main-pass binds 2 MRT color attachments when visualStyle is on" );
	assert.equal( passes[0].attachments[1].view, "normal-mat-view", "attachment 1 is MRT normalMatView" );
	assert.equal( passes[0].depthStoreOp, "store", "scene depth is stored for visualStyle" );
	assert.equal( sampledDepth, "scene-depth", "visualStyle receives scene depth" );
	assert.equal( passes[1].color, "view", "visualStyle writes presented frame before UI" );
	assert.equal( passes[2].color, "view", "HUD and world labels draw directly onto presented frame" );
	assert.equal( passes[2].bundles, 2, "world labels and UI draw untouched after visualStyle" );
});

test("visualStyle resolves 4x MSAA normalMat attachment hardware-side on main-pass", () => {
	const { passes, commands } = recordingCommands();
	drawComposedFrame( commands, {
		msaa: {
			view: "msaa-color",
			depth: "msaa-depth",
			resolveDepth() {}
		},
		visualStyle: {
			view: "visual-view",
			normalMatView: "normal-mat-view",
			msaaNormalMatView: "msaa-normal-mat-view",
			encode( _encoder, output ) {
				passes.push( { label: "visual-style", color: output, attachments: [], bundles: 0 } );
			}
		}
	} );
	assert.equal( passes[0].attachments.length, 2 );
	assert.equal( passes[0].attachments[1].view, "msaa-normal-mat-view" );
	assert.equal( passes[0].attachments[1].resolveTarget, "normal-mat-view" );
	assert.equal( passes[0].attachments[1].storeOp, "discard" );
});

test("visualStyle composes cleanly between bloom and brightness without touching UI", () => {
	const { passes, commands } = recordingCommands();
	drawComposedFrame(
		commands,
		{
			visualStyle: {
				view: "visual-view",
				normalMatView: "normal-mat-view",
				encode( _encoder, output ) {
					passes.push( { label: "visual-style", color: output, attachments: [], bundles: 0 } );
				}
			},
			brightness: {
				view: "brightness-view",
				encode( _encoder, output ) {
					passes.push( { label: "brightness-gamma", color: output, attachments: [], bundles: 0 } );
				}
			}
		},
		{
			view: "bloom-view",
			encode( _encoder, output ) {
				passes.push( { label: "bloom", color: output, attachments: [], bundles: 0 } );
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
