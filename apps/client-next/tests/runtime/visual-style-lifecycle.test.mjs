/*
===========================================================================

visual-style-lifecycle.test.mjs - Muc Mai v6 1-pass MRT owner, UV-space
texture stylizer (2x sharp upscale <=96MB + Pass B2 interior ink + 5 presets),
Tier-2 HD override lazy loader (bypassStylizer=true, 0-overhead Default,
hot-swap, 100% clearStylized retirement), geometry classification, ink-wash
shader invariants, frame pass order, pipeline writeMask, and glyph checks

===========================================================================
*/
import "../helpers/native-source-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createStrictGpu, GPU_BUFFER_USAGE, GPU_TEXTURE_USAGE } from "../helpers/strict-gpu.mjs";
const { createVisualStyle } = await import( "../../src/engine/runtime/renderer/device/visual-style.ts" );
const {
	createTextureStylizer,
	estimateTextureVramBytes,
	STYLIZED_VRAM_CAP_BYTES
} = await import( "../../src/engine/runtime/renderer/device/texture-stylizer.ts" );
const {
	createMucMaiOverrides,
	MUC_MAI_OVERRIDE_REGISTRY
} = await import( "../../src/engine/runtime/renderer/device/muc-mai-overrides.ts" );
const { createImages } = await import( "../../src/engine/runtime/renderer/device/images.ts" );
const { createGeometryResources, geometryPipelineState, stylizePresetFor } = await import(
	"../../src/engine/runtime/renderer/device/geometry.ts"
);
const { inkWashGeometrySource } = await import( "../../src/engine/runtime/renderer/device/ink-wash-shader.ts" );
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

test("Default owns nothing, muc-mai v6 allocates 1-pass MRT targets + optional MSAA lazily, packs v6 uniforms, uses AA ink, and leaks zero resources across 5 toggles", () => {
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
	const baselineLive = gpu.live();
	const camera = /** @type {any} */ ({
		eye: [ 0, 50, -80 ],
		target: [ 0, 14.2, 0 ],
		fov: Math.PI / 3,
		near: 1,
		far: 3500,
		follow: { yaw: 0, pitch: 0.15, distance: 80 }
	});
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
		assert.ok( first?.normalMatView, "muc-mai v6 exposes MRT normalMatView" );
		assert.equal( first.msaaNormalMatView, undefined );
		assert.equal( pipelines.length, 1, "strictly 1 composite pipeline" );
		assert.equal( shaders.length, 1, "strictly 1 composite shader" );
		// Verify zero binary 1px select(0.0, 0.90) aliasing and zero screen-space bilateral/cleanse.
		const wgsl = String( shaders[0].code ?? "" );
		assert.ok( !wgsl.includes( "select(0.0, 0.90" ), "no binary 1px silhouette select" );
		assert.ok( wgsl.includes( "applySelectiveLacquerSaturation" ), "has Selective Lacquer Saturation" );
		assert.ok( wgsl.includes( "edgeCoverage" ), "has 3x3 subpixel AA coverage" );
		assert.ok( wgsl.includes( "CONTACT_SEPIA" ), "has Soft Contact Shadow" );
		assert.equal( gpu.live(), baselineLive + 3, "only sceneColor, normalMat, and uniformBuffer allocated" );

		// Verify v6 Art Direction uniforms.
		const u = writes[0].data;
		assert.ok( Math.abs( u[0] - 0.1 ) < 1e-5, "near in metres" );
		assert.ok( Math.abs( u[1] - 350.0 ) < 1e-4, "far in metres" );
		assert.ok( u[9] >= 0.45 && u[9] <= 0.58, "base stone saturation in 0.45-0.58" );
		assert.ok( u[10] <= 0.018 + 1e-6, "paperGrainAmp <= 0.018" );
		assert.ok( u[19] <= 0.06 + 1e-6, "foliageInkWeight <= 0.06" );
		assert.ok( Math.abs( u[20] - 55.0 ) < 1e-4, "edgeFadeStart = 55m" );
		assert.ok( Math.abs( u[21] - 110.0 ) < 1e-4, "edgeFadeEnd = 110m" );
		assert.ok( u[23] >= 0.30 && u[23] <= 0.38, "charContactShadow in 0.30-0.38" );
		assert.ok(
			Math.abs( u[28] - 26.0 ) < 1e-4 && Math.abs( u[29] - 90.0 ) < 1e-4 && Math.abs( u[30] - 290.0 ) < 1e-4
		);
		assert.ok( Math.abs( u[31] - 0.65 ) < 1e-5, "mistMax = 0.65" );
		assert.ok( Math.abs( u[39] - 5.0 ) < 1e-4, "camPosYMeters = 5.0m" );
		assert.ok( Math.abs( u[43] - 0.0 ) < 1e-4, "groundRefYMeters = 0.0m" );
		assert.ok( u[47] >= 0.18 && u[47] <= 0.24, "pillarContactShadow in 0.18-0.24" );
		assert.ok( u[48] >= 0.88 && u[48] <= 1.02, "red lacquer sat in 0.88-1.02" );
		assert.ok( u[49] >= 0.85 && u[49] <= 1.00, "gold lacquer sat in 0.85-1.00" );
		assert.ok( u[50] >= 0.82 && u[50] <= 0.96, "blue roof sat in 0.82-0.96" );
		assert.ok( u[51] >= 0.76 && u[51] <= 0.88, "skin/wood sat in 0.76-0.88" );
		assert.ok( u[52] >= 0.58 && u[52] <= 0.72, "green foliage sat in 0.58-0.72" );
		assert.ok( u[53] >= 0.35 && u[53] <= 0.45, "foliageMistFloor in 0.35-0.45" );

		const timedPasses = [];
		const fakeTiming = {
			pass( name ) {
				timedPasses.push( name );
				return { querySet: {}, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 };
			}
		};
		encode( first, depthViewA, fakeTiming );
		assert.deepEqual( passes.map( p => p.label ), [ "visual-style-composite" ], "exactly 1 post-process pass" );
		assert.deepEqual( timedPasses, [ "visual-style-composite" ] );
		assert.equal( bindGroups.length, 1 );

		// Steady-state frames reuse bind group and skip identical uniform writes.
		encode( stage.prepare( 32, 32, "muc-mai", camera, [ 0.85, 0.82, 0.78 ] ), depthViewA );
		assert.equal( bindGroups.length, 1 );
		assert.equal( writes.length, 1 );

		// MSAA 4x allocates transient msaaNormalMat cleanly (+1 texture) and resize retires it.
		const msaaDraw = stage.prepare( 32, 32, "muc-mai", camera, [ 0.85, 0.82, 0.78 ], 32, 32, true );
		assert.ok( msaaDraw?.msaaNormalMatView );
		assert.equal( gpu.live(), baselineLive + 4 );
		const resized = stage.prepare( 64, 64, "muc-mai", camera, [ 0.85, 0.82, 0.78 ], 64, 64, false );
		assert.throws( () => encode( first, depthViewA ), /Stale visual style target/ );
		assert.equal( gpu.live(), baselineLive + 3 );
		encode( resized, depthViewB );
		assert.equal( pipelines.length, 1 );

		// 5 consecutive toggle cycles leak 0 GPU resources.
		for ( let cycle = 0; cycle < 5; cycle++ ) {
			assert.equal( stage.prepare( 64, 64, "default", camera ), undefined );
			assert.equal( gpu.live(), baselineLive, `cycle ${cycle}: Default frees all visual-style resources` );
			const active = stage.prepare( 64, 64, "muc-mai", camera, [ 0.85, 0.82, 0.78 ] );
			assert.ok( active );
			assert.equal( gpu.live(), baselineLive + 3 );
			encode( active, depthViewB );
		}
		assert.equal( stage.prepare( 64, 64, "default", camera ), undefined );
		assert.equal( gpu.live(), baselineLive );
	} finally {
		stage.dispose();
		output.destroy();
		depthA.destroy();
		depthB.destroy();
	}
	assert.equal( gpu.live(), 0 );
	assert.throws( () => stage.prepare( 32, 32, "muc-mai", camera ), /Visual style owner disposed/ );
});

test("texture-stylizer v6 upscales 17-256px 2x (<=512px), enforces VRAM cap fallback to 1x, runs Pass B2 only on non-foliage, supports bypassStylizer, and leaks 0 VRAM across 5 toggles", () => {
	const gpu = createStrictGpu(), shaders = [], pipelines = [], createdTextures = [], passLabels = [], mipCalls = [];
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
		createTexture( descriptor ) {
			const tex = gpu.device.createTexture( descriptor );
			createdTextures.push( { tex, descriptor } );
			return tex;
		},
		createCommandEncoder( descriptor ) {
			const enc = gpu.device.createCommandEncoder( descriptor );
			return {
				...enc,
				beginRenderPass( passDesc ) {
					passLabels.push( passDesc.label );
					return enc.beginRenderPass( passDesc );
				}
			};
		}
	};
	const mipSampler = gpu.device.createSampler();
	const mipPipeline = gpu.device.createRenderPipeline();
	// Hard cap allows 2x on 64->128 + 256->512, then forces 1x fallback on the next 256x256.
	const smallCap = estimateTextureVramBytes( 128, 128, 1 ) + estimateTextureVramBytes( 512, 512, 1 ) +
		estimateTextureVramBytes( 256, 256, 1 ) + 1024;
	const stylizer = createTextureStylizer(
		/** @type {any} */ (device),
		() => /** @type {any} */ (device),
		( _encoder, texture, levels, layers ) => {
			mipCalls.push( { texture, levels, layers } );
		},
		undefined,
		undefined,
		smallCap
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
		assert.ok( STYLIZED_VRAM_CAP_BYTES <= 96 * 1024 * 1024, "default cap <= 96 MB" );
		const fakeBitmap = ( width, height ) => /** @type {any} */ ({ width, height });
		const tiny = images.commands.upload( fakeBitmap( 16, 16 ) );
		const small = images.commands.upload( fakeBitmap( 64, 64 ) );
		const medA = images.commands.upload( fakeBitmap( 256, 256 ) );
		const medB = images.commands.upload( fakeBitmap( 256, 256 ) );
		const large = images.commands.upload( fakeBitmap( 512, 512 ) );
		const baselineLive = gpu.live();

		// Default: 0 compile, 0 stylized VRAM.
		assert.equal( shaders.length, 0 );
		assert.equal( images.stylizedCount(), 0 );
		assert.equal( stylizer.stats().vramBytes, 0 );

		const stylizedTex = images.leases.stylizedTexture;
		assert.ok( stylizedTex );
		// <= 16px skipped & bypassStylizer skips all passes without compiling shaders.
		assert.equal( stylizedTex( tiny, { preset: "architecture", clamped: false } ), images.texture( tiny ) );
		assert.equal(
			stylizedTex( medA, { preset: "architecture", clamped: false, bypassStylizer: true } ),
			images.texture( medA ),
			"bypassStylizer=true returns original texture without running stylizer"
		);
		assert.equal( shaders.length, 0, "bypassStylizer compiles zero stylizer shaders" );
		assert.equal( images.styleStats().overrideBypassCount, 1 );

		// Batched stylize: 64->128 (2x foliage, no Pass B2), 256->512 (2x arch, Pass A+B1+B2), 256->256 (1x cap fallback).
		const submitsBefore = gpu.log.filter( e => e.startsWith( "submit " ) ).length;
		images.beginStylizeBatch();
		passLabels.length = 0;
		const sFoliage = stylizedTex( small, { preset: "foliage", clamped: false, cutoutAlpha: true } );
		assert.ok( !passLabels.includes( "texture-stylizer-pass-b2" ), "foliage skips Pass B2 interior ink" );

		passLabels.length = 0;
		const sArch = stylizedTex( medA, { preset: "architecture", clamped: false } );
		assert.deepEqual(
			passLabels,
			[ "texture-stylizer-pass-a", "texture-stylizer-pass-b1", "texture-stylizer-pass-b2" ],
			"architecture runs Pass A -> Pass B1 (Kuwahara) -> Pass B2 (Interior Ink)"
		);

		const sFallback = stylizedTex( medB, { preset: "character", clamped: false } );
		assert.equal( stylizedTex( medA, { preset: "architecture", clamped: false } ), sArch, "repeat hits cache" );
		images.endStylizeBatch();

		const submitsAfter = gpu.log.filter( e => e.startsWith( "submit " ) ).length;
		assert.equal( submitsAfter - submitsBefore, 1, "entire batch lands in 1 queue.submit" );
		assert.equal( stylizer.stats().scratchActive, false, "all transient scratch textures retired" );
		assert.equal( gpu.live(), baselineLive + 3, "zero lingering scratch VRAM" );

		const dimsOf = tex => createdTextures.find( r => r.tex === tex )?.descriptor.size;
		assert.deepEqual( dimsOf( sFoliage ), [ 128, 128, 1 ], "64x64 upscaled 2x -> 128x128" );
		assert.deepEqual( dimsOf( sArch ), [ 512, 512, 1 ], "256x256 upscaled 2x -> 512x512" );
		assert.deepEqual( dimsOf( sFallback ), [ 256, 256, 1 ], "exceeding cap falls back cleanly to 1x (256x256)" );
		assert.equal( stylizer.stats().upscaled2xCount, 2 );
		assert.equal( stylizer.stats().fallback1xCount, 1 );
		assert.ok( stylizer.stats().vramBytes <= smallCap, "strict VRAM ceiling respected" );

		// 5 consecutive toggle cycles Default <-> Muc Mai leak 0 VRAM and reset vramBytes to 0.
		for ( let cycle = 0; cycle < 5; cycle++ ) {
			images.clearStylized();
			assert.equal( images.stylizedCount(), 0 );
			assert.equal( stylizer.stats().vramBytes, 0 );
			assert.equal( gpu.live(), baselineLive, `cycle ${cycle}: 0 leaked stylized VRAM` );
			images.beginStylizeBatch();
			const sLarge = stylizedTex( large, { preset: "terrain", clamped: false } );
			assert.deepEqual( dimsOf( sLarge ), [ 512, 512, 1 ], ">=512px stays 1x" );
			images.endStylizeBatch();
		}
		images.clearStylized();
		assert.equal( gpu.live(), baselineLive );
	} finally {
		images.dispose();
	}
	assert.equal( gpu.live(), 0 );
});

test("Tier-2 HD override registry covers 11 groups (M01-M11) with 21 unique HD URLs + M01/M06/M07 aliases, deduplicates fetch & GPUTexture per canonical URL, and retires 100% VRAM across 5 toggles", async () => {
	const groups = new Set( MUC_MAI_OVERRIDE_REGISTRY.map( e => e.group ) );
	assert.deepEqual(
		[ ...groups ].sort(),
		[ "M01", "M02", "M03", "M04", "M05", "M06", "M07", "M08", "M09", "M10", "M11" ]
	);
	assert.equal(
		MUC_MAI_OVERRIDE_REGISTRY.length,
		36,
		"registry maps 21 canonical paths + 8 0x60a6 M06/M07 aliases + 7 Jangan M01 marble aliases"
	);
	assert.equal(
		MUC_MAI_OVERRIDE_REGISTRY.filter( e => e.group === "M08" ).length,
		2,
		"M08 foliage stays locked 1:1 with zero aliasing"
	);
	const liveOverrides = createMucMaiOverrides();
	assert.equal( liveOverrides.stats().configuredGroups, 11 );
	assert.equal( liveOverrides.stats().configuredPaths, 36 );
	assert.equal( liveOverrides.stats().activeUrls, 21, "all 21 unique Tier-2 HD override PNG URLs are active" );
	assert.equal(
		liveOverrides.lookup( "/assets/images/Map_extracted/tile2d/c_grass_fld_03.texture" )?.group,
		"M06"
	);
	assert.equal(
		liveOverrides.lookup( "/assets/images/Map_extracted/tile2d/c_grass_fld_04.texture" )?.group,
		"M07"
	);
	const marble02Url = liveOverrides.lookup( "/assets/images/Map_extracted/tile2d/c_marble_jang_02.texture" )?.url;
	const marble09Url = liveOverrides.lookup( "/assets/images/Map_extracted/tile2d/c_marble_jang_09.texture" )?.url;
	assert.ok( marble02Url && marble09Url && marble02Url !== marble09Url );
	assert.equal(
		liveOverrides.lookup( "/assets/images/Map_extracted/tile2d/c_marble_jang_07_1.texture" )?.url,
		marble09Url,
		"c_marble_jang_07_1 aliases to c_marble_jang_09"
	);
	for ( const suffix of [ "01", "04", "06", "07", "08", "08_1" ] ) {
		assert.equal(
			liveOverrides.lookup( `/assets/images/Map_extracted/tile2d/c_marble_jang_${suffix}.texture` )?.url,
			marble02Url,
			`c_marble_jang_${suffix} aliases to c_marble_jang_02`
		);
	}
	assert.equal(
		liveOverrides.lookup( "/assets/images/Map_extracted/tile2d/c_marble_jang_05.texture" ),
		undefined,
		"c_marble_jang_05 stays raw (not aliased)"
	);
	assert.equal(
		liveOverrides.lookup( "/assets/images/Map_extracted/tile2d/c_marble_jang_10.texture" ),
		undefined,
		"c_marble_jang_10 stays raw (not aliased)"
	);
	for (
		const path of [
			"/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate07.texture",
			"/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate06.texture",
			"/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_gate08.texture",
			"/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_stair.texture",
			"/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_wall01.texture",
			"/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_wall02.texture",
			"/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_wall03.texture",
			"/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan_enter/cj_wall05.texture"
		]
	) {
		assert.ok( liveOverrides.lookup( path )?.url, `Wave 2 ${path} is registered` );
	}
	const uniquePngDims = new Map();
	for ( const entry of MUC_MAI_OVERRIDE_REGISTRY ) {
		assert.ok( entry.url, `${entry.group} ${entry.assetPath} has active static URL` );
		const pngPath = fileURLToPath( entry.url );
		assert.ok( fs.existsSync( pngPath ), `${entry.group} PNG exists at ${pngPath}` );
		const header = fs.readFileSync( pngPath ).subarray( 0, 24 );
		assert.equal( header.readUInt32BE( 0 ), 0x89504e47, `${entry.group} is a valid PNG` );
		const w = header.readUInt32BE( 16 );
		const h = header.readUInt32BE( 20 );
		assert.ok(
			(w === 256 || w === 512) && (h === 256 || h === 512) && Math.max( w, h ) === 512,
			`${entry.group} dimensions ${w}x${h} match HD Wave 1/2 spec`
		);
		uniquePngDims.set( entry.url, [ w, h ] );
	}
	assert.equal( uniquePngDims.size, 21 );
	let totalUniqueL2Bytes = 0;
	for ( const [w, h] of uniquePngDims.values() ) totalUniqueL2Bytes += estimateTextureVramBytes( w, h, 1 );
	assert.ok( totalUniqueL2Bytes <= 32 * 1024 * 1024, `all 21 unique PNGs VRAM (${totalUniqueL2Bytes} B) <= 32 MB` );
	liveOverrides.dispose();

	const gpu = createStrictGpu();
	const device = gpu.device;
	const mipSampler = device.createSampler();
	const mipPipeline = device.createRenderPipeline();
	const envBuf = device.createBuffer( { label: "env", size: 448 } );
	const fetchUrls = [];
	const deferred = [];
	const mipUploads = [];
	const closedBitmaps = [];

	const testPathA = "/assets/images/Map_extracted/tile2d/c_marble_jang_02.texture";
	const testPathB = "/assets/images/Map_extracted/tile2d/c_marble_jang_04.texture";
	const testPathC = "/assets/images/Map_extracted/tile2d/c_marble_jang_08.texture";
	const sharedUrl = "/src/muc-mai-overrides/m01.png";
	const overrides = createMucMaiOverrides(
		[
			{
				group: "M01",
				slotName: "01-jangan-plaza-stone",
				assetPath: testPathA,
				preserveAlpha: false,
				url: sharedUrl
			},
			{
				group: "M01",
				slotName: "01-jangan-plaza-stone",
				assetPath: testPathB,
				preserveAlpha: false,
				url: sharedUrl
			},
			{
				group: "M01",
				slotName: "01-jangan-plaza-stone",
				assetPath: testPathC,
				preserveAlpha: false,
				url: sharedUrl
			}
		],
		( url, signal ) => {
			fetchUrls.push( { url, aborted: () => signal.aborted } );
			return new Promise( ( resolve, reject ) => {
				signal.addEventListener( "abort", () => reject( new Error( "aborted" ) ) );
				deferred.push( { resolve, reject } );
			} );
		}
	);
	const stylizer = createTextureStylizer(
		/** @type {any} */ (device),
		() => /** @type {any} */ (device),
		() => {}
	);
	let geometryRef = null;
	const createdBindGroups = [];
	const trackedDevice = {
		...device,
		createBindGroup( descriptor ) {
			createdBindGroups.push( descriptor );
			return device.createBindGroup( descriptor );
		}
	};
	const images = createImages( {
		current: () => /** @type {any} */ (trackedDevice),
		fail( error ) {
			throw error;
		},
		pipeline: () => /** @type {any} */ (mipPipeline),
		sampler: /** @type {any} */ (mipSampler),
		generateMips( tex, levels, layers ) {
			mipUploads.push( { tex, levels, layers } );
		},
		stylizer,
		overrides,
		onOverrideReady( img ) {
			geometryRef?.queueOverrideRebind( img );
		}
	} );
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
	geometryRef = geometry;
	const baseGeo = /** @type {any} */ ({
		world: true,
		positions: new Float32Array( [ 0, 0, 0, 1, 0, 0, 0, 1, 0 ] ),
		normals: new Float32Array( [ 0, 1, 0, 0, 1, 0, 0, 1, 0 ] ),
		uvs: new Float32Array( [ 0, 0, 1, 0, 0, 1 ] ),
		indices: new Uint32Array( [ 0, 1, 2 ] ),
		transform: new Float32Array( [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] ),
		material: { color: [ 1, 1, 1, 1 ], alphaCutoff: 0, blend: false, doubleSided: false, terrain: true }
	});
	try {
		const plazaImgA = images.commands.upload(
			/** @type {any} */ ({ width: 512, height: 512 }),
			undefined,
			true,
			testPathA
		);
		const plazaImgB = images.commands.upload(
			/** @type {any} */ ({ width: 512, height: 512 }),
			undefined,
			true,
			testPathB
		);
		const drawA = geometry.commands.upload( baseGeo, plazaImgA );
		const drawB = geometry.commands.upload( baseGeo, plazaImgB );
		const baselineLive = gpu.live();

		// Default: 0 fetches, 0 decodes, 0 VRAM.
		assert.equal( fetchUrls.length, 0, "Default performs zero Tier-2 fetches" );
		assert.equal( images.styleStats().l1VramBytes, 0 );
		assert.equal( images.styleStats().l2VramBytes, 0 );
		assert.equal( images.styleStats().overrideUniqueCount, 0 );

		// Enable Muc Mai: both aliased draws share 1 canonical URL -> strictly 1 fetch started!
		geometry.sceneBindings( false, false, "muc-mai" );
		assert.equal( fetchUrls.length, 1, "two aliased paths sharing one URL trigger strictly 1 fetch" );
		assert.equal( stylizer.stats().stylizedCount, 2, "Tier-1 renders immediately while Tier-2 loads" );
		const l1TexA = createdBindGroups.at( -2 ).entries.find( e => e.binding === 4 ).resource.texture;
		assert.notEqual( l1TexA, images.texture( plazaImgA ) );

		// Resolve single Tier-2 bitmap -> uploads ONCE with bypassStylizer=true, reclaims L1, shares 1 GPUTexture!
		const stylizeCountBefore = stylizer.stats().stylizedCount;
		mipUploads.length = 0;
		const fakeBitmap = /** @type {any} */ ({
			width: 512,
			height: 512,
			close() {
				closedBitmaps.push( this );
			}
		});
		deferred[0].resolve( fakeBitmap );
		await new Promise( r => setTimeout( r, 0 ) );

		const expectedSingleBytes = estimateTextureVramBytes( 512, 512, 1 );
		assert.equal(
			stylizer.stats().stylizedCount,
			stylizeCountBefore,
			"Tier-2 override NEVER re-runs Kuwahara stylizer"
		);
		assert.equal(
			images.styleStats().overrideUniqueCount,
			1,
			"strictly 1 unique GPUTexture allocated for both aliases"
		);
		assert.equal(
			images.styleStats().overrideActiveCount,
			2,
			"both aliased image entries bound to shared override"
		);
		assert.equal( images.styleStats().overrideBypassCount, 2, "overrideBypassCount recorded per bound entry" );
		assert.equal(
			images.styleStats().l1VramBytes,
			0,
			"temporary Tier-1 textures retired once Tier-2 replaces them"
		);
		assert.equal(
			images.styleStats().l2VramBytes,
			expectedSingleBytes,
			"L2 VRAM counts shared canonical-URL GPUTexture strictly ONCE"
		);
		assert.equal( closedBitmaps.length, 1, "decoded ImageBitmap closed after GPU upload" );
		assert.equal( mipUploads.filter( m => m.levels === 10 && m.layers === 1 ).length, 1, "mips generated once" );

		createdBindGroups.length = 0;
		geometry.beginFrame();
		assert.equal( createdBindGroups.length, 2, "beginFrame seamlessly hot-swaps both aliased draws" );
		const l2TexA = createdBindGroups[0].entries.find( e => e.binding === 4 ).resource.texture;
		const l2TexB = createdBindGroups[1].entries.find( e => e.binding === 4 ).resource.texture;
		assert.equal( l2TexA, l2TexB, "both aliased draws bind the exact same deduplicated GPUTexture" );
		assert.notEqual( l2TexA, l1TexA );
		assert.notEqual( l2TexA, images.texture( plazaImgA ) );

		// Late-arriving 3rd alias hits sharedOverrides immediately: 0 new fetch, 0 new GPUTexture, 0 Tier-1 work.
		const plazaImgC = images.commands.upload(
			/** @type {any} */ ({ width: 512, height: 512 }),
			undefined,
			true,
			testPathC
		);
		assert.ok( images.leases.stylizedTexture );
		const lateTexC = images.leases.stylizedTexture( plazaImgC, { preset: "architecture", clamped: false } );
		assert.equal( lateTexC, l2TexA, "late alias reuses cached shared GPUTexture immediately" );
		assert.equal( fetchUrls.length, 1, "late alias triggers 0 extra fetches" );
		assert.equal( images.styleStats().overrideUniqueCount, 1 );
		assert.equal( images.styleStats().overrideActiveCount, 3 );
		assert.equal( images.styleStats().l2VramBytes, expectedSingleBytes );

		// Releasing 1 alias keeps shared GPUTexture alive for remaining references.
		images.commands.release( plazaImgC );
		assert.equal( images.styleStats().overrideUniqueCount, 1 );
		assert.equal( images.styleStats().overrideActiveCount, 2 );
		assert.equal( images.styleStats().l2VramBytes, expectedSingleBytes );

		// Toggle back to Default x5 (including mid-flight cancel): 0 VRAM leak & 0 double-destroy!
		for ( let c = 0; c < 5; c++ ) {
			geometry.sceneBindings( false, false, "default" );
			images.clearStylized();
			assert.equal( images.styleStats().l1VramBytes, 0 );
			assert.equal( images.styleStats().l2VramBytes, 0 );
			assert.equal( images.styleStats().overrideUniqueCount, 0 );
			assert.equal( images.styleStats().overrideActiveCount, 0 );
			assert.equal( gpu.live(), baselineLive, `cycle ${c}: Default retires 100% L1 + L2 VRAM` );

			// Re-enable Muc Mai and cancel mid-flight before bitmap resolves (still 1 fetch for both aliases).
			geometry.sceneBindings( false, false, "muc-mai" );
			assert.equal( fetchUrls.length, c + 2 );
		}
		geometry.sceneBindings( false, false, "default" );
		images.clearStylized();
		assert.equal( fetchUrls.at( -1 ).aborted(), true, "clearStylized aborts pending Tier-2 fetch" );
		assert.equal( gpu.live(), baselineLive );

		geometry.commands.release( drawA );
		geometry.commands.release( drawB );
		images.commands.release( plazaImgA );
		images.commands.release( plazaImgB );
	} finally {
		geometry.dispose();
		images.dispose();
		envBuf.destroy();
	}
	assert.equal( gpu.live(), 0 );
});

test("geometry stylizePresetFor routes all 5 presets accurately, keeps binding 8 & portrait original, and inkWashGeometrySource satisfies v6 invariants", () => {
	const baseGeo = /** @type {any} */ ({
		world: true,
		positions: new Float32Array( [ 0, 0, 0, 1, 0, 0, 0, 1, 0 ] ),
		normals: new Float32Array( [ 0, 1, 0, 0, 1, 0, 0, 1, 0 ] ),
		uvs: new Float32Array( [ 0, 0, 1, 0, 0, 1 ] ),
		indices: new Uint32Array( [ 0, 1, 2 ] ),
		transform: new Float32Array( [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] )
	});
	const classify = ( overrides, assetPath, world = true, extraGeo = {} ) => {
		const geo = {
			...baseGeo,
			...extraGeo,
			world,
			material: { color: [ 1, 1, 1, 1 ], alphaCutoff: 0, blend: false, doubleSided: false, ...overrides }
		};
		return stylizePresetFor( geo, geometryPipelineState( geo.material ), assetPath );
	};

	assert.equal(
		classify( { terrain: true }, "/assets/images/Map_extracted/tile2d/c_grass_hmfld_03.texture" ),
		"terrain"
	);
	assert.equal(
		classify( { terrain: true }, "/assets/images/Map_extracted/tile2d/c_marble_jang_02.texture" ),
		"architecture",
		"Jangan plaza marble terrain gets architecture preset for crisp paving seams"
	);
	assert.equal( classify( { objectFade: true } ), "architecture" );
	assert.equal(
		classify( {}, "/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_pondfen02.texture" ),
		"architecture"
	);
	assert.equal(
		classify(
			{ alphaCutoff: 0.5 },
			"/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_jang_pondfen02.texture"
		),
		"architecture"
	);
	assert.equal( classify( {}, undefined, true, { bones: new Float32Array( 16 ) } ), "character" );
	assert.equal(
		classify(
			{ alphaCutoff: 0.5 },
			"/assets/world/outdoor/object-textures/prim/mtrl/nature/common/tre_bank_leaf.texture"
		),
		"foliage"
	);
	assert.equal(
		classify(
			{ blend: true, alphaCutoff: 0, depthWrite: false, textureStage: { colorOp: 4, alphaOp: 4 } },
			"/assets/world/outdoor/object-textures/prim/mtrl/nature/common/tre_maple01_leaf_green.texture"
		),
		"foliage",
		"alpha-blended tree canopies with ambient materialModifiers (textureStage, alphaRef=0, depthWrite=false) route to foliage & load M08 overrides"
	);
	assert.equal(
		classify(
			{ blend: true, alphaCutoff: 0, depthWrite: false, textureStage: { colorOp: 4, alphaOp: 4 } },
			"/assets/world/outdoor/object-textures/prim/mtrl/nature/common/tree/tre_bank_leaf.texture"
		),
		"foliage"
	);
	assert.equal(
		classify(
			{ blend: true, textureStage: { colorOp: 4, alphaOp: 4 } },
			"/assets/world/outdoor/object-textures/prim/mtrl/bldg/china/jangan01/cj_portal.texture"
		),
		null,
		"non-foliage textureStage materials remain excluded"
	);
	assert.equal( classify( { sharedPose: true, blend: true } ), "foliage" );
	assert.equal( classify( { alphaCutoff: 0.5 }, "/assets/world/bldg/shop_sign.texture" ), "signage" );
	assert.equal( classify( { water: true } ), null );
	assert.equal( classify( { sky: 1, blend: true } ), null );
	assert.equal( classify( { lightmap: true, blend: true } ), null );
	assert.equal( classify( { decal: true, blend: true } ), null );
	assert.equal( classify( { groundDecal: true, blend: true } ), null );
	assert.equal( classify( { deferredParticle: true, blend: true } ), null );
	assert.equal( classify( { blend: true, depthWrite: false } ), null );
	assert.equal(
		classify( { blend: true, blendPair: { source: D3DBLEND_SRCALPHA, destination: D3DBLEND_ONE } } ),
		null
	);
	assert.equal( classify( { objectFade: true }, undefined, false ), null );

	// Ink-wash shader invariants: exact 1-tap albedo, 3-band watercolor ramp, warm rim, world-space brushwork, 0 v4 hacks.
	const src = inkWashGeometrySource( false, true );
	const albedoSamples = src.match( /textureSample\(\s*albedo\s*,/g ) ?? [];
	// 1 in sky sun/moon/clouds branch + 1 in terrain branch + 1 in main object/character branch (each executes 1 tap).
	assert.equal( albedoSamples.length, 3, "each shader branch uses strictly 1 tap textureSample on albedo" );
	assert.ok( src.includes( "iwWatercolorRamp" ), "has 3-band soft watercolor ramp" );
	assert.ok( src.includes( "warmRim" ), "has warm rim light" );
	assert.ok( src.includes( "rotXZ" ), "has world-space rotated XZ brushwork on terrain" );
	assert.ok(
		!src.includes( "charHi" ) && !src.includes( "stoneRelief" ) && !src.includes( "hiMul" ),
		"zero v4/v4.1 hacks"
	);
});

test("createPipelines compiles zero stylized shaders at Default, lazily compiles muc-mai and anime independently, and sets writeMask: 0 on non-depth-writing MRT targets", async () => {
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
		shaders.every( s =>
			!String( s.label ?? "" ).startsWith( "ink-wash-" ) && !String( s.label ?? "" ).startsWith( "anime-" )
		)
	);

	const beforePipelines = pipelines.length;
	owner.geometry(
		{ blend: null, cull: true, depthWrite: true, depthCompare: "less-equal" },
		{ visualStyle: "muc-mai", styleMrt: true }
	);
	assert.equal( shaders.length, startupShaders + 1 );
	assert.equal( shaders.at( -1 ).label, "ink-wash-geometry-mrt" );
	assert.equal( pipelines[beforePipelines].fragment.targets.length, 2 );
	assert.equal( pipelines[beforePipelines].fragment.targets[1].writeMask, undefined );

	owner.geometry(
		{ blend: { source: 1, destination: 3 }, cull: false, depthWrite: false, depthCompare: "less-equal" },
		{ visualStyle: "muc-mai", styleMrt: true }
	);
	assert.equal( pipelines[beforePipelines + 1].fragment.targets[1].writeMask, 0 );

	const beforeAnime = pipelines.length;
	owner.geometry(
		{ blend: null, cull: true, depthWrite: true, depthCompare: "less-equal" },
		{ visualStyle: "anime", styleMrt: true }
	);
	assert.equal( shaders.length, startupShaders + 2 );
	assert.equal( shaders.at( -1 ).label, "anime-geometry-mrt" );
	assert.equal( pipelines[beforeAnime].fragment.targets.length, 2 );
	assert.equal( pipelines[beforeAnime].fragment.targets[1].writeMask, undefined );

	owner.geometry(
		{ blend: { source: 1, destination: 3 }, cull: false, depthWrite: false, depthCompare: "less-equal" },
		{ visualStyle: "anime", styleMrt: true }
	);
	assert.equal( pipelines[beforeAnime + 1].fragment.targets[1].writeMask, 0 );

	owner.sky( { visualStyle: "anime", styleMrt: true } );
	assert.equal( shaders.at( -1 ).label, "anime-sky-mrt" );
});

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

test("visualStyle attaches MRT normalMatView on main-pass, skips 2005 flares, composes MSAA/bloom/brightness, and runs BEFORE world labels and UI", () => {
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
	assert.deepEqual( passes.map( pass => pass.label ), [ "main-pass", "visual-style", "hud-after-flares" ] );
	assert.equal( passes[0].attachments.length, 2 );
	assert.equal( sampledDepth, "scene-depth" );
	assert.equal( passes[2].bundles, 2 );

	const msaaRec = recordingCommands();
	drawComposedFrame( msaaRec.commands, {
		msaa: { view: "msaa-color", depth: "msaa-depth", resolveDepth() {} },
		visualStyle: {
			view: "visual-view",
			normalMatView: "normal-mat-view",
			msaaNormalMatView: "msaa-normal-mat-view",
			encode( _encoder, output ) {
				msaaRec.passes.push( { label: "visual-style", color: output, attachments: [], bundles: 0 } );
			}
		}
	} );
	assert.equal( msaaRec.passes[0].attachments[1].resolveTarget, "normal-mat-view" );
});

test("Mực Mài composes Vietnamese horn and dot-below glyphs and Option Video tab applies cleanly", () => {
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
		"39": mk( 10, 0, 1, 3, 1, 9, 2 ),
		"46": mk( 20, 0, 1, 1, 1, 1, 3 ),
		"63": mk( 30, 0, 5, 8, 1, 8, 7 ),
		"77": mk( 40, 0, 7, 8, 1, 8, 9 ),
		"99": mk( 50, 0, 5, 7, 1, 7, 7 ),
		"105": mk( 60, 0, 1, 8, 1, 8, 3 ),
		"117": mk( 70, 0, 5, 7, 1, 7, 7 ),
		"224": mk( 80, 0, 5, 10, 1, 10, 7 )
	};
	const atlas = {
		image: "/assets/fonts/native-ui-font-atlas.png",
		atlasWidth: 100,
		atlasHeight: 20,
		fonts: { "0": { recordHeight: 11, ascent: 10, descent: 3, glyphs } }
	};
	assert.equal( drawableGlyph( glyphs, "ự" ), glyphs["117"] );
	const quads = expandTextRuns(
		titleText( atlas, "Mực Mài", [ 0, 0, 200, 20 ], [ 0, 0, 200, 20 ], [ 1, 1, 1, 1 ] )
	);
	assert.equal( quads.length, 9 );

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
		assets: { available: () => 0, request: () => 1, take: () => null, cancel: () => {} },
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
		assert.equal( saved.length, 0 );
		ui.event( { kind: "activate", id: "option-apply" } );
		assert.equal( saved[0].visualStyle, "muc-mai" );
		ui.event( { kind: "activate", id: "option-video-combo:-4" } );
		ui.event( { kind: "activate", id: "option-video-choice:-4:2" } );
		ui.event( { kind: "activate", id: "option-apply" } );
		assert.equal( saved[1].visualStyle, "anime" );
		ui.event( { kind: "activate", id: "option-default" } );
		ui.event( { kind: "activate", id: "option-ok" } );
		assert.equal( saved[2].visualStyle, "default" );
	} finally {
		ui.dispose();
	}
});
