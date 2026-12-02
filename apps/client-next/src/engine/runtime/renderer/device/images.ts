/*
===========================================================================

images.ts - GPU image allocation, native mip upload and resource retirement

All world and character images pass through this owner. Compressed adapters
receive the original blocks; other adapters receive temporary decoded mips.
Retained CPU sources belong to the caller and survive device loss.

An image has one owner, which releases it, and any number of device draws
that bind it (ImageLeases). The texture is retired when the owner has
released it and no draw binds it any more, so an owner may drop an image
while a resident draw still names it: a draw's bind group can be rebuilt
at any time (texture settings, water reflection) and must find its texture.

Muc Mai v6 Tier-1/Tier-2 integration:
  - Tier 1: UV-space GPU pre-filter via texture-stylizer.ts (2x sharp
    upscale <= 96 MB hard cap + Structural Interior Ink, 5 presets).
  - Tier 2: Lazy HD Stylized Texture Override via muc-mai-overrides.ts
    (0 fetches / 0 VRAM in Default; bypassStylizer = true upload + mips
    with zero Kuwahara re-filtering; seamless hot-swap when decoded;
    100% retirement on clearStylized()).

===========================================================================
*/
import type { ImageCommands, ImageDraw } from "@/engine/runtime/renderer/internal/gpu-contract";
import type { WorldTexture } from "@/engine/contracts/texture";
import type { VisualStyle } from "@/engine/foundation/rendering/video-options";
import {
	decodeNativeTextureLevel,
	nativeTextureBlockBytes,
	nativeTextureFeature,
	validateNativeTexture
} from "@/engine/foundation/assets/native-texture";
import { destroyNow, type Retire } from "./retirement";
import {
	type createTextureStylizer,
	estimateTextureVramBytes,
	STYLIZED_VRAM_CAP_BYTES,
	type StylizedMode,
	type TextureStylizeOptions
} from "./texture-stylizer";
import type { createMucMaiOverrides, MucMaiOverrideStats } from "./muc-mai-overrides";
import type { createAnimeOverrides } from "./anime-overrides";

type StyleOverrideOwner = ReturnType<typeof createMucMaiOverrides> | ReturnType<typeof createAnimeOverrides>;

const BLOCK_SIDE = 4;
const CHANNELS = 4;
const MIN_STYLIZE_DIM = 17;

/*
================
ImageLeases

What device draws need from this owner: the texture of a live image, and a
counted claim held for as long as a draw binds it.
================
*/
export interface ImageLeases {
	readonly texture: ( image: ImageDraw ) => GPUTexture;
	readonly assetPath?: ( image: ImageDraw ) => string | undefined;
	readonly stylizedTexture?: ( image: ImageDraw, options: TextureStylizeOptions ) => GPUTexture;
	readonly beginStylizeBatch?: () => void;
	readonly endStylizeBatch?: () => void;
	readonly acquire: ( image: ImageDraw ) => void;
	readonly drop: ( image: ImageDraw ) => void;
}

export interface ImageStyleStats {
	readonly stylizedCount: number;
	readonly l1VramBytes: number;
	readonly l1VramCapBytes: number;
	readonly l2VramBytes: number;
	readonly totalVramBytes: number;
	readonly upscaled2xCount: number;
	readonly fallback1xCount: number;
	readonly overrideUniqueCount: number;
	readonly overrideActiveCount: number;
	readonly overrideBypassCount: number;
	readonly scratchActive: boolean;
	readonly overrides: MucMaiOverrideStats | null;
}

/*
================
ImageEntry

released is the owner's release; uses counts the draws binding the image.
================
*/
interface ImageEntry {
	readonly texture: GPUTexture;
	readonly width: number;
	readonly height: number;
	readonly layers: number;
	readonly assetPath?: string;
	stylized?: Map<string, GPUTexture>;
	overrideTexture?: GPUTexture;
	overrideUrl?: string;
	overrideStyle?: StylizedMode;
	uses: number;
	released: boolean;
}

interface SharedOverrideEntry {
	readonly texture: GPUTexture;
	readonly bytes: number;
	refs: number;
}

/*
================
ImageDevice

The device owner grants these capabilities for one device generation.
The mip generator is used only for bitmaps, never authored native levels.
================
*/
interface ImageDevice {
	// A frame may still sample a released texture: the device decides when it dies.
	readonly retire?: Retire;
	readonly current: () => GPUDevice;
	readonly fail: ( error: unknown ) => void;
	readonly pipeline: () => GPURenderPipeline;
	readonly sampler: GPUSampler;
	readonly generateMips: ( texture: GPUTexture, levels: number, layers: number ) => void;
	readonly stylizer?: ReturnType<typeof createTextureStylizer>;
	readonly overrides?: StyleOverrideOwner;
	readonly overridesByStyle?: Partial<Record<StylizedMode, StyleOverrideOwner>>;
	readonly onOverrideReady?: ( image: ImageDraw ) => void;
}

/*
================
createImages

Own each GPU allocation until release or shutdown. Upload failures destroy
the partially initialized allocation before propagating to the caller.
================
*/
export function createImages( device: ImageDevice ) {
	const textures = new Map<ImageDraw, ImageEntry>(), retire = device.retire ?? destroyNow;
	const sharedOverrides = new Map<string, SharedOverrideEntry>();
	const pendingOverrides = new Map<string, Set<ImageDraw>>();
	let activeStyle: VisualStyle = device.overridesByStyle ? "default" : "muc-mai";
	let l2VramBytes = 0;
	let overrideActiveCount = 0;
	let overrideBypassCount = 0;
	let disposed = false;

	function overridesFor( style: StylizedMode ): StyleOverrideOwner | undefined {
		if ( device.overridesByStyle ) return device.overridesByStyle[style];
		return style === "muc-mai" ? device.overrides : undefined;
	}

	function allOverrideOwners(): StyleOverrideOwner[] {
		const owners: StyleOverrideOwner[] = [];
		if ( device.overrides ) owners.push( device.overrides );
		if ( device.overridesByStyle ) {
			for ( const owner of Object.values( device.overridesByStyle ) ) {
				if ( owner && !owners.includes( owner ) ) owners.push( owner );
			}
		}
		return owners;
	}

	/*
	================
	retireEntryStylized
	================
	*/
	function retireEntryStylized( entry: ImageEntry ) {
		if ( entry.stylized ) {
			for ( const tex of entry.stylized.values() ) {
				device.stylizer?.releaseTextureBytes( tex );
				retire( tex );
			}
			entry.stylized.clear();
			entry.stylized = undefined;
		}
	}

	/*
	================
	retireEntryOverride

	Drops this image entry's claim on a canonical-URL shared Tier-2 GPUTexture.
	The GPU texture is retired only once the last referencing image drops it.
	================
	*/
	function retireEntryOverride( entry: ImageEntry ) {
		if ( !entry.overrideTexture ) return;
		const url = entry.overrideUrl;
		entry.overrideTexture = undefined;
		entry.overrideUrl = undefined;
		entry.overrideStyle = undefined;
		overrideActiveCount = Math.max( 0, overrideActiveCount - 1 );
		if ( !url ) return;
		const shared = sharedOverrides.get( url );
		if ( !shared ) return;
		shared.refs--;
		if ( shared.refs <= 0 ) {
			retire( shared.texture );
			l2VramBytes = Math.max( 0, l2VramBytes - shared.bytes );
			sharedOverrides.delete( url );
		}
	}

	/*
	================
	retireUnused

	The last of the owner's release and the binding draws' drops retires.
	================
	*/
	function retireUnused( draw: ImageDraw, entry: ImageEntry ) {
		if ( !entry.released || entry.uses > 0 ) return;
		retire( entry.texture );
		retireEntryStylized( entry );
		retireEntryOverride( entry );
		textures.delete( draw );
	}

	/*
	================
	texture

	Only live handles can supply textures to other device-owned passes. A
	released image a draw still binds is live.
	================
	*/
	function texture( image: ImageDraw ) {
		const entry = textures.get( image );
		if ( !entry ) throw Error( "Stale image handle" );
		return entry.texture;
	}

	/*
	================
	assetPath
	================
	*/
	function assetPath( image: ImageDraw ): string | undefined {
		return textures.get( image )?.assetPath;
	}

	/*
	================
	attachSharedOverride

	Binds an already-uploaded canonical-URL Tier-2 GPUTexture to entry with
	bypassStylizer = true, dropping any temporary Tier-1 cache for entry.
	================
	*/
	function attachSharedOverride(
		image: ImageDraw,
		entry: ImageEntry,
		style: StylizedMode,
		url: string,
		shared: SharedOverrideEntry,
		notifyReady: boolean
	) {
		if ( entry.overrideTexture ) return;
		// Tier-2 bypass invariant: bypassStylizer = true, drop any temporary Tier-1 cache for this entry.
		retireEntryStylized( entry );
		entry.overrideTexture = shared.texture;
		entry.overrideUrl = url;
		entry.overrideStyle = style;
		shared.refs++;
		overrideActiveCount++;
		overrideBypassCount++;
		device.stylizer?.noteBypass();
		if ( notifyReady ) device.onOverrideReady?.( image );
	}

	/*
	================
	uploadSharedOverrideBitmap

	Uploads a Tier-2 HD override PNG bitmap ONCE per canonical URL to
	rgba8unorm + full mip chain with bypassStylizer = true (zero Pass A /
	Kuwahara / Interior Ink), then attaches it to all waiting aliased entries.
	================
	*/
	function uploadSharedOverrideBitmap( style: StylizedMode, url: string, bitmap: ImageBitmap ) {
		try {
			const pendingKey = `${style}|${url}`;
			const waiters = pendingOverrides.get( pendingKey );
			pendingOverrides.delete( pendingKey );
			if ( disposed || !waiters || waiters.size === 0 ) return;
			if ( device.overridesByStyle && activeStyle !== style ) return;
			const targets: { image: ImageDraw; entry: ImageEntry; }[] = [];
			for ( const image of waiters ) {
				const entry = textures.get( image );
				if ( !entry || entry.released || entry.overrideTexture ) continue;
				targets.push( { image, entry } );
			}
			if ( targets.length === 0 ) return;
			const sharedKey = `${style}|${url}`;
			const existing = sharedOverrides.get( sharedKey );
			if ( existing ) {
				for ( const target of targets ) {
					attachSharedOverride( target.image, target.entry, style, sharedKey, existing, true );
				}
				return;
			}
			const gpu = device.current();
			const w = bitmap.width, h = bitmap.height;
			const levels = 1 + Math.floor( Math.log2( Math.max( w, h ) ) );
			gpu.pushErrorScope( "validation" );
			try {
				const overrideTex = gpu.createTexture( {
					label: `${style}-override-${url.split( "/" ).pop() ?? "l2"}`,
					size: [ w, h, 1 ],
					mipLevelCount: levels,
					format: "rgba8unorm",
					usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST |
						GPUTextureUsage.RENDER_ATTACHMENT
				} );
				try {
					gpu.queue.copyExternalImageToTexture(
						{ source: bitmap },
						{ texture: overrideTex, origin: [ 0, 0, 0 ] },
						[ w, h ]
					);
					if ( levels > 1 ) device.generateMips( overrideTex, levels, 1 );
				} catch ( error ) {
					overrideTex.destroy();
					throw error;
				}
				const bytes = estimateTextureVramBytes( w, h, 1 );
				const shared: SharedOverrideEntry = { texture: overrideTex, bytes, refs: 0 };
				sharedOverrides.set( sharedKey, shared );
				l2VramBytes += bytes;
				for ( const target of targets ) {
					attachSharedOverride( target.image, target.entry, style, sharedKey, shared, true );
				}
			} finally {
				gpu.popErrorScope().then( error => {
					if ( error ) device.fail( error.message );
				} ).catch( device.fail );
			}
		} finally {
			bitmap.close?.();
		}
	}

	/*
	================
	stylizedTexture

	Returns the active stylized texture for image under options.style ("muc-mai"
	or "anime"):
	  - bypassStylizer = true returns the uploaded texture directly (0 passes).
	  - Looks up Tier-2 HD overrides strictly inside the active style's registry
	    (zero cross-leak between "muc-mai" and "anime").
	  - Images <= 16px or without a stylizer return entry.texture unchanged.
	================
	*/
	function stylizedTexture( image: ImageDraw, options: TextureStylizeOptions ) {
		const entry = textures.get( image );
		if ( !entry ) throw Error( "Stale image handle" );
		const stylizer = device.stylizer;
		if ( options.bypassStylizer ) {
			overrideBypassCount++;
			stylizer?.noteBypass();
			return entry.texture;
		}
		const style: StylizedMode = options.style ?? (activeStyle === "anime" ? "anime" : "muc-mai");
		if ( entry.overrideTexture && entry.overrideStyle === style ) {
			return entry.overrideTexture;
		}
		const styleOverrides = overridesFor( style );
		if ( styleOverrides && entry.assetPath && entry.layers === 1 ) {
			const overrideMeta = styleOverrides.lookup( entry.assetPath );
			if ( overrideMeta?.url ) {
				const url = overrideMeta.url;
				const sharedKey = `${style}|${url}`;
				const shared = sharedOverrides.get( sharedKey );
				if ( shared ) {
					attachSharedOverride( image, entry, style, sharedKey, shared, false );
					return shared.texture;
				}
				const waiters = pendingOverrides.get( sharedKey );
				if ( waiters ) {
					waiters.add( image );
				} else {
					const nextWaiters = new Set<ImageDraw>( [ image ] );
					pendingOverrides.set( sharedKey, nextWaiters );
					const started = styleOverrides.request(
						entry.assetPath,
						bitmap => uploadSharedOverrideBitmap( style, url, bitmap ),
						() => {
							if ( pendingOverrides.get( sharedKey ) === nextWaiters ) {
								pendingOverrides.delete( sharedKey );
							}
						}
					);
					if ( !started && pendingOverrides.get( sharedKey ) === nextWaiters ) {
						pendingOverrides.delete( sharedKey );
					}
				}
			}
		}
		if ( !stylizer || entry.width < MIN_STYLIZE_DIM || entry.height < MIN_STYLIZE_DIM ) {
			return entry.texture;
		}
		const key = `${style}|${options.preset}|${options.clamped ? "c" : "r"}|${options.cutoutAlpha ? "a" : "o"}`;
		const cached = entry.stylized?.get( key );
		if ( cached ) return cached;
		const created = stylizer.stylize(
			entry.texture,
			entry.width,
			entry.height,
			entry.layers,
			options.preset,
			options.clamped,
			!!options.cutoutAlpha,
			false,
			style
		);
		if ( created === entry.texture ) return entry.texture;
		entry.stylized ??= new Map();
		entry.stylized.set( key, created );
		return created;
	}

	/*
	================
	setVisualStyle
	================
	*/
	function setVisualStyle( style: VisualStyle ) {
		activeStyle = style;
	}

	/*
	================
	beginStylizeBatch
	================
	*/
	function beginStylizeBatch() {
		device.stylizer?.beginBatch();
	}

	/*
	================
	endStylizeBatch
	================
	*/
	function endStylizeBatch() {
		device.stylizer?.endBatch();
	}

	/*
	================
	clearStylized

	Retires 100% of Tier-1 stylized textures, Tier-2 override textures, pending
	override fetches, and scratch VRAM when returning to Default mode.
	================
	*/
	function clearStylized() {
		for ( const owner of allOverrideOwners() ) owner.cancelAll();
		pendingOverrides.clear();
		for ( const entry of textures.values() ) {
			retireEntryStylized( entry );
			entry.overrideTexture = undefined;
			entry.overrideUrl = undefined;
			entry.overrideStyle = undefined;
		}
		for ( const shared of sharedOverrides.values() ) {
			retire( shared.texture );
		}
		sharedOverrides.clear();
		l2VramBytes = 0;
		overrideActiveCount = 0;
		device.stylizer?.resetVram();
		device.stylizer?.releaseScratch();
	}

	/*
	================
	stylizedCount
	================
	*/
	function stylizedCount() {
		let count = sharedOverrides.size;
		for ( const entry of textures.values() ) {
			count += entry.stylized?.size ?? 0;
		}
		return count;
	}

	/*
	================
	styleStats
	================
	*/
	function styleStats(): ImageStyleStats {
		const st = device.stylizer?.stats();
		const l1VramBytes = st?.vramBytes ?? 0;
		const activeOverrides = activeStyle === "default" ? null : (overridesFor( activeStyle )?.stats() ?? null);
		return {
			stylizedCount: stylizedCount(),
			l1VramBytes,
			l1VramCapBytes: st?.vramCapBytes ?? STYLIZED_VRAM_CAP_BYTES,
			l2VramBytes,
			totalVramBytes: l1VramBytes + l2VramBytes,
			upscaled2xCount: st?.upscaled2xCount ?? 0,
			fallback1xCount: st?.fallback1xCount ?? 0,
			overrideUniqueCount: sharedOverrides.size,
			overrideActiveCount,
			overrideBypassCount,
			scratchActive: st?.scratchActive ?? false,
			overrides: activeOverrides
		};
	}

	const leases: ImageLeases = Object.freeze( {
		texture,
		assetPath,
		stylizedTexture,
		beginStylizeBatch,
		endStylizeBatch,
		acquire( image: ImageDraw ) {
			const entry = textures.get( image );
			if ( !entry || entry.released ) throw Error( "Stale image handle" );
			entry.uses++;
		},
		drop( image: ImageDraw ) {
			const entry = textures.get( image );
			if ( !entry || entry.uses === 0 ) throw Error( "Unbalanced image lease" );
			entry.uses--;
			retireUnused( image, entry );
		}
	} );

	const commands: ImageCommands = Object.freeze( {
		upload(
			image: WorldTexture,
			frames: readonly WorldTexture[] = [ image ],
			mipmaps = true,
			path?: string
		): ImageDraw {
			const gpu = device.current();
			const native = "kind" in image ? image : null;
			if (
				!frames.length || frames.some( frame => frame.width !== image.width || frame.height !== image.height )
			) {
				throw Error( "Animation texture dimensions differ" );
			}
			for ( const source of frames ) {
				if ( "kind" in source ) {
					if ( !native || source.format !== native.format || source.levels.length !== native.levels.length ) {
						throw Error( "Native texture levels differ" );
					}
					validateNativeTexture( source );
				} else if ( native ) {
					throw Error( "Mixed native and bitmap texture array" );
				}
			}
			const blockBytes = native ? nativeTextureBlockBytes( native.format ) : 0,
				feature = native ? nativeTextureFeature( native.format ) : null;
			const decompress = !!blockBytes && (!gpu.features.has( feature! ) ||
				image.width % BLOCK_SIDE !== 0 || image.height % BLOCK_SIDE !== 0);
			const levels = native ? native.levels.length : mipmaps ?
				1 + Math.floor( Math.log2( Math.max( image.width, image.height ) ) ) :
				1;
			gpu.pushErrorScope( "validation" );
			try {
				const texture = gpu.createTexture( {
					mipLevelCount: levels,
					size: [ image.width, image.height, frames.length ],
					format: decompress ? "rgba8unorm" : native?.format ?? "rgba8unorm",
					usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST |
						(native ? 0 : GPUTextureUsage.RENDER_ATTACHMENT)
				} );
				try {
					for ( let layer = 0; layer < frames.length; layer++ ) {
						const source = frames[layer]!;
						if ( "kind" in source ) {
							for ( let level = 0; level < levels; level++ ) {
								const width = Math.max( 1, image.width >> level ),
									height = Math.max( 1, image.height >> level );
								const compressed = !!blockBytes && !decompress;
								const data = decompress ?
									decodeNativeTextureLevel( source, level ) :
									source.levels[level]!;
								gpu.queue.writeTexture(
									{ texture, mipLevel: level, origin: [ 0, 0, layer ] },
									data as Uint8Array<ArrayBuffer>,
									{
										bytesPerRow: compressed ?
											Math.ceil( width / BLOCK_SIDE ) * blockBytes :
											width * CHANNELS,
										rowsPerImage: compressed ? Math.ceil( height / BLOCK_SIDE ) : height
									},
									[
										compressed ? Math.ceil( width / BLOCK_SIDE ) * BLOCK_SIDE : width,
										compressed ? Math.ceil( height / BLOCK_SIDE ) * BLOCK_SIDE : height
									]
								);
							}
						} else {
							gpu.queue.copyExternalImageToTexture(
								{ source },
								{ texture, origin: [ 0, 0, layer ] },
								[ image.width, image.height ]
							);
						}
					}
					if ( !native && levels > 1 ) device.generateMips( texture, levels, frames.length );
					const binding = gpu.createBindGroup( {
						layout: device.pipeline().getBindGroupLayout( 0 ),
						entries: [
							{ binding: 0, resource: device.sampler },
							{ binding: 1, resource: texture.createView( { dimension: "2d", arrayLayerCount: 1 } ) }
						]
					} );
					const draw = Object.freeze( { pipeline: device.pipeline(), binding } );
					textures.set( draw, {
						texture,
						width: image.width,
						height: image.height,
						layers: frames.length,
						...(path ? { assetPath: path } : {}),
						uses: 0,
						released: false
					} );
					return draw;
				} catch ( error ) {
					texture.destroy();
					throw error;
				}
			} finally {
				gpu.popErrorScope().then( error => {
					if ( error ) device.fail( error.message );
				} ).catch( device.fail );
			}
		},
		release( draw: ImageDraw ) {
			const entry = textures.get( draw );
			if ( !entry || entry.released ) return;
			entry.released = true;
			retireUnused( draw, entry );
		}
	} );

	return {
		commands,
		texture,
		leases,
		setVisualStyle,
		beginStylizeBatch,
		endStylizeBatch,
		clearStylized,
		stylizedCount,
		styleStats,
		dispose() {
			if ( disposed ) return;
			disposed = true;
			for ( const owner of allOverrideOwners() ) owner.dispose();
			pendingOverrides.clear();
			for ( const entry of textures.values() ) {
				entry.texture.destroy();
				if ( entry.stylized ) {
					for ( const tex of entry.stylized.values() ) tex.destroy();
					entry.stylized.clear();
				}
				entry.overrideTexture = undefined;
				entry.overrideUrl = undefined;
				entry.overrideStyle = undefined;
			}
			for ( const shared of sharedOverrides.values() ) {
				shared.texture.destroy();
			}
			sharedOverrides.clear();
			textures.clear();
			l2VramBytes = 0;
			overrideActiveCount = 0;
			device.stylizer?.dispose();
		}
	};
}
