/*
===========================================================================

visual-style-lifecycle.test.mjs - visual style v5 1-pass MRT owner, UV-space
texture stylizer & images lifecycle, geometry stylize classification, frame
pass order, pipeline writeMask, and glyph checks

Exercises createVisualStyle (1-pass composite, lazy allocation of
sceneColor/normalMat/msaaNormalMat/uniformBuffer, Default off no-op,
bind-group reuse, resize & MSAA retirement, 5-cycle toggle 0 leak, dispose),
createTextureStylizer & createImages (Default 0 compile / 0 stylized VRAM,
<=16px skip, batched 1-submit multi-texture + mipgen + scratch growth &
post-submit retirement, preset/clamp cache separation, clearStylized 5-cycle
0 leak, retireUnused/dispose cleanup), stylizePresetFor & geometry bindings
(opaque/cutout/skip, binding 8 original, portrait singleSampled original),
createFrame MRT + pass order, createPipelines writeMask: 0, and Vietnamese
"Mực Mài" glyphs.

===========================================================================
*/
import "../helpers/native-source-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createStrictGpu, GPU_BUFFER_USAGE, GPU_TEXTURE_USAGE } from "../helpers/strict-gpu.mjs";
const { createVisualStyle } = await import( "../../src/engine/runtime/renderer/device/visual-style.ts" );
const { createTextureStylizer } = await import( "../../src/engine/runtime/renderer/device/texture-stylizer.ts" );
const { createImages } = await import( "../../src/engine/runtime/renderer/device/images.ts" );
const { createGeometryResources, geometryPipelineState, stylizePresetFor } = await import(
	"../../src/engine/runtime/renderer/device/geometry.ts"
);
const { createPipelines } = await import( "../../src/engine/runtime/renderer/device/pipelines.ts" );
const { createFrame } = await import( "../../src/engine/runtime/renderer/frame/frame.ts" );
const { createUi } = await import( "../../src/engine/runtime/ui/ui.ts" );
const { drawableGlyph, titleText } = await import( "../../src/engine/foundation/rendering/ui-glyphs.ts" );
const { expandTextRuns } = await import( "../../src/engine/foundation/rendering/text-run.ts" );
const { D3DBLEND_ONE, D3DBLEND_SRCALPHA } = await import(
	"../../src/engine/foundation/rendering/blend-state.ts"
);
globalThis.GPUBufferUsage = GPU_BUFFER_USAGE;
globalThis.GPUTextureUsage = GPU_TEXTURE_USAGE;

test("Default owns nothing, muc-mai v5 allocates 1-pass MRT targets + optional MSAA lazily, caches bind groups, and leaks zero resources across 5 toggles", () => {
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
		assert.ok( first.normalMatView, "muc-mai v5 exposes MRT normalMatView" );
		assert.equal( first.msaaNormalMatView, undefined, "single-sampled mode allocates no 4x normalMat" );
		assert.equal( pipelines.length, 1, "1-pass Muc Mai v5 compiles exactly 1 composite pipeline" );
		assert.equal( shaders.length, 1, "1-pass Muc Mai v5 compiles exactly 1 composite shader" );
		assert.equal( writes.length, 1, "uniforms written lazily on first prepare" );
		// sceneColor + normalMat + uniformBuffer = 3 owned GPU resources (no filterA/lineA/filterB!)
		assert.equal(
			gpu.live(),
			baselineLive + 3,
			"allocates only sceneColor, normalMat, and uniform buffer (zero intermediate filter textures)"
		);
		// Verify v5 Art Direction uniform defaults.
		assert.ok( Math.abs( writes[0].data[0] - 0.1 ) < 1e-5, "near converted to metres (0.1 m)" );
		assert.ok( Math.abs( writes[0].data[1] - 350.0 ) < 1e-4, "far converted to metres (350 m)" );
		assert.ok( Math.abs( writes[0].data[7] - 0.038 ) < 1e-5, "blackFloor defaults to 0.038" );
		assert.ok( Math.abs( writes[0].data[8] - 0.97 ) < 1e-5, "whiteCeiling defaults to 0.97" );
		assert.ok( Math.abs( writes[0].data[9] - 0.6 ) < 1e-5, "saturationScale defaults to 0.60" );
		assert.ok( writes[0].data[10] <= 0.018 + 1e-6, "paperGrainAmp <= 0.018" );
		assert.ok( writes[0].data[19] <= 0.08 + 1e-6, "foliageInkWeight <= 0.08" );
		assert.ok( Math.abs( writes[0].data[28] - 26.0 ) < 1e-4, "mistStart defaults to 26.0 m" );
		assert.ok( Math.abs( writes[0].data[29] - 90.0 ) < 1e-4, "mistMid defaults to 90.0 m" );
		assert.ok( Math.abs( writes[0].data[30] - 290.0 ) < 1e-4, "mistEnd defaults to 290.0 m" );
		assert.ok( Math.abs( writes[0].data[31] - 0.65 ) < 1e-5, "mistMax defaults to 0.65" );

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
			[ "visual-style-composite" ],
			"exactly 1 fullscreen post-process pass (visual-style-composite)"
		);
		assert.deepEqual( timedPasses, [ "visual-style-composite" ] );
		assert.equal( passes[0].colorAttachments.length, 1 );
		assert.equal( passes[0].colorAttachments[0].loadOp, "clear" );
		assert.equal( bindGroups.length, 1, "1 composite bind group" );

		// Steady-state frames reuse the bind group and skip redundant uniform uploads.
		encode( stage.prepare( 32, 32, "muc-mai", camera, [ 0.85, 0.82, 0.78 ] ), depthViewA );
		assert.equal( bindGroups.length, 1, "steady-state frames allocate no new bind group" );
		assert.equal( writes.length, 1, "steady-state frames skip identical uniform upload" );

		// Turning on MSAA 4x allocates transient msaaNormalMat cleanly (+1 texture).
		const msaaDraw = stage.prepare( 32, 32, "muc-mai", camera, [ 0.85, 0.82, 0.78 ], 32, 32, true );
		assert.ok( msaaDraw?.msaaNormalMatView, "MSAA mode allocates 4x msaaNormalMatView" );
		assert.equal( gpu.live(), baselineLive + 4, "MSAA adds 1 transient msaaNormalMat texture" );

		// Resizing retires old targets and disables MSAA cleanly without recompiling pipelines.
		const resized = stage.prepare( 64, 64, "muc-mai", camera, [ 0.85, 0.82, 0.78 ], 64, 64, false );
		assert.throws( () => encode( first, depthViewA ), /Stale visual style target/ );
		assert.equal( gpu.live(), baselineLive + 3, "old textures and MSAA target retired on resize" );
		encode( resized, depthViewB );
		assert.equal( pipelines.length, 1, "resize rebinds without recompiling pipeline" );
		assert.equal( writes.length, 2, "resize updates invWidth/invHeight uniform" );

		// 5 consecutive toggle cycles Default <-> muc-mai leak 0 GPU resources.
		for ( let cycle = 0; cycle < 5; cycle++ ) {
			assert.equal( stage.prepare( 64, 64, "default", camera ), undefined );
			assert.equal( gpu.live(), baselineLive, `cycle ${cycle}: Default frees all visual-style resources` );
			const active = stage.prepare( 64, 64, "muc-mai", camera, [ 0.85, 0.82, 0.78 ] );
			assert.ok( active );
			assert.equal( gpu.live(), baselineLive + 3, `cycle ${cycle}: muc-mai owns exactly 3 resources` );
			encode( active, depthViewB );
		}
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

test("texture-stylizer and images stay zero-overhead at Default, batch into 1 submit, skip <=16px, separate keys, and leak zero VRAM across 5 toggles", () => {
	const gpu = createStrictGpu(), shaders = [], pipelines = [], mipCalls = [];
	const device = {
		...gpu.device,
		createShaderModule( descriptor ) {
			shaders.push( descriptor );
			return gpu.device.createShaderModule();
		},
		createRenderPipeline( descriptor ) {
			pipelines.push( descriptor );
			return gpu.device.createRenderPipeline();
		}
	};
	const mipSampler = gpu.device.createSampler();
	const mipPipeline = gpu.device.createRenderPipeline();
	const stylizer = createTextureStylizer(
		/** @type {any} */ (device),
		() => /** @type {any} */ (device),
		( _encoder, texture, levels, layers ) => {
			mipCalls.push( { texture, levels, layers } );
		}
	);
	const images = createImages( {
		current: () => /** @type {any} */ (device),
		fail( error ) {
			throw error;
		},
		pipeline: () => /** @type {any} */ (mipPipeline),
		sampler: /** @type {any} */ (mipSampler),
		generateMips() {},
		stylizer
	} );
	try {
		const fakeBitmap = ( width, height ) => /** @type {any} */ ({ width, height });
		const tiny = images.commands.upload( fakeBitmap( 16, 16 ) );
		const small = images.commands.upload( fakeBitmap( 64, 64 ) );
		const medium = images.commands.upload( fakeBitmap( 256, 256 ) );
		const anim2 = images.commands.upload( fakeBitmap( 512, 512 ), [
			fakeBitmap( 512, 512 ),
			fakeBitmap( 512, 512 )
		] );
		const baselineLive = gpu.live(); // 4 uploaded original textures

		// Default mode: 0 shaders compiled, 0 pipelines, 0 stylized textures, 0 scratch VRAM.
		assert.equal( shaders.length, 0, "Default compiles zero stylizer shaders" );
		assert.equal( pipelines.length, 0, "Default compiles zero stylizer pipelines" );
		assert.equal( images.stylizedCount(), 0, "Default owns zero stylized textures" );
		assert.equal( stylizer.stats().initialized, false );
		assert.equal( stylizer.stats().scratchActive, false );

		// <= 16px textures are skipped cleanly even when stylize is requested.
		assert.ok( images.leases.stylizedTexture, "images.leases exposes stylizedTexture" );
		const stylizedTex = images.leases.stylizedTexture;
		assert.equal(
			stylizedTex( tiny, { preset: "opaque", clamped: false } ),
			images.texture( tiny ),
			"16x16 texture returns original unchanged"
		);
		assert.equal( shaders.length, 0, "skipping <=16px compiles nothing" );
		assert.equal( gpu.live(), baselineLive );

		// Batched stylize across 3 growing sizes (64 -> 256 -> 512, 2 layers) lands in 1 GPU submit.
		const submitsBefore = gpu.log.filter( e => e.startsWith( "submit " ) ).length;
		images.beginStylizeBatch();
		const sSmall = stylizedTex( small, { preset: "opaque", clamped: false } );
		const sSmallCut = stylizedTex( small, { preset: "cutout", clamped: false } );
		const sSmallClamp = stylizedTex( small, { preset: "opaque", clamped: true } );
		const sMed = stylizedTex( medium, { preset: "opaque", clamped: false } );
		const sAnim = stylizedTex( anim2, { preset: "opaque", clamped: false } );
		assert.notEqual( sAnim, images.texture( anim2 ) );
		// Repeat lookup hits cache with zero extra work.
		assert.equal( stylizedTex( medium, { preset: "opaque", clamped: false } ), sMed );
		images.endStylizeBatch();

		const submitsAfter = gpu.log.filter( e => e.startsWith( "submit " ) ).length;
		assert.equal(
			submitsAfter - submitsBefore,
			1,
			"batched stylize submits all passes + mipgen in 1 queue.submit"
		);
		assert.notEqual( sSmall, images.texture( small ) );
		assert.notEqual( sSmall, sSmallCut, "opaque and cutout keys stay separate" );
		assert.notEqual( sSmall, sSmallClamp, "repeat and clamp keys stay separate" );
		assert.equal( images.stylizedCount(), 5, "5 stylized cache entries live" );
		assert.equal( stylizer.stats().scratchActive, false, "scratch tensor retired after endBatch" );
		assert.equal( gpu.live(), baselineLive + 5, "zero lingering scratch VRAM after batch" );
		assert.equal( mipCalls.length, 5, "generateMips encoded for every stylized texture" );
		assert.equal( mipCalls[4].levels, 10, "512x512 stylized texture gets 10 full mip levels" );
		assert.equal( mipCalls[4].layers, 2, "2-layer animated texture preserves all layers" );

		// 5 consecutive toggle cycles Default <-> muc-mai free 100% stylized VRAM every time.
		for ( let cycle = 0; cycle < 5; cycle++ ) {
			images.clearStylized();
			assert.equal( images.stylizedCount(), 0, `cycle ${cycle}: clearStylized drops all entries` );
			assert.equal( stylizer.stats().scratchActive, false, `cycle ${cycle}: scratch released` );
			assert.equal( gpu.live(), baselineLive, `cycle ${cycle}: 0 leaked stylized/scratch textures` );

			images.beginStylizeBatch();
			stylizedTex( small, { preset: "opaque", clamped: false } );
			stylizedTex( medium, { preset: "cutout", clamped: false } );
			images.endStylizeBatch();
			assert.equal( images.stylizedCount(), 2 );
			assert.equal( gpu.live(), baselineLive + 2 );
		}

		// Releasing an image retires both its original texture and its stylized cache entries.
		images.commands.release( small );
		assert.equal( images.stylizedCount(), 1 );
		assert.equal( gpu.live(), baselineLive );
		images.clearStylized();
		assert.equal( gpu.live(), baselineLive - 1 );
	} finally {
		images.dispose();
	}
	assert.equal( gpu.live(), 0, "images.dispose releases every original, stylized, and scratch texture" );
});

test("geometry stylizePresetFor routes opaque/cutout/skip accurately and keeps binding 8 & portrait singleSampled original", () => {
	const gpu = createStrictGpu();
	const device = gpu.device;
	const mipSampler = device.createSampler();
	const mipPipeline = device.createRenderPipeline();
	const stylizer = createTextureStylizer(
		/** @type {any} */ (device),
		() => /** @type {any} */ (device),
		() => {}
	);
	const images = createImages( {
		current: () => /** @type {any} */ (device),
		fail( error ) {
			throw error;
		},
		pipeline: () => /** @type {any} */ (mipPipeline),
		sampler: /** @type {any} */ (mipSampler),
		generateMips() {},
		stylizer
	} );
	const baseGeo = /** @type {any} */ ({
		world: true,
		positions: new Float32Array( [ 0, 0, 0, 1, 0, 0, 0, 1, 0 ] ),
		normals: new Float32Array( [ 0, 1, 0, 0, 1, 0, 0, 1, 0 ] ),
		uvs: new Float32Array( [ 0, 0, 1, 0, 0, 1 ] ),
		indices: new Uint32Array( [ 0, 1, 2 ] ),
		transform: new Float32Array( [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] )
	});
	const classify = ( overrides, world = true ) => {
		const geo = {
			...baseGeo,
			world,
			material: { color: [ 1, 1, 1, 1 ], alphaCutoff: 0, blend: false, doubleSided: false, ...overrides }
		};
		return stylizePresetFor( geo, geometryPipelineState( geo.material ) );
	};

	assert.equal( classify( { objectFade: true } ), "opaque", "fading world building/character -> opaque" );
	assert.equal( classify( { terrain: true, blend: true } ), "opaque", "blended terrain splat overlay -> opaque" );
	assert.equal( classify( { alphaCutoff: 0.5 } ), "cutout", "alpha-tested foliage/hair/cutout -> cutout" );
	assert.equal( classify( { sharedPose: true, blend: true } ), "cutout", "swaying canopy -> cutout" );
	assert.equal( classify( { water: true } ), null, "water skipped" );
	assert.equal( classify( { sky: 1, blend: true } ), null, "sky skipped" );
	assert.equal( classify( { lightmap: true, blend: true } ), null, "terrain lightmap skipped" );
	assert.equal( classify( { decal: true, blend: true } ), null, "decal skipped" );
	assert.equal( classify( { groundDecal: true, blend: true } ), null, "groundDecal/footprint skipped" );
	assert.equal( classify( { deferredParticle: true, blend: true } ), null, "deferred particle skipped" );
	assert.equal( classify( { blend: true, depthWrite: false } ), null, "shadow blob / translucent effect skipped" );
	assert.equal(
		classify( { blend: true, blendPair: { source: D3DBLEND_SRCALPHA, destination: D3DBLEND_ONE } } ),
		null,
		"additive VFX skipped"
	);
	assert.equal( classify( { objectFade: true }, false ), null, "portrait/doll preview (world=false) skipped" );

	// Verify live geometry bindings: binding 4 uses stylized in Muc Mai, binding 8 stays original,
	// and singleSampled(draws, true) (portraits/dolls) stays on original texture!
	const envBuf = device.createBuffer( { label: "env", size: 448 } );
	const createdBindGroups = [];
	const trackedDevice = {
		...device,
		createBindGroup( descriptor ) {
			createdBindGroups.push( descriptor );
			return device.createBindGroup( descriptor );
		}
	};
	const geometry = createGeometryResources(
		/** @type {any} */ (trackedDevice),
		() => /** @type {any} */ (trackedDevice),
		error => {
			throw error;
		},
		() => /** @type {any} */ (mipPipeline),
		images.leases,
		/** @type {any} */ (mipSampler),
		/** @type {any} */ (mipSampler),
		/** @type {any} */ (envBuf)
	);
	try {
		const albedoImg = images.commands.upload( /** @type {any} */ ({ width: 256, height: 256 }) );
		const envImg = images.commands.upload( /** @type {any} */ ({ width: 128, height: 128 }) );
		const waterImg = images.commands.upload( /** @type {any} */ ({ width: 256, height: 256 }) );

		const buildingDraw = geometry.commands.upload(
			{
				...baseGeo,
				material: {
					color: [ 1, 1, 1, 1 ],
					alphaCutoff: 0,
					blend: false,
					doubleSided: false,
					objectFade: true,
					environmentReflection: 1
				}
			},
			albedoImg,
			undefined,
			envImg
		);
		const waterDraw = geometry.commands.upload(
			{
				...baseGeo,
				material: { color: [ 1, 1, 1, 1 ], alphaCutoff: 0, blend: true, doubleSided: false, water: true }
			},
			waterImg
		);

		assert.equal( images.stylizedCount(), 0, "Default upload creates zero stylized textures" );

		// Flip to Muc Mai: building albedo stylized, envImg (binding 8) & waterImg stay untouched.
		createdBindGroups.length = 0;
		geometry.sceneBindings( false, false, true );
		assert.equal( images.stylizedCount(), 1, "only eligible binding 4 albedo stylized (not binding 8 or water)" );
		const bldGroup = createdBindGroups[0];
		const b4 = bldGroup.entries.find( e => e.binding === 4 ).resource.texture;
		const b8 = bldGroup.entries.find( e => e.binding === 8 ).resource.texture;
		assert.notEqual( b4, images.texture( albedoImg ), "building binding 4 uses stylized texture" );
		assert.equal( b8, images.texture( envImg ), "binding 8 environmentImage stays original" );
		const waterGroup = createdBindGroups[1];
		assert.equal(
			waterGroup.entries.find( e => e.binding === 4 ).resource.texture,
			images.texture( waterImg ),
			"water binding 4 stays original"
		);

		// Portrait/Doll nativeTarget sibling binds original unstylized texture even while Muc Mai is active.
		createdBindGroups.length = 0;
		geometry.commands.singleSampled( [ buildingDraw ], true );
		const portraitB4 = createdBindGroups[0].entries.find( e => e.binding === 4 ).resource.texture;
		assert.equal( portraitB4, images.texture( albedoImg ), "portrait nativeTarget keeps original texture" );

		// Flip back to Default + clearStylized releases 100% stylized VRAM.
		geometry.sceneBindings( false, false, false );
		images.clearStylized();
		assert.equal( images.stylizedCount(), 0 );
		assert.equal( stylizer.stats().scratchActive, false );
		geometry.commands.release( buildingDraw );
		geometry.commands.release( waterDraw );
		images.commands.release( albedoImg );
		images.commands.release( envImg );
		images.commands.release( waterImg );
	} finally {
		geometry.dispose();
		images.dispose();
		envBuf.destroy();
	}
	assert.equal( gpu.live(), 0, "zero leaked GPU resources after geometry + images teardown" );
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
