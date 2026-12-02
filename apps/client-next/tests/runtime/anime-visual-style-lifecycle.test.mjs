/*
===========================================================================

anime-visual-style-lifecycle.test.mjs - Anime v1 1-pass MRT composite,
UV-space pre-filter Pass B2 skip on terrain/foliage, cross-mode isolation
with Default and Muc Mai (0 VRAM leak across 5 cycles), and anime-shader
Stage 1 invariants

===========================================================================
*/
import "../helpers/native-source-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createStrictGpu, GPU_BUFFER_USAGE, GPU_TEXTURE_USAGE } from "../helpers/strict-gpu.mjs";
globalThis.GPUBufferUsage ??= /** @type {any} */ (GPU_BUFFER_USAGE);
globalThis.GPUTextureUsage ??= /** @type {any} */ (GPU_TEXTURE_USAGE);
const { createVisualStyle } = await import( "../../src/engine/runtime/renderer/device/visual-style.ts" );
const { createTextureStylizer } = await import( "../../src/engine/runtime/renderer/device/texture-stylizer.ts" );
const { createMucMaiOverrides } = await import( "../../src/engine/runtime/renderer/device/muc-mai-overrides.ts" );
const {
	ANIME_OVERRIDE_REGISTRY,
	createAnimeOverrides
} = await import( "../../src/engine/runtime/renderer/device/anime-overrides.ts" );
const { createImages } = await import( "../../src/engine/runtime/renderer/device/images.ts" );
const { createGeometryResources } = await import( "../../src/engine/runtime/renderer/device/geometry.ts" );
const { animeGeometrySource, animeSkyShaderSource } = await import(
	"../../src/engine/runtime/renderer/device/anime-shader.ts"
);

test("Anime v1 1-pass composite packs Anime Look Bible uniforms, zero Xuan paper grain, isolates pipelines, and leaks 0 resources across 5 cross-mode cycles (Default <-> Anime <-> Muc Mai)", () => {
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
	const depth = gpu.device.createTexture( { label: "depth", size: [ 32, 32 ] } );
	const depthView = depth.createView();
	const baselineLive = gpu.live();
	const camera = /** @type {any} */ ({
		eye: [ 0, 50, -80 ],
		target: [ 0, 14.2, 0 ],
		fov: Math.PI / 3,
		near: 1,
		far: 3500,
		follow: { yaw: 0, pitch: 0.15, distance: 80 }
	});
	function encode( draw ) {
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
		const animeFirst = stage.prepare( 32, 32, "anime", camera, [ 0.72, 0.86, 0.96 ], 32, 32, false, [
			0.6,
			0.6,
			0.6
		] );
		assert.ok( animeFirst?.normalMatView );
		assert.equal( pipelines.length, 1, "strictly 1 anime composite pipeline compiled lazily" );
		assert.equal( shaders.length, 1 );
		assert.equal( shaders[0].label, "visual-style-anime-composite" );
		const wgsl = String( shaders[0].code ?? "" );
		assert.ok( !wgsl.includes( "select(0.0, 0.90" ), "zero binary 1px select aliasing" );
		assert.ok( wgsl.includes( "applySelectiveAnimeSaturation" ), "has Selective Anime Saturation" );
		assert.ok( wgsl.includes( "1.0 - coolShadowKeep" ), "blueTileBoost excludes cool lavender stone shadows" );
		assert.ok( wgsl.includes( "coolContactColor" ), "has Cool Contact Shadow" );
		assert.ok( !wgsl.includes( "paperFiber" ), "zero Xuan paper fiber in Anime composite" );

		const u = writes[0].data;
		assert.ok( Math.abs( u[7] - 0.042 ) < 1e-5, "blackFloor = 0.042" );
		assert.ok( Math.abs( u[8] - 0.985 ) < 1e-5, "whiteCeiling = 0.985" );
		assert.ok( u[9] >= 0.82 && u[9] <= 0.94, "stone saturation in 0.82-0.94" );
		assert.equal( u[10], 0.0, "paperGrainAmp = 0.000" );
		assert.equal( u[16], 1.0, "characterInkWeight = 1.00" );
		assert.ok( u[17] >= 0.75 && u[17] <= 0.85, "buildingInkWeight in 0.75-0.85" );
		assert.ok( u[18] >= 0.25 && u[18] <= 0.35, "terrainInkWeight in 0.25-0.35" );
		assert.ok( u[19] <= 0.06 + 1e-6, "foliageInkWeight <= 0.06" );
		assert.ok( Math.abs( u[20] - 50.0 ) < 1e-4 && Math.abs( u[21] - 105.0 ) < 1e-4, "edge fade 50..105m" );
		assert.ok( u[23] >= 0.32 && u[23] <= 0.40, "charContactShadow in 0.32-0.40" );
		assert.ok(
			Math.abs( u[28] - 28.0 ) < 1e-4 && Math.abs( u[29] - 100.0 ) < 1e-4 && Math.abs( u[30] - 280.0 ) < 1e-4,
			"mist curve 28/100/280m"
		);
		assert.ok( Math.abs( u[31] - 0.62 ) < 1e-5, "mistMax = 0.62" );
		assert.ok( u[47] >= 0.18 && u[47] <= 0.24, "pillarContactShadow in 0.18-0.24" );
		assert.ok( u[53] >= 0.30 && u[53] <= 0.38, "foliageMistFloor in 0.30-0.38" );

		encode( animeFirst );
		assert.deepEqual( passes.map( p => p.label ), [ "visual-style-composite" ], "strictly 1 pass" );

		// 5 cross-mode cycles: Default -> Anime -> Muc Mai -> Anime -> Default (0 leaked GPU resources).
		for ( let c = 0; c < 5; c++ ) {
			assert.equal( stage.prepare( 32, 32, "default", camera ), undefined );
			assert.equal( gpu.live(), baselineLive, `cycle ${c}: Default frees all targets & uniform buffer` );
			const dAnime = stage.prepare( 32, 32, "anime", camera, [ 0.72, 0.86, 0.96 ] );
			assert.ok( dAnime );
			encode( dAnime );
			const dMucMai = stage.prepare( 32, 32, "muc-mai", camera, [ 0.85, 0.82, 0.78 ] );
			assert.ok( dMucMai );
			encode( dMucMai );
			const dAnime2 = stage.prepare( 32, 32, "anime", camera, [ 0.72, 0.86, 0.96 ] );
			assert.ok( dAnime2 );
			encode( dAnime2 );
			assert.equal( gpu.live(), baselineLive + 3 );
		}
		assert.equal( stage.prepare( 32, 32, "default", camera ), undefined );
		assert.equal( gpu.live(), baselineLive );
		assert.equal( pipelines.length, 2, "only 1 anime + 1 muc-mai composite pipeline compiled across all toggles" );
	} finally {
		stage.dispose();
		output.destroy();
		depth.destroy();
	}
	assert.equal( gpu.live(), 0 );
});

test("Anime UV pre-filter skips Pass B2 on terrain & foliage, isolates overrides from Muc Mai, leaks 0 VRAM across 5 cross-mode switches, and anime-shader satisfies Stage 1 invariants", async () => {
	assert.equal( ANIME_OVERRIDE_REGISTRY.length, 0, "Stage 1 anime override registry starts empty awaiting Gate T0" );

	const gpu = createStrictGpu(), passLabels = [], shaders = [];
	const device = {
		...gpu.device,
		createShaderModule( descriptor ) {
			shaders.push( descriptor );
			return gpu.device.createShaderModule();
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
	const mipSampler = device.createSampler();
	const mipPipeline = device.createRenderPipeline();
	const envBuf = device.createBuffer( { label: "env", size: 448 } );
	const mucMaiFetches = [];
	const animeFetches = [];
	const mucMaiDeferred = [];

	const plazaPath = "/assets/images/Map_extracted/tile2d/c_marble_jang_02.texture";
	const grassPath = "/assets/images/Map_extracted/tile2d/c_grass_hmfld_03.texture";
	const mucMaiOv = createMucMaiOverrides(
		[
			{
				group: "M01",
				slotName: "01-jangan-plaza-stone",
				assetPath: plazaPath,
				preserveAlpha: false,
				url: "/src/muc-mai-overrides/plaza.png"
			}
		],
		( url, signal ) => {
			mucMaiFetches.push( { url, aborted: () => signal.aborted } );
			return new Promise( ( resolve, reject ) => {
				signal.addEventListener( "abort", () => reject( new Error( "aborted" ) ) );
				mucMaiDeferred.push( { resolve, reject } );
			} );
		}
	);
	const animeOv = createAnimeOverrides( ANIME_OVERRIDE_REGISTRY, url => {
		animeFetches.push( url );
		return Promise.reject( new Error( "unexpected anime fetch in Stage 1" ) );
	} );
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
		stylizer,
		overridesByStyle: {
			"muc-mai": mucMaiOv,
			anime: animeOv
		}
	} );
	const geometry = createGeometryResources(
		/** @type {any} */ (device),
		() => /** @type {any} */ (device),
		error => {
			throw error;
		},
		() => /** @type {any} */ (mipPipeline),
		images.leases,
		/** @type {any} */ (mipSampler),
		/** @type {any} */ (mipSampler),
		/** @type {any} */ (envBuf)
	);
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
		const plazaImg = images.commands.upload(
			/** @type {any} */ ({ width: 128, height: 128 }),
			undefined,
			true,
			plazaPath
		);
		const grassImg = images.commands.upload(
			/** @type {any} */ ({ width: 128, height: 128 }),
			undefined,
			true,
			grassPath
		);
		const drawPlaza = geometry.commands.upload( baseGeo, plazaImg );
		const drawGrass = geometry.commands.upload( baseGeo, grassImg );
		const baselineLive = gpu.live();

		images.setVisualStyle( "anime" );
		passLabels.length = 0;
		geometry.sceneBindings( false, false, "anime" );
		assert.equal( mucMaiFetches.length, 0, "Anime mode NEVER triggers Muc Mai override fetches" );
		assert.equal( animeFetches.length, 0, "Stage 1 empty Anime override registry triggers 0 fetches" );
		assert.equal( images.styleStats().l2VramBytes, 0 );
		assert.equal(
			passLabels.filter( l => l === "texture-stylizer-pass-b2" ).length,
			1,
			"Anime runs Pass B2 only on architecture, strictly skipping terrain grass"
		);
		const animeInkShader = shaders.find( s =>
			String( s.label ?? "" ).startsWith( "texture-stylizer-interior-ink-anime|" )
		);
		assert.ok(
			animeInkShader && String( animeInkShader.code ).includes( "#2B253A" ),
			"Anime Pass B2 uses #2B253A"
		);

		for ( let c = 0; c < 5; c++ ) {
			images.clearStylized();
			images.setVisualStyle( "muc-mai" );
			geometry.sceneBindings( false, false, "muc-mai" );
			assert.equal( mucMaiFetches.length, c + 1, "Muc Mai activates its own overrides" );

			images.clearStylized();
			assert.equal(
				mucMaiFetches.at( -1 ).aborted(),
				true,
				"switching Muc Mai -> Anime aborts in-flight Muc Mai fetch"
			);
			assert.equal( gpu.live(), baselineLive, `cycle ${c}: 0 VRAM retained before entering Anime` );

			images.setVisualStyle( "anime" );
			geometry.sceneBindings( false, false, "anime" );
			assert.equal( mucMaiFetches.length, c + 1, "entering Anime triggers 0 Muc Mai fetches" );

			images.setVisualStyle( "default" );
			geometry.sceneBindings( false, false, "default" );
			images.clearStylized();
			assert.equal( images.styleStats().l1VramBytes, 0 );
			assert.equal( images.styleStats().l2VramBytes, 0 );
			assert.equal( gpu.live(), baselineLive, `cycle ${c}: Default leaks 0 GPU resources` );
		}

		geometry.commands.release( drawPlaza );
		geometry.commands.release( drawGrass );
		images.commands.release( plazaImg );
		images.commands.release( grassImg );
	} finally {
		geometry.dispose();
		images.dispose();
		envBuf.destroy();
	}
	assert.equal( gpu.live(), 0 );

	const geoSrc = animeGeometrySource( false, true );
	const albedoSamples = geoSrc.match( /textureSample\(\s*albedo\s*,/g ) ?? [];
	assert.equal( albedoSamples.length, 3, "each shader branch executes strictly 1 tap textureSample on albedo" );
	assert.ok( geoSrc.includes( "anCelShade" ), "has 2-3 band soft cel-shading" );
	assert.ok( geoSrc.includes( "anCompressObjectLightmap" ), "has soft objectLightmap compression >1.25 / <=1.48" );
	assert.ok(
		geoSrc.includes( "specBand" ) && geoSrc.includes( "rimBoost" ),
		"has crisp anime specular & sunlit rim"
	);
	assert.ok( geoSrc.includes( "rotXZ" ), "has world-space rotated XZ grass variation" );
	assert.ok( !geoSrc.includes( "1.14, 1.28, 0.90" ), "grassCleanLift stays balanced without neon lime blowout" );
	assert.ok(
		!geoSrc.includes( "charHi" ) && !geoSrc.includes( "stoneRelief" ) && !geoSrc.includes( "hiMul" ),
		"zero v4/v4.1 hacks"
	);
	const skySrc = animeSkyShaderSource( true );
	assert.ok(
		skySrc.includes( "anFbm3" ) && skySrc.includes( "anCumulusSdf" ) && skySrc.includes( "moonDisc" ),
		"sculptural hole-free cumulus sky + night stars/moon"
	);
});
