/*
===========================================================================

texture-stylizer.ts - UV-space GPU pre-filter for "Muc Mai v5"

Port-only, not native. Converts 3D world and character base albedo textures
once in UV space into clean painterly lacquer surfaces (rgba8unorm + full
mip chain), eliminating 2005 BC1/DXT compression grime and perspective
shimmer at 0.00 ms/frame gameplay cost:
  - Lazy pipeline/sampler init on first Muc Mai stylize (Default compiles
    nothing and allocates zero VRAM).
  - Pass A (Structure Tensor): 3x3 Sobel on Rec.601 luminance + 0.35 chroma
    smoothed by 3x3 Gaussian into a reusable rgba16float scratch texture.
  - Pass B (Anisotropic Kuwahara 8-sector + Lacquer Pigment Harmonization):
    radius adapts to texture size (R=2/1 for 17-128px, R=3/2 for 256px,
    R=4/2 for >=512px) with edge locking (q=8..10) to preserve crisp signs
    and trim, opaque & alpha-weighted cutout presets (preserving exact
    out.a = center.a), and 6-pigment lacquer harmonization.
  - beginBatch()/endBatch() collapses all stylize passes and mip generation
    into a single GPU queue.submit, retiring scratch VRAM cleanly afterward.

===========================================================================
*/
import { destroyNow, type Retire } from "./retirement";

export type StylizePreset = "opaque" | "cutout";

export interface TextureStylizeOptions {
	readonly preset: StylizePreset;
	readonly clamped: boolean;
}

export interface TextureStylizerStats {
	readonly initialized: boolean;
	readonly scratchActive: boolean;
	readonly stylizedCount: number;
	readonly batchSubmits: number;
	readonly singleSubmits: number;
}

const FULLSCREEN_VERTEX_WGSL = `
struct V {
	@builtin(position) position: vec4f,
	@location(0) uv: vec2f,
};

@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
	let p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0))[i];
	return V(vec4f(p, 0.0, 1.0), vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5));
}
`;

// Pass A: Structure Tensor on mip 0 (Sobel 3x3 on Rec.601 luma + 0.35 chroma,
// Gaussian 3x3 smoothed tensor -> tangent (cos t, sin t), anisotropy A, edgeStrength).
const STRUCTURE_TENSOR_WGSL = `
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSampler: sampler;

${FULLSCREEN_VERTEX_WGSL}

fn rgbToYCbCrWeighted(c: vec3f) -> vec3f {
	let y = dot(c, vec3f(0.299, 0.587, 0.114));
	let cb = (c.b - y) * 0.564334;
	let cr = (c.r - y) * 0.713267;
	return vec3f(y, cb * 0.35, cr * 0.35);
}

@fragment fn fs(v: V) -> @location(0) vec4f {
	let dims = vec2f(textureDimensions(srcTex));
	let invDims = 1.0 / dims;
	let baseCoord = floor(v.position.xy);

	// Cache 5x5 neighborhood around the texel so we compute 9 Sobel 3x3
	// gradients and smooth their tensors with a 3x3 Gaussian in one pass.
	var nb: array<vec3f, 25>;
	for (var dy: i32 = -2; dy <= 2; dy++) {
		for (var dx: i32 = -2; dx <= 2; dx++) {
			let uv = (baseCoord + vec2f(f32(dx) + 0.5, f32(dy) + 0.5)) * invDims;
			let rgb = textureSampleLevel(srcTex, srcSampler, uv, 0.0).rgb;
			nb[(dy + 2) * 5 + (dx + 2)] = rgbToYCbCrWeighted(rgb);
		}
	}

	var jxx = 0.0;
	var jyy = 0.0;
	var jxy = 0.0;
	var gWeights = array<f32, 9>(
		0.0625, 0.125, 0.0625,
		0.1250, 0.250, 0.1250,
		0.0625, 0.125, 0.0625
	);

	for (var oy: i32 = -1; oy <= 1; oy++) {
		for (var ox: i32 = -1; ox <= 1; ox++) {
			let cx = ox + 2;
			let cy = oy + 2;
			let r0 = (cy - 1) * 5;
			let r1 = cy * 5;
			let r2 = (cy + 1) * 5;
			let gx = (
				-nb[r0 + cx - 1] + nb[r0 + cx + 1]
				- 2.0 * nb[r1 + cx - 1] + 2.0 * nb[r1 + cx + 1]
				- nb[r2 + cx - 1] + nb[r2 + cx + 1]
			) * 0.25;
			let gy = (
				-nb[r0 + cx - 1] - 2.0 * nb[r0 + cx] - nb[r0 + cx + 1]
				+ nb[r2 + cx - 1] + 2.0 * nb[r2 + cx] + nb[r2 + cx + 1]
			) * 0.25;
			let gw = gWeights[(oy + 1) * 3 + (ox + 1)];
			jxx += dot(gx, gx) * gw;
			jyy += dot(gy, gy) * gw;
			jxy += dot(gx, gy) * gw;
		}
	}

	let trace = jxx + jyy;
	let diff = jxx - jyy;
	let disc = sqrt(diff * diff + 4.0 * jxy * jxy);
	let lambda1 = 0.5 * (trace + disc);
	let lambda2 = max(0.0, 0.5 * (trace - disc));
	let edgeStrength = sqrt(max(lambda1, 0.0));

	// Gradient eigenvector for lambda1 without catastrophic cancellation;
	// rotate 90 degrees to get the edge tangent direction (cos theta, sin theta).
	let gradVec = select(
		vec2f(jxy, lambda1 - jxx),
		vec2f(lambda1 - jyy, jxy),
		jxx >= jyy
	);
	let tangentRaw = vec2f(-gradVec.y, gradVec.x);
	let tLen2 = dot(tangentRaw, tangentRaw);
	let tangent = select(vec2f(1.0, 0.0), tangentRaw * inverseSqrt(tLen2), tLen2 > 1e-10);

	// Suppress noisy anisotropy in flat DXT interiors so flat surfaces smooth isotropically.
	let rawAniso = clamp((lambda1 - lambda2) / (lambda1 + lambda2 + 1e-4), 0.0, 1.0);
	let aniso = rawAniso * smoothstep(0.015, 0.08, edgeStrength);

	return vec4f(tangent.x, tangent.y, aniso, edgeStrength);
}
`;

// Pass B: 8-sector Anisotropic Kuwahara + 6-group Lacquer Pigment Harmonization.
function buildKuwaharaWgsl( isCutout: boolean ): string {
	return `
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSampler: sampler;
@group(0) @binding(2) var tensorTex: texture_2d<f32>;

const IS_CUTOUT: bool = ${isCutout ? "true" : "false"};

${FULLSCREEN_VERTEX_WGSL}

fn rgbToHsv(c: vec3f) -> vec3f {
	let cMax = max(c.r, max(c.g, c.b));
	let cMin = min(c.r, min(c.g, c.b));
	let delta = cMax - cMin;
	var h = 0.0;
	if (delta > 1e-5) {
		if (cMax == c.r) {
			h = 60.0 * (((c.g - c.b) / delta) % 6.0);
		} else if (cMax == c.g) {
			h = 60.0 * (((c.b - c.r) / delta) + 2.0);
		} else {
			h = 60.0 * (((c.r - c.g) / delta) + 4.0);
		}
		if (h < 0.0) {
			h += 360.0;
		}
	}
	let s = select(0.0, delta / cMax, cMax > 1e-5);
	return vec3f(h, s, cMax);
}

fn hsvToRgb(hsv: vec3f) -> vec3f {
	let h = ((hsv.x % 360.0) + 360.0) % 360.0;
	let s = clamp(hsv.y, 0.0, 1.0);
	let v = clamp(hsv.z, 0.0, 1.0);
	let c = v * s;
	let x = c * (1.0 - abs(((h / 60.0) % 2.0) - 1.0));
	let m = v - c;
	var rgb = vec3f(0.0);
	if (h < 60.0) {
		rgb = vec3f(c, x, 0.0);
	} else if (h < 120.0) {
		rgb = vec3f(x, c, 0.0);
	} else if (h < 180.0) {
		rgb = vec3f(0.0, c, x);
	} else if (h < 240.0) {
		rgb = vec3f(0.0, x, c);
	} else if (h < 300.0) {
		rgb = vec3f(x, 0.0, c);
	} else {
		rgb = vec3f(c, 0.0, x);
	}
	return rgb + vec3f(m);
}

fn hueRangeWeight(h: f32, centerDeg: f32, halfWidth: f32, feather: f32) -> f32 {
	let d = abs(fract((h - centerDeg) / 360.0 + 0.5) - 0.5) * 360.0;
	return 1.0 - smoothstep(halfWidth, halfWidth + feather, d);
}

fn pullHueDeg(h: f32, targetDeg: f32, amount: f32) -> f32 {
	let delta = (fract((targetDeg - h) / 360.0 + 0.5) - 0.5) * 360.0;
	return fract((h + delta * amount) / 360.0) * 360.0;
}

// Art Direction v5 section 2.4: 6-group Lacquer Pigment Harmonization.
fn harmonizeLacquer(rgbIn: vec3f) -> vec3f {
	let c = clamp(rgbIn, vec3f(0.0), vec3f(1.0));
	let luma = dot(c, vec3f(0.299, 0.587, 0.114));
	let hsv = rgbToHsv(c);
	var h = hsv.x;
	var s = hsv.y;
	var v = hsv.z;

	// 1. Vermilion red (Chu Sa): H in [355, 22], S > 0.25 -> S*1.10, pull H -> 8 deg (0.15).
	let redW = hueRangeWeight(h, 8.5, 13.5, 8.0) * smoothstep(0.20, 0.30, s);
	h = pullHueDeg(h, 8.0, redW * 0.15);
	s *= mix(1.0, 1.10, redW);

	// 2. Lacquer gold (Vang Kim): H in [38, 58], S > 0.25 -> S*1.10, V*1.04.
	let goldW = hueRangeWeight(h, 48.0, 10.0, 7.0) * smoothstep(0.20, 0.30, s);
	s *= mix(1.0, 1.10, goldW);
	v = min(1.0, v * mix(1.0, 1.04, goldW));

	// 3. Jade / Leaf green (Luc Diep): H in [78, 155], S > 0.15 -> pull H -> 104 deg (0.18), S*0.96.
	// Extra pull for cool mint greens (H > 128) so grassy slopes never bleach minty cyan.
	// Lift dark 2005 grass values toward airy watercolor sage-leaf (#6E8F64 - #96AE83, section 2.4).
	let greenW = hueRangeWeight(h, 116.5, 38.5, 12.0) * smoothstep(0.12, 0.20, s);
	let mintExtra = hueRangeWeight(h, 150.0, 22.0, 10.0) * smoothstep(0.10, 0.22, s);
	h = pullHueDeg(h, 104.0, clamp(greenW * 0.18 + mintExtra * 0.28, 0.0, 0.50));
	let darkGrassW = greenW * (1.0 - smoothstep(0.55, 0.78, v));
	s *= mix(1.0, 0.96, greenW) * mix(1.0, 0.74, darkGrassW * smoothstep(0.32, 0.58, s));
	v = mix(v, mix(0.46, 0.76, pow(max(v, 0.001), 0.68)), darkGrassW * 0.62);

	// 4. Glazed tile blue (Lam Ngoi Men): H in [195, 228], S > 0.18 -> S*1.02, V*0.98.
	let blueW = hueRangeWeight(h, 211.5, 16.5, 10.0) * smoothstep(0.14, 0.22, s);
	s *= mix(1.0, 1.02, blueW);
	v *= mix(1.0, 0.98, blueW);

	// 5. Warm wood & leather (Go & Da Am): H in [22, 38], L in [0.12, 0.55] -> S*1.04.
	let woodW = hueRangeWeight(h, 30.0, 8.0, 6.0)
		* smoothstep(0.18, 0.30, s)
		* smoothstep(0.08, 0.16, luma)
		* (1.0 - smoothstep(0.48, 0.62, luma));
	s *= mix(1.0, 1.04, woodW);

	// 6. Ivory / Light stone / Silk sleeves (#DDD6C4 - #ECE5D5, section 2.4):
	// clean low-sat stone slabs, railings, and cream cloth; strip muddy grey/olive DXT stains.
	let ivoryW = (1.0 - smoothstep(0.18, 0.32, s)) * smoothstep(0.28, 0.44, luma);
	let lowSatClean = (1.0 - smoothstep(0.14, 0.26, s)) * smoothstep(0.24, 0.42, luma);
	s *= mix(1.0, 0.58, lowSatClean);
	// Lift mid-tone 2005 brownish-grey stone slabs & pillars into clean luminous Xuan ivory
	// while preserving darker mortar seams (luma < 0.28) for crisp paving readability.
	v = mix(v, mix(0.56, 0.91, pow(max(v, 0.001), 0.66)), ivoryW * 0.48);

	// Suppress olive/muddy DXT stains on low-sat mid-dark stone (railings, pedestals, mortar moss).
	let muddyStoneW = hueRangeWeight(h, 80.0, 34.0, 12.0)
		* (1.0 - smoothstep(0.20, 0.34, s))
		* smoothstep(0.12, 0.24, luma)
		* (1.0 - smoothstep(0.48, 0.64, luma));
	s *= mix(1.0, 0.62, muddyStoneW);

	var outRgb = hsvToRgb(vec3f(h, clamp(s, 0.0, 1.0), clamp(v, 0.0, 1.0)));

	// Warm Xuan ivory tint + slight local floor lift on light stone & cream cloth (0 grey/olive grime).
	let xuanTinted = outRgb * vec3f(1.03, 1.00, 0.93);
	outRgb = mix(outRgb, xuanTinted, ivoryW * 0.32);
	let localLift = 0.03 * ivoryW * (1.0 - smoothstep(0.45, 0.78, luma));
	outRgb += vec3f(localLift * 1.02, localLift, localLift * 0.94);

	return clamp(outRgb, vec3f(0.0), vec3f(1.0));
}

@fragment fn fs(v: V) -> @location(0) vec4f {
	let dims = vec2f(textureDimensions(srcTex));
	let invDims = 1.0 / dims;
	let coord = vec2i(v.position.xy);
	let uv = (vec2f(coord) + vec2f(0.5)) * invDims;

	let center = textureSampleLevel(srcTex, srcSampler, uv, 0.0);
	let st = textureLoad(tensorTex, coord, 0);
	let tangent = st.xy;
	let aniso = st.z;
	let edgeStrength = st.w;

	let maxDim = max(dims.x, dims.y);
	var radius: f32;
	var maxAspect: f32;
	var q: f32;

	if (IS_CUTOUT) {
		if (maxDim <= 128.0) {
			radius = 1.0;
			maxAspect = 2.2;
			q = 8.0;
		} else if (maxDim <= 256.0) {
			radius = 2.0;
			maxAspect = 2.6;
			q = 6.0;
		} else {
			radius = 2.0;
			maxAspect = 3.0;
			q = 6.0;
		}
	} else {
		if (maxDim <= 128.0) {
			radius = 2.0;
			maxAspect = 2.2;
			q = 8.0;
		} else if (maxDim <= 256.0) {
			radius = 3.0;
			maxAspect = 2.6;
			q = 8.0;
		} else {
			radius = 4.0;
			maxAspect = 3.0;
			q = 8.5;
		}
	}

	// Fine-detail & signage edge lock (preserves calligraphy like "Ma" and fine armor trim).
	if (maxDim <= 256.0) {
		let edgeLock = smoothstep(0.24, 0.45, edgeStrength);
		radius = mix(radius, max(1.0, radius - 1.0), edgeLock);
		q = mix(q, 10.0, edgeLock);
	} else {
		let edgeLock = smoothstep(0.32, 0.55, edgeStrength);
		q = mix(q, 9.5, edgeLock);
	}

	let b = max(1.0, radius / (1.0 + aniso));
	let a = min(radius * (1.0 + aniso), b * maxAspect);

	// Map unit disk samples into the tangent-aligned ellipse (a along tangent, b across edge).
	var gridN: i32 = 2;
	if (radius > 3.5) {
		gridN = 4;
	} else if (radius > 2.5) {
		gridN = 3;
	}
	let invGrid = 1.0 / f32(gridN);

	var m = array<vec3f, 8>(
		vec3f(0.0), vec3f(0.0), vec3f(0.0), vec3f(0.0),
		vec3f(0.0), vec3f(0.0), vec3f(0.0), vec3f(0.0)
	);
	var s2 = array<vec3f, 8>(
		vec3f(0.0), vec3f(0.0), vec3f(0.0), vec3f(0.0),
		vec3f(0.0), vec3f(0.0), vec3f(0.0), vec3f(0.0)
	);
	var wSum = array<f32, 8>(0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);

	// 8-sector polynomial weighting parameters (smooth overlap at 22.5 deg, zero by 45 deg).
	let zeta = 0.35;
	let eta = 2.10;
	let invSqrt2 = 0.70710678;

	for (var iy: i32 = -gridN; iy <= gridN; iy++) {
		let sy = f32(iy) * invGrid;
		for (var ix: i32 = -gridN; ix <= gridN; ix++) {
			let sx = f32(ix) * invGrid;
			let r2 = sx * sx + sy * sy;
			if (r2 > 1.0) {
				continue;
			}
			let uT = sx * a;
			let uN = sy * b;
			let offset = vec2f(
				uT * tangent.x - uN * tangent.y,
				uT * tangent.y + uN * tangent.x
			);
			let samp = textureSampleLevel(srcTex, srcSampler, uv + offset * invDims, 0.0);
			let alphaW = select(1.0, smoothstep(0.05, 0.50, samp.a), IS_CUTOUT);
			if (alphaW <= 1e-5) {
				continue;
			}
			let radialW = exp(-2.25 * r2) * alphaW;
			let col = samp.rgb;
			let col2 = col * col;

			let vxx = zeta - eta * sx * sx;
			let vyy = zeta - eta * sy * sy;
			let z0 = max(0.0, sx + vyy);
			let z2 = max(0.0, sy + vxx);
			let z4 = max(0.0, -sx + vyy);
			let z6 = max(0.0, -sy + vxx);

			let rx = invSqrt2 * (sx - sy);
			let ry = invSqrt2 * (sx + sy);
			let rxx = zeta - eta * rx * rx;
			let ryy = zeta - eta * ry * ry;
			let z1 = max(0.0, ry + rxx);
			let z3 = max(0.0, -rx + ryy);
			let z5 = max(0.0, -ry + rxx);
			let z7 = max(0.0, rx + ryy);

			var wk = array<f32, 8>(
				z0 * z0 * radialW,
				z1 * z1 * radialW,
				z2 * z2 * radialW,
				z3 * z3 * radialW,
				z4 * z4 * radialW,
				z5 * z5 * radialW,
				z6 * z6 * radialW,
				z7 * z7 * radialW
			);
			for (var k: i32 = 0; k < 8; k++) {
				let w = wk[k];
				if (w > 0.0) {
					m[k] += col * w;
					s2[k] += col2 * w;
					wSum[k] += w;
				}
			}
		}
	}

	var accRgb = vec3f(0.0);
	var accW = 0.0;
	for (var k: i32 = 0; k < 8; k++) {
		let wk = wSum[k];
		if (wk > 1e-4) {
			let mean = m[k] / wk;
			let variance = max(vec3f(0.0), s2[k] / wk - mean * mean);
			let scalarVar = variance.r + variance.g + variance.b;
			// Bounded (var + eps)^(-q/2) weighting: smooth on flat DXT noise, sharp lock across edges.
			let sectorW = pow(1.0 + scalarVar * 100.0, -0.5 * q);
			accRgb += mean * sectorW;
			accW += sectorW;
		}
	}

	let kuwaharaRgb = select(center.rgb, accRgb / accW, accW > 1e-5);
	let finalRgb = harmonizeLacquer(kuwaharaRgb);
	return vec4f(finalRgb, center.a);
}
`;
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
	noteSubmit?: () => void
) {
	let tensorPipeline: GPURenderPipeline | null = null;
	let opaquePipeline: GPURenderPipeline | null = null;
	let cutoutPipeline: GPURenderPipeline | null = null;
	let nearestRepeatSampler: GPUSampler | null = null;
	let nearestClampSampler: GPUSampler | null = null;
	let linearRepeatSampler: GPUSampler | null = null;
	let linearClampSampler: GPUSampler | null = null;

	let scratchTensor: GPUTexture | null = null;
	let scratchView: GPUTextureView | null = null;
	let scratchW = 0;
	let scratchH = 0;

	let batchDepth = 0;
	let batchEncoder: GPUCommandEncoder | null = null;
	let batchRetired: GPUTexture[] = [];
	let stylizedCount = 0;
	let batchSubmits = 0;
	let singleSubmits = 0;
	let disposed = false;

	/*
	================
	ensurePipelines
	================
	*/
	function ensurePipelines() {
		if ( tensorPipeline && opaquePipeline && cutoutPipeline ) return;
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
		const opaqueModule = created.createShaderModule( {
			label: "texture-stylizer-kuwahara-opaque",
			code: buildKuwaharaWgsl( false )
		} );
		opaquePipeline = created.createRenderPipeline( {
			label: "texture-stylizer-kuwahara-opaque",
			layout: "auto",
			vertex: { module: opaqueModule, entryPoint: "vs" },
			fragment: { module: opaqueModule, entryPoint: "fs", targets: [ { format: "rgba8unorm" } ] },
			primitive: { topology: "triangle-list" }
		} );
		const cutoutModule = created.createShaderModule( {
			label: "texture-stylizer-kuwahara-cutout",
			code: buildKuwaharaWgsl( true )
		} );
		cutoutPipeline = created.createRenderPipeline( {
			label: "texture-stylizer-kuwahara-cutout",
			layout: "auto",
			vertex: { module: cutoutModule, entryPoint: "vs" },
			fragment: { module: cutoutModule, entryPoint: "fs", targets: [ { format: "rgba8unorm" } ] },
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
	ensureScratch

	Reuses one rgba16float scratch texture across passes; grows monotonically
	during a batch, deferring retirement of replaced scratch until post-submit.
	================
	*/
	function ensureScratch( gpu: GPUDevice, width: number, height: number ): GPUTextureView {
		if ( scratchTensor && scratchView && scratchW >= width && scratchH >= height ) {
			return scratchView;
		}
		const nextW = Math.max( scratchW, width );
		const nextH = Math.max( scratchH, height );
		const next = gpu.createTexture( {
			label: "texture-stylizer-scratch-tensor",
			size: [ nextW, nextH ],
			format: "rgba16float",
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
		} );
		if ( scratchTensor ) {
			if ( batchEncoder ) batchRetired.push( scratchTensor );
			else retire( scratchTensor );
		}
		scratchTensor = next;
		scratchView = next.createView();
		scratchW = nextW;
		scratchH = nextH;
		return scratchView;
	}

	/*
	================
	releaseScratch
	================
	*/
	function releaseScratch() {
		if ( scratchTensor ) {
			if ( batchEncoder ) batchRetired.push( scratchTensor );
			else retire( scratchTensor );
		}
		scratchTensor = null;
		scratchView = null;
		scratchW = 0;
		scratchH = 0;
	}

	/*
	================
	encodeTexture

	Encodes Pass A (Structure Tensor), Pass B (Anisotropic Kuwahara + Lacquer
	Harmonization) for every layer's mip 0, and the full mip chain into encoder.
	================
	*/
	function encodeTexture(
		gpu: GPUDevice,
		encoder: GPUCommandEncoder,
		source: GPUTexture,
		width: number,
		height: number,
		layers: number,
		preset: StylizePreset,
		clamped: boolean
	): GPUTexture {
		const levels = 1 + Math.floor( Math.log2( Math.max( width, height ) ) );
		const target = gpu.createTexture( {
			label: `muc-mai-stylized-${preset}`,
			size: [ width, height, layers ],
			mipLevelCount: levels,
			format: "rgba8unorm",
			usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT
		} );
		try {
			const tensorView = ensureScratch( gpu, width, height );
			const passASampler = clamped ? nearestClampSampler! : nearestRepeatSampler!;
			const passBSampler = clamped ? linearClampSampler! : linearRepeatSampler!;
			const passBPipeline = preset === "cutout" ? cutoutPipeline! : opaquePipeline!;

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
				tensorPass.setViewport( 0, 0, width, height, 0, 1 );
				tensorPass.setPipeline( tensorPipeline! );
				tensorPass.setBindGroup( 0, tensorBinding );
				tensorPass.draw( 3 );
				tensorPass.end();

				const kuwaharaBinding = gpu.createBindGroup( {
					layout: passBPipeline.getBindGroupLayout( 0 ),
					entries: [
						{ binding: 0, resource: srcView },
						{ binding: 1, resource: passBSampler },
						{ binding: 2, resource: tensorView }
					]
				} );
				const kuwaharaPass = encoder.beginRenderPass( {
					label: "texture-stylizer-pass-b",
					colorAttachments: [ { view: dstView, loadOp: "clear", storeOp: "store" } ]
				} );
				kuwaharaPass.setPipeline( passBPipeline );
				kuwaharaPass.setBindGroup( 0, kuwaharaBinding );
				kuwaharaPass.draw( 3 );
				kuwaharaPass.end();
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
		/*
		================
		beginBatch

		Collapses subsequent stylize() calls into one GPU command buffer submit.
		Supports nested calls cleanly via depth tracking.
		================
		*/
		beginBatch() {
			if ( disposed ) throw Error( "Texture stylizer disposed" );
			batchDepth++;
		},

		/*
		================
		endBatch

		Submits any recorded batch work in one queue.submit and retires scratch VRAM.
		================
		*/
		endBatch() {
			if ( batchDepth === 0 ) return;
			batchDepth--;
			if ( batchDepth > 0 ) return;
			const encoder = batchEncoder;
			batchEncoder = null;
			const retired = batchRetired;
			batchRetired = [];
			try {
				if ( encoder ) {
					current().queue.submit( [ encoder.finish() ] );
					noteSubmit?.();
					batchSubmits++;
				}
			} finally {
				for ( const tex of retired ) retire( tex );
				releaseScratch();
			}
		},

		/*
		================
		stylize

		Produces a stylized rgba8unorm + mipmapped copy of source (mip 0).
		Textures <= 16px return source unchanged with zero GPU allocation.
		================
		*/
		stylize(
			source: GPUTexture,
			width: number,
			height: number,
			layers: number,
			preset: StylizePreset,
			clamped: boolean
		): GPUTexture {
			if ( disposed ) throw Error( "Texture stylizer disposed" );
			if ( width <= 16 || height <= 16 ) return source;
			const gpu = current();
			ensurePipelines();
			if ( batchDepth > 0 ) {
				batchEncoder ??= gpu.createCommandEncoder( { label: "texture-stylizer-batch" } );
				return encodeTexture( gpu, batchEncoder, source, width, height, layers, preset, clamped );
			}
			const encoder = gpu.createCommandEncoder( { label: "texture-stylizer-single" } );
			try {
				const result = encodeTexture( gpu, encoder, source, width, height, layers, preset, clamped );
				gpu.queue.submit( [ encoder.finish() ] );
				noteSubmit?.();
				singleSubmits++;
				return result;
			} finally {
				releaseScratch();
			}
		},

		releaseScratch,

		stats(): TextureStylizerStats {
			return {
				initialized: tensorPipeline !== null,
				scratchActive: scratchTensor !== null,
				stylizedCount,
				batchSubmits,
				singleSubmits
			};
		},

		dispose() {
			if ( disposed ) return;
			disposed = true;
			batchDepth = 0;
			batchEncoder = null;
			for ( const tex of batchRetired ) tex.destroy();
			batchRetired = [];
			if ( scratchTensor ) scratchTensor.destroy();
			scratchTensor = null;
			scratchView = null;
			scratchW = 0;
			scratchH = 0;
			tensorPipeline = null;
			opaquePipeline = null;
			cutoutPipeline = null;
			nearestRepeatSampler = null;
			nearestClampSampler = null;
			linearRepeatSampler = null;
			linearClampSampler = null;
		}
	};
}
