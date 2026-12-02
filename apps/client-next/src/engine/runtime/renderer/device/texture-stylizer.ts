/*
===========================================================================

texture-stylizer.ts - UV-space GPU pre-filter for "Muc Mai v6" (Tier 1)

Port-only, not native. Converts 3D world and character base albedo textures
once in UV space into clean painterly lacquer surfaces (rgba8unorm + full
mip chain), eliminating 2005 BC1/DXT compression grime and perspective
shimmer at 0.00 ms/frame gameplay cost:
  - Lazy pipeline/sampler init on first Muc Mai stylize (Default compiles
    nothing and allocates zero VRAM).
  - Tier-2 bypass: textures flagged bypassStylizer = true skip Pass A/B1/B2
    completely (zero double-filtering).
  - VRAM-guarded 2x Sharp Upscale: <=16px skipped; 17-256px upscaled 2x
    (<=512px) while total L1 stylized VRAM <= 96 MB hard cap; >=512px kept
    at 1x; exceeding the cap falls back to 1x automatically.
  - Mandatory pass order (Zero DXT Grime Guarantee):
      Pass A  (Structure Tensor, rgba16float scratch @ src dims)
      Pass B1 (2x Sharp Upscale + 8-sector Anisotropic Kuwahara + Lacquer
               Pigment Alignment -> rgba8unorm clean scratch @ dst dims)
      Pass B2 (Structural Interior Ink on the ALREADY-CLEAN Kuwahara output,
               sepia #2E241C, coherence aniso > 0.25, skipped for foliage)
  - beginBatch()/endBatch() collapses all stylize passes and mip generation
    into one GPU queue.submit and retires scratch VRAM cleanly afterward.

===========================================================================
*/
import { destroyNow, type Retire } from "./retirement";
import {
	buildInteriorInkWgsl,
	buildKuwaharaWgsl,
	STRUCTURE_TENSOR_WGSL,
	type StylizedMode,
	type StylizePreset
} from "./texture-stylizer-shaders";

export type { StylizedMode, StylizePreset };

export interface TextureStylizeOptions {
	readonly style?: StylizedMode;
	readonly preset: StylizePreset;
	readonly clamped: boolean;
	readonly cutoutAlpha?: boolean;
	readonly bypassStylizer?: boolean;
}

export interface TextureStylizerStats {
	readonly initialized: boolean;
	readonly scratchActive: boolean;
	readonly stylizedCount: number;
	readonly upscaled2xCount: number;
	readonly fallback1xCount: number;
	readonly bypassedCount: number;
	readonly vramBytes: number;
	readonly vramCapBytes: number;
	readonly batchSubmits: number;
	readonly singleSubmits: number;
}

// Hard Tier-1 stylized VRAM ceiling (96 MB / 91.55 MiB -> strictly <= 96 MB under decimal & binary).
export const STYLIZED_VRAM_CAP_BYTES = 96_000_000;

/*
================
estimateTextureVramBytes

RGBA8 mipmapped texture footprint: W * H * 4 * 1.333 * layers.
================
*/
export function estimateTextureVramBytes( width: number, height: number, layers: number ): number {
	return Math.ceil( width * height * 4 * (4 / 3) * Math.max( 1, layers ) );
}

/*
================
createTextureStylizer

Lazy UV-space GPU texture stylizer owned by device.ts and driven by images.ts.
Compiles zero pipelines and allocates zero VRAM while Visual stays Default.
================
*/
export function createTextureStylizer(
	created: GPUDevice,
	current: () => GPUDevice,
	encodeMips: ( encoder: GPUCommandEncoder, texture: GPUTexture, levels: number, layers: number ) => void,
	retire: Retire = destroyNow,
	noteSubmit?: () => void,
	vramCapBytes: number = STYLIZED_VRAM_CAP_BYTES
) {
	let tensorPipeline: GPURenderPipeline | null = null;
	const kuwaharaPipelines = new Map<string, GPURenderPipeline>();
	const inkPipelines = new Map<string, GPURenderPipeline>();
	let nearestRepeatSampler: GPUSampler | null = null;
	let nearestClampSampler: GPUSampler | null = null;
	let linearRepeatSampler: GPUSampler | null = null;
	let linearClampSampler: GPUSampler | null = null;

	// Exact-dimension transient scratch pools ensure exact repeat/clamp UV wrapping and zero
	// cross-bleed across mixed sizes within one batch, retired 100% at endBatch()/single submit.
	const scratchTensors = new Map<string, { readonly texture: GPUTexture; readonly view: GPUTextureView; }>();
	const scratchCleans = new Map<string, { readonly texture: GPUTexture; readonly view: GPUTextureView; }>();

	const textureBytes = new WeakMap<GPUTexture, number>();
	let vramBytes = 0;

	let batchDepth = 0;
	let batchEncoder: GPUCommandEncoder | null = null;
	let stylizedCount = 0;
	let upscaled2xCount = 0;
	let fallback1xCount = 0;
	let bypassedCount = 0;
	let batchSubmits = 0;
	let singleSubmits = 0;
	let disposed = false;

	/*
	================
	ensureBasePipelines
	================
	*/
	function ensureBasePipelines() {
		if ( tensorPipeline ) return;
		const tensorModule = created.createShaderModule( {
			label: "texture-stylizer-tensor",
			code: STRUCTURE_TENSOR_WGSL
		} );
		tensorPipeline = created.createRenderPipeline( {
			label: "texture-stylizer-tensor",
			layout: "auto",
			vertex: { module: tensorModule, entryPoint: "vs" },
			fragment: { module: tensorModule, entryPoint: "fs", targets: [ { format: "rgba16float" } ] },
			primitive: { topology: "triangle-list" }
		} );
		nearestRepeatSampler = created.createSampler( {
			minFilter: "nearest",
			magFilter: "nearest",
			addressModeU: "repeat",
			addressModeV: "repeat"
		} );
		nearestClampSampler = created.createSampler( {
			minFilter: "nearest",
			magFilter: "nearest",
			addressModeU: "clamp-to-edge",
			addressModeV: "clamp-to-edge"
		} );
		linearRepeatSampler = created.createSampler( {
			minFilter: "linear",
			magFilter: "linear",
			addressModeU: "repeat",
			addressModeV: "repeat"
		} );
		linearClampSampler = created.createSampler( {
			minFilter: "linear",
			magFilter: "linear",
			addressModeU: "clamp-to-edge",
			addressModeV: "clamp-to-edge"
		} );
	}

	/*
	================
	ensureKuwaharaPipeline
	================
	*/
	function ensureKuwaharaPipeline(
		style: StylizedMode,
		preset: StylizePreset,
		alphaWeighted: boolean
	): GPURenderPipeline {
		const key = `${style}|${preset}|${alphaWeighted ? "a" : "o"}`;
		let pipe = kuwaharaPipelines.get( key );
		if ( pipe ) return pipe;
		const module = created.createShaderModule( {
			label: `texture-stylizer-kuwahara-${key}`,
			code: buildKuwaharaWgsl( preset, alphaWeighted, style )
		} );
		pipe = created.createRenderPipeline( {
			label: `texture-stylizer-kuwahara-${key}`,
			layout: "auto",
			vertex: { module, entryPoint: "vs" },
			fragment: { module, entryPoint: "fs", targets: [ { format: "rgba8unorm" } ] },
			primitive: { topology: "triangle-list" }
		} );
		kuwaharaPipelines.set( key, pipe );
		return pipe;
	}

	/*
	================
	ensureInkPipeline
	================
	*/
	function ensureInkPipeline(
		style: StylizedMode,
		preset: StylizePreset,
		alphaWeighted: boolean
	): GPURenderPipeline {
		const key = `${style}|${preset}|${alphaWeighted ? "a" : "o"}`;
		let pipe = inkPipelines.get( key );
		if ( pipe ) return pipe;
		const module = created.createShaderModule( {
			label: `texture-stylizer-interior-ink-${key}`,
			code: buildInteriorInkWgsl( preset, alphaWeighted, style )
		} );
		pipe = created.createRenderPipeline( {
			label: `texture-stylizer-interior-ink-${key}`,
			layout: "auto",
			vertex: { module, entryPoint: "vs" },
			fragment: { module, entryPoint: "fs", targets: [ { format: "rgba8unorm" } ] },
			primitive: { topology: "triangle-list" }
		} );
		inkPipelines.set( key, pipe );
		return pipe;
	}

	/*
	================
	ensureTensorScratch
	================
	*/
	function ensureTensorScratch( gpu: GPUDevice, width: number, height: number ): GPUTextureView {
		const key = `${width}x${height}`;
		const existing = scratchTensors.get( key );
		if ( existing ) return existing.view;
		const texture = gpu.createTexture( {
			label: `texture-stylizer-scratch-tensor-${key}`,
			size: [ width, height ],
			format: "rgba16float",
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
		} );
		const view = texture.createView();
		scratchTensors.set( key, { texture, view } );
		return view;
	}

	/*
	================
	ensureCleanScratch
	================
	*/
	function ensureCleanScratch( gpu: GPUDevice, width: number, height: number ): GPUTextureView {
		const key = `${width}x${height}`;
		const existing = scratchCleans.get( key );
		if ( existing ) return existing.view;
		const texture = gpu.createTexture( {
			label: `texture-stylizer-scratch-clean-${key}`,
			size: [ width, height ],
			format: "rgba8unorm",
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
		} );
		const view = texture.createView();
		scratchCleans.set( key, { texture, view } );
		return view;
	}

	/*
	================
	releaseScratch
	================
	*/
	function releaseScratch() {
		for ( const entry of scratchTensors.values() ) retire( entry.texture );
		for ( const entry of scratchCleans.values() ) retire( entry.texture );
		scratchTensors.clear();
		scratchCleans.clear();
	}

	/*
	================
	encodeTexture
	================
	*/
	function encodeTexture(
		gpu: GPUDevice,
		encoder: GPUCommandEncoder,
		source: GPUTexture,
		srcW: number,
		srcH: number,
		dstW: number,
		dstH: number,
		layers: number,
		preset: StylizePreset,
		clamped: boolean,
		alphaWeighted: boolean,
		style: StylizedMode
	): GPUTexture {
		const levels = 1 + Math.floor( Math.log2( Math.max( dstW, dstH ) ) );
		const target = gpu.createTexture( {
			label: `${style}-stylized-${preset}`,
			size: [ dstW, dstH, layers ],
			mipLevelCount: levels,
			format: "rgba8unorm",
			usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT
		} );
		try {
			const tensorView = ensureTensorScratch( gpu, srcW, srcH );
			// Foliage skips Pass B2 in all modes; Anime terrain also skips Pass B2 (0.00 interior lines on grass/dirt).
			const runInteriorInk = preset !== "foliage" && !(style === "anime" && preset === "terrain");
			const cleanView = runInteriorInk ? ensureCleanScratch( gpu, dstW, dstH ) : null;
			const passASampler = clamped ? nearestClampSampler! : nearestRepeatSampler!;
			const linearSampler = clamped ? linearClampSampler! : linearRepeatSampler!;
			const kuwaharaPipe = ensureKuwaharaPipeline( style, preset, alphaWeighted );
			const inkPipe = runInteriorInk ? ensureInkPipeline( style, preset, alphaWeighted ) : null;

			for ( let layer = 0; layer < layers; layer++ ) {
				const srcView = source.createView( {
					dimension: "2d",
					baseArrayLayer: layer,
					arrayLayerCount: 1,
					baseMipLevel: 0,
					mipLevelCount: 1
				} );
				const dstView = target.createView( {
					dimension: "2d",
					baseArrayLayer: layer,
					arrayLayerCount: 1,
					baseMipLevel: 0,
					mipLevelCount: 1
				} );

				const tensorBinding = gpu.createBindGroup( {
					layout: tensorPipeline!.getBindGroupLayout( 0 ),
					entries: [
						{ binding: 0, resource: srcView },
						{ binding: 1, resource: passASampler }
					]
				} );
				const tensorPass = encoder.beginRenderPass( {
					label: "texture-stylizer-pass-a",
					colorAttachments: [ { view: tensorView, loadOp: "clear", storeOp: "store" } ]
				} );
				tensorPass.setViewport( 0, 0, srcW, srcH, 0, 1 );
				tensorPass.setPipeline( tensorPipeline! );
				tensorPass.setBindGroup( 0, tensorBinding );
				tensorPass.draw( 3 );
				tensorPass.end();

				const kuwaharaBinding = gpu.createBindGroup( {
					layout: kuwaharaPipe.getBindGroupLayout( 0 ),
					entries: [
						{ binding: 0, resource: srcView },
						{ binding: 1, resource: linearSampler },
						{ binding: 2, resource: tensorView },
						{ binding: 3, resource: linearSampler }
					]
				} );
				const kuwaharaPass = encoder.beginRenderPass( {
					label: "texture-stylizer-pass-b1",
					colorAttachments: [
						{ view: runInteriorInk ? cleanView! : dstView, loadOp: "clear", storeOp: "store" }
					]
				} );
				kuwaharaPass.setViewport( 0, 0, dstW, dstH, 0, 1 );
				kuwaharaPass.setPipeline( kuwaharaPipe );
				kuwaharaPass.setBindGroup( 0, kuwaharaBinding );
				kuwaharaPass.draw( 3 );
				kuwaharaPass.end();

				if ( runInteriorInk && inkPipe && cleanView ) {
					const inkBinding = gpu.createBindGroup( {
						layout: inkPipe.getBindGroupLayout( 0 ),
						entries: [
							{ binding: 0, resource: cleanView },
							{ binding: 1, resource: linearSampler },
							{ binding: 2, resource: tensorView },
							{ binding: 3, resource: linearSampler }
						]
					} );
					const inkPass = encoder.beginRenderPass( {
						label: "texture-stylizer-pass-b2",
						colorAttachments: [ { view: dstView, loadOp: "clear", storeOp: "store" } ]
					} );
					inkPass.setViewport( 0, 0, dstW, dstH, 0, 1 );
					inkPass.setPipeline( inkPipe );
					inkPass.setBindGroup( 0, inkBinding );
					inkPass.draw( 3 );
					inkPass.end();
				}
			}

			if ( levels > 1 ) {
				encodeMips( encoder, target, levels, layers );
			}
			stylizedCount++;
			return target;
		} catch ( error ) {
			target.destroy();
			throw error;
		}
	}

	return {
		beginBatch() {
			if ( disposed ) throw Error( "Texture stylizer disposed" );
			batchDepth++;
		},

		endBatch() {
			if ( batchDepth === 0 ) return;
			batchDepth--;
			if ( batchDepth > 0 ) return;
			const encoder = batchEncoder;
			batchEncoder = null;
			try {
				if ( encoder ) {
					current().queue.submit( [ encoder.finish() ] );
					noteSubmit?.();
					batchSubmits++;
				}
			} finally {
				releaseScratch();
			}
		},

		stylize(
			source: GPUTexture,
			width: number,
			height: number,
			layers: number,
			preset: StylizePreset,
			clamped: boolean,
			cutoutAlpha = false,
			bypassStylizer = false,
			style: StylizedMode = "muc-mai"
		): GPUTexture {
			if ( disposed ) throw Error( "Texture stylizer disposed" );
			if ( bypassStylizer ) {
				bypassedCount++;
				return source;
			}
			if ( width <= 16 || height <= 16 ) return source;

			const maxSrc = Math.max( width, height );
			const eligible2x = maxSrc >= 17 && maxSrc <= 256;
			const w2x = Math.min( width * 2, 512 );
			const h2x = Math.min( height * 2, 512 );
			const bytes2x = estimateTextureVramBytes( w2x, h2x, layers );
			const bytes1x = estimateTextureVramBytes( width, height, layers );

			// Reserve >= 50% of production L1 VRAM cap for 1x stylize coverage so dense scenes (Jangan + Grassland)
			// stylize 100% of active textures <= 96 MB without exhausting the cap on early 2x upscales.
			// Hero presets (signage, character, architecture) and small textures (<=128px) get first priority for 2x.
			let upscaleLimit = vramCapBytes;
			if ( vramCapBytes >= 16_000_000 ) {
				const isHero2x = preset === "signage" || preset === "character" || preset === "architecture" ||
					maxSrc <= 128;
				upscaleLimit = Math.floor( vramCapBytes * (isHero2x ? 0.46 : 0.24) );
			}

			let dstW = width;
			let dstH = height;
			let bytes = bytes1x;
			let upscaled = false;

			if ( eligible2x && vramBytes + bytes2x <= upscaleLimit && vramBytes + bytes2x <= vramCapBytes ) {
				dstW = w2x;
				dstH = h2x;
				bytes = bytes2x;
				upscaled = true;
			} else if ( vramBytes + bytes1x <= vramCapBytes ) {
				if ( eligible2x ) fallback1xCount++;
			} else {
				if ( eligible2x ) fallback1xCount++;
				return source;
			}

			const gpu = current();
			ensureBasePipelines();
			const alphaWeighted = preset === "foliage" || cutoutAlpha;

			let result: GPUTexture;
			if ( batchDepth > 0 ) {
				batchEncoder ??= gpu.createCommandEncoder( { label: "texture-stylizer-batch" } );
				result = encodeTexture(
					gpu,
					batchEncoder,
					source,
					width,
					height,
					dstW,
					dstH,
					layers,
					preset,
					clamped,
					alphaWeighted,
					style
				);
			} else {
				const encoder = gpu.createCommandEncoder( { label: "texture-stylizer-single" } );
				try {
					result = encodeTexture(
						gpu,
						encoder,
						source,
						width,
						height,
						dstW,
						dstH,
						layers,
						preset,
						clamped,
						alphaWeighted,
						style
					);
					gpu.queue.submit( [ encoder.finish() ] );
					noteSubmit?.();
					singleSubmits++;
				} finally {
					releaseScratch();
				}
			}

			textureBytes.set( result, bytes );
			vramBytes += bytes;
			if ( upscaled ) upscaled2xCount++;
			return result;
		},

		noteBypass() {
			bypassedCount++;
		},

		releaseTextureBytes( texture: GPUTexture ) {
			const bytes = textureBytes.get( texture );
			if ( bytes ) {
				textureBytes.delete( texture );
				vramBytes = Math.max( 0, vramBytes - bytes );
			}
		},

		resetVram() {
			vramBytes = 0;
			upscaled2xCount = 0;
			fallback1xCount = 0;
		},

		releaseScratch,

		stats(): TextureStylizerStats {
			return {
				initialized: tensorPipeline !== null,
				scratchActive: scratchTensors.size > 0 || scratchCleans.size > 0,
				stylizedCount,
				upscaled2xCount,
				fallback1xCount,
				bypassedCount,
				vramBytes,
				vramCapBytes,
				batchSubmits,
				singleSubmits
			};
		},

		dispose() {
			if ( disposed ) return;
			disposed = true;
			batchDepth = 0;
			batchEncoder = null;
			for ( const entry of scratchTensors.values() ) entry.texture.destroy();
			for ( const entry of scratchCleans.values() ) entry.texture.destroy();
			scratchTensors.clear();
			scratchCleans.clear();
			vramBytes = 0;
			tensorPipeline = null;
			kuwaharaPipelines.clear();
			inkPipelines.clear();
			nearestRepeatSampler = null;
			nearestClampSampler = null;
			linearRepeatSampler = null;
			linearClampSampler = null;
		}
	};
}
