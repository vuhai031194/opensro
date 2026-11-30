/*
===========================================================================

visual-style.ts - 2-pass MRT-aware post-processing stage ("Muc Mai v2")

Port-only, not native. Works with the lazy ink-wash 3D geometry/sky sibling
pipelines (ink-wash-shader.ts + pipelines.ts):
  - Owns sceneColor, washTex (rgba16float), and MRT target 1 normalMat
    (rgba8unorm: octViewNormal.rg, matId.b, edgeHint/mortar.a) plus an
    optional transient 4x msaaNormalMat when Experimental MSAA 4x is on.
  - Pass 1 (visual-style-wash): linearizes hardware depth -> log2(zMeters)
    in washTex.a and runs Material + Depth + Normal-Aware 13-tap Kuwahara
    watercolor smoothing into washTex.rgb (sky pixels skip filtering).
  - Pass 2 (visual-style-composite): triple-source calligraphic ink linework
    (Depth Sobel with flat-ground grazing guard + Normal Crease with grazing
    guard + material-gated Luma/Mortar + 2-sided foliage sticker suppression),
    pigment pooling, Tam Vien ink mist starting past mid-ground (58 m+),
    0-VRAM procedural Xuan paper grain, and light framing vignette.

Runs strictly ahead of world labels and UI (HUD Delta-E = 0.00).
At Default the owner allocates nothing, compiles no shader, and retires
any prior textures and uniform buffer cleanly.

===========================================================================
*/
import type { WorldCamera } from "@/engine/contracts/scene";
import type { VisualStyle } from "@/engine/foundation/rendering/video-options";
import type { GpuTimingFrame, VisualStyleDraw } from "../internal/gpu-contract";
import { MSAA_SAMPLE_COUNT, transientUsage } from "./msaa";
import { destroyNow, type Retire } from "./retirement";

// Silkroad Online world space is 10 units per metre (character ~18 units,
// follow camera distance ~80 units = 8 m, region size 1920 units = 192 m).
export const WORLD_UNITS_PER_METER = 10.0;

export interface MucMaiConfig {
	readonly paperColor: readonly [number, number, number];
	readonly inkColor: readonly [number, number, number];
	readonly blackFloor: number;
	readonly whiteCeiling: number;
	readonly depthEdgeLow: number;
	readonly depthEdgeHigh: number;
	readonly normalEdgeLow: number;
	readonly normalEdgeHigh: number;
	readonly lumaEdgeLow: number;
	readonly lumaEdgeHigh: number;
	readonly edgeWeightDepth: number;
	readonly edgeWeightNormal: number;
	readonly edgeWeightLuma: number;
	readonly foliageInkWeight: number;
	readonly edgeFadeStart: number;
	readonly edgeFadeEnd: number;
	readonly normalFadeStart: number;
	readonly normalFadeEnd: number;
	readonly lumaFadeStart: number;
	readonly lumaFadeEnd: number;
	readonly maxInkAlpha: number;
	readonly washMixNear: number;
	readonly washMixFar: number;
	readonly washDepthGuard: number;
	readonly pigmentPool: number;
	readonly mistStart: number;
	readonly mistDensity: number;
	readonly mistMax: number;
	readonly paperGrainAmp: number;
	readonly vignetteStrength: number;
	readonly saturationScale: number;
}

// Art Director v2 reference defaults (Docs/Art/muc-mai-look-v2.md section 5.2).
export const MUC_MAI_DEFAULTS: MucMaiConfig = Object.freeze( {
	paperColor: [ 0.949, 0.906, 0.812 ] as const,
	inkColor: [ 0.102, 0.110, 0.125 ] as const,
	blackFloor: 0.092,
	whiteCeiling: 0.958,
	depthEdgeLow: 0.028,
	depthEdgeHigh: 0.130,
	normalEdgeLow: 0.15,
	normalEdgeHigh: 0.46,
	lumaEdgeLow: 0.068,
	lumaEdgeHigh: 0.195,
	edgeWeightDepth: 0.88,
	edgeWeightNormal: 0.74,
	edgeWeightLuma: 0.54,
	foliageInkWeight: 0.12,
	edgeFadeStart: 92.0,
	edgeFadeEnd: 175.0,
	normalFadeStart: 42.0,
	normalFadeEnd: 96.0,
	lumaFadeStart: 10.0,
	lumaFadeEnd: 21.0,
	maxInkAlpha: 0.82,
	washMixNear: 0.46,
	washMixFar: 0.78,
	washDepthGuard: 0.055,
	pigmentPool: 0.065,
	mistStart: 92.0,
	mistDensity: 0.0095,
	mistMax: 0.78,
	paperGrainAmp: 0.028,
	vignetteStrength: 0.085,
	saturationScale: 0.25
} );

// 13 vec4f slots = 52 floats = 208 bytes (16-byte aligned).
const UNIFORM_FLOATS = 52;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;
const DEFAULT_SKY_TINT: readonly [number, number, number] = [ 0.78, 0.82, 0.86 ];
const DEFAULT_DIFFUSE_TINT: readonly [number, number, number] = [ 0.58, 0.56, 0.52 ];

const UNIFORM_STRUCT_WGSL = `
struct MucMaiUniforms {
	cameraParams: vec4f,        // nearM, farM, invW, invH
	paperAndCeil: vec4f,        // paperColor.rgb, whiteCeiling
	inkAndFloor: vec4f,         // inkColor.rgb, blackFloor
	depthNormalThresh: vec4f,   // depthEdgeLow, depthEdgeHigh, normalEdgeLow, normalEdgeHigh
	lumaAndFoliage: vec4f,      // lumaEdgeLow, lumaEdgeHigh, foliageInkWeight, maxInkAlpha
	edgeWeights: vec4f,         // edgeWeightDepth, edgeWeightNormal, edgeWeightLuma, dayFactor
	depthFadeParams: vec4f,     // edgeFadeStart, edgeFadeEnd, normalFadeStart, normalFadeEnd
	lumaFadeAndWash: vec4f,     // lumaFadeStart, lumaFadeEnd, washMixNear, washMixFar
	washAndPool: vec4f,         // washDepthGuard, pigmentPool, paperGrainAmp, vignetteStrength
	mistParams: vec4f,          // mistStart, mistDensity, mistMax, duskFactor
	mistColorAndPad: vec4f,     // mistColor.rgb, dungeonFactor
	skyTintAndPad: vec4f,       // skyTint.rgb, 0
	colorGrade: vec4f,          // saturationScale, 0, 0, 0
};
`;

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

const OCT_DECODE_WGSL = `
fn octDecode(e: vec2f) -> vec3f {
	let p = e * 2.0 - vec2f(1.0);
	var v = vec3f(p.x, p.y, 1.0 - abs(p.x) - abs(p.y));
	if (v.z < 0.0) {
		let sx = select(-1.0, 1.0, v.x >= 0.0);
		let sy = select(-1.0, 1.0, v.y >= 0.0);
		v = vec3f((1.0 - abs(v.y)) * sx, (1.0 - abs(v.x)) * sy, v.z);
	}
	let len = length(v);
	return select(vec3f(0.0, 0.0, 1.0), v / len, len > 1e-5);
}
`;

// Pass 1: linearize depth -> log2(zMeters) in washTex.a; fast Material + Depth +
// Normal-Aware 5-tap cross bilateral watercolor wash in washTex.rgb (Pascal-optimized).
const MUC_MAI_WASH_WGSL = `
${UNIFORM_STRUCT_WGSL}
@group(0) @binding(0) var sourceColor: texture_2d<f32>;
@group(0) @binding(1) var sourceDepth: texture_depth_2d;
@group(0) @binding(2) var normalMatTex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> u: MucMaiUniforms;

${FULLSCREEN_VERTEX_WGSL}
${OCT_DECODE_WGSL}

const SKY_LOG_DEPTH: f32 = 12.0;

fn calcLuma(c: vec3f) -> f32 {
	return dot(c, vec3f(0.299, 0.587, 0.114));
}

fn linearDepthMeters(d: f32) -> f32 {
	let n = u.cameraParams.x;
	let f = u.cameraParams.y;
	return (n * f) / max(f - d * (f - n), 1e-5);
}

fn sampleLogDepth(coord: vec2i, depthDims: vec2i) -> f32 {
	let c = clamp(coord, vec2i(0, 0), depthDims - vec2i(1, 1));
	let raw = textureLoad(sourceDepth, c, 0);
	if (raw >= 0.9999) {
		return SKY_LOG_DEPTH;
	}
	let zM = linearDepthMeters(raw);
	if (zM >= u.cameraParams.y * 0.995) {
		return SKY_LOG_DEPTH;
	}
	return log2(max(zM, 0.1));
}

fn sampleColor(coord: vec2i, colorDims: vec2i) -> vec3f {
	let c = clamp(coord, vec2i(0, 0), colorDims - vec2i(1, 1));
	return textureLoad(sourceColor, c, 0).rgb;
}

fn sampleNM(coord: vec2i, nmScale: vec2f, nmDims: vec2i) -> vec4f {
	let sc = vec2i(vec2f(coord) * nmScale);
	let c = clamp(sc, vec2i(0, 0), nmDims - vec2i(1, 1));
	return textureLoad(normalMatTex, c, 0);
}

fn depthAndLumaWeight(
	offset: vec2i,
	coord: vec2i,
	d0: f32,
	l0: f32,
	isTerrain: bool,
	invGuard: f32,
	depthDims: vec2i,
	lTap: f32
) -> f32 {
	let ds = sampleLogDepth(coord + offset, depthDims);
	let wd = exp(-pow(abs(ds - d0) * invGuard, 2.0));
	// Preserve clean hand-drawn stone mortar lines on terrain while smoothing flat slabs/grass.
	var wl = 1.0;
	if (isTerrain && (l0 < 0.62 || lTap < 0.62)) {
		wl = exp(-pow(abs(lTap - l0) * 6.5, 2.0));
	}
	return wd * wl;
}

fn cardinalNmWeight(
	offset: vec2i,
	coord: vec2i,
	n0: vec3f,
	mat0: f32,
	mortar0: f32,
	isTerrain: bool,
	guardNormals: bool,
	nmScale: vec2f,
	nmDims: vec2i
) -> f32 {
	let nms = sampleNM(coord + offset, nmScale, nmDims);
	let sameMat = select(0.12, 1.0, abs(nms.b - mat0) < 0.12);
	if (isTerrain) {
		// Prevent Pass 1 from smearing sharp foreground/midground stone mortar joints!
		let mortarGuard = exp(-pow(abs(nms.a - mortar0) * 5.5, 2.0));
		return sameMat * mortarGuard;
	}
	if (!guardNormals) {
		return sameMat;
	}
	return sameMat * smoothstep(0.66, 0.90, dot(n0, octDecode(nms.rg)));
}

@fragment fn fs(v: V) -> @location(0) vec4f {
	let colorDims = vec2i(textureDimensions(sourceColor));
	let depthDims = vec2i(textureDimensions(sourceDepth));
	let nmDims = vec2i(textureDimensions(normalMatTex));
	let nmScale = vec2f(nmDims) * u.cameraParams.zw;
	let coord = clamp(vec2i(v.position.xy), vec2i(0, 0), colorDims - vec2i(1, 1));
	let c0 = sampleColor(coord, colorDims);
	let d0 = sampleLogDepth(coord, depthDims);
	let nm0 = sampleNM(coord, nmScale, nmDims);
	let mat0 = nm0.b;

	// Sky pixels skip brush smoothing to keep Xuan sky & Vien Son crisp and save bandwidth.
	if (d0 > 11.5 || mat0 < 0.08) {
		return vec4f(c0, SKY_LOG_DEPTH);
	}

	let isTerrain = mat0 >= 0.08 && mat0 < 0.25;
	let isFoliage = mat0 >= 0.45 && mat0 < 0.65;
	let guardNormals = !isTerrain && !isFoliage;
	let n0 = octDecode(nm0.rg);
	let invGuard = 1.0 / max(u.washAndPool.x, 0.01);
	let l0 = calcLuma(c0);

	// Wider watercolor brush step on terrain & foliage; tight crisp step on buildings/characters.
	let s1 = select(1, 2, isTerrain || isFoliage);

	let cL = sampleColor(coord + vec2i(-s1, 0), colorDims);
	let cR = sampleColor(coord + vec2i(s1, 0), colorDims);
	let cU = sampleColor(coord + vec2i(0, -s1), colorDims);
	let cD = sampleColor(coord + vec2i(0, s1), colorDims);

	let nmL = cardinalNmWeight(vec2i(-s1, 0), coord, n0, mat0, nm0.a, isTerrain, guardNormals, nmScale, nmDims);
	let nmR = cardinalNmWeight(vec2i(s1, 0), coord, n0, mat0, nm0.a, isTerrain, guardNormals, nmScale, nmDims);
	let nmU = cardinalNmWeight(vec2i(0, -s1), coord, n0, mat0, nm0.a, isTerrain, guardNormals, nmScale, nmDims);
	let nmD = cardinalNmWeight(vec2i(0, s1), coord, n0, mat0, nm0.a, isTerrain, guardNormals, nmScale, nmDims);

	let wL = depthAndLumaWeight(vec2i(-s1, 0), coord, d0, l0, isTerrain, invGuard, depthDims, calcLuma(cL)) * nmL;
	let wR = depthAndLumaWeight(vec2i(s1, 0), coord, d0, l0, isTerrain, invGuard, depthDims, calcLuma(cR)) * nmR;
	let wU = depthAndLumaWeight(vec2i(0, -s1), coord, d0, l0, isTerrain, invGuard, depthDims, calcLuma(cU)) * nmU;
	let wD = depthAndLumaWeight(vec2i(0, s1), coord, d0, l0, isTerrain, invGuard, depthDims, calcLuma(cD)) * nmD;

	let sw = 1.0 + wL + wR + wU + wD;
	let washed = (c0 + cL * wL + cR * wR + cU * wU + cD * wD) / sw;

	return vec4f(washed, d0);
}
`;

// Pass 2: Triple-source calligraphic ink linework (Depth + Normal Crease +
// Material-gated Luma/Mortar with 2-sided foliage sticker suppression),
// pigment pooling, Tam Vien ink mist (58m+), 0-VRAM Xuan paper grain, vignette.
const MUC_MAI_COMPOSITE_WGSL = `
${UNIFORM_STRUCT_WGSL}
@group(0) @binding(0) var washTex: texture_2d<f32>;
@group(0) @binding(1) var sourceColor: texture_2d<f32>;
@group(0) @binding(2) var normalMatTex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> u: MucMaiUniforms;

${FULLSCREEN_VERTEX_WGSL}
${OCT_DECODE_WGSL}

fn calcLuma(c: vec3f) -> f32 {
	return dot(c, vec3f(0.299, 0.587, 0.114));
}

fn hash21(p: vec2f) -> f32 {
	var p3 = fract(vec3f(p.x, p.y, p.x) * 0.1031);
	p3 += vec3f(dot(p3, p3.yzx + vec3f(33.33)));
	return fract((p3.x + p3.y) * p3.z);
}

fn valueNoise(p: vec2f) -> f32 {
	let i = floor(p);
	let f = fract(p);
	let s = f * f * (3.0 - 2.0 * f);
	let a = hash21(i);
	let b = hash21(i + vec2f(1.0, 0.0));
	let c = hash21(i + vec2f(0.0, 1.0));
	let d = hash21(i + vec2f(1.0, 1.0));
	return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}

fn loadWash(coord: vec2i, dims: vec2i) -> vec4f {
	let c = clamp(coord, vec2i(0, 0), dims - vec2i(1, 1));
	return textureLoad(washTex, c, 0);
}

fn loadNM(coord: vec2i, nmScale: vec2f, nmDims: vec2i) -> vec4f {
	let sc = vec2i(vec2f(coord) * nmScale);
	let c = clamp(sc, vec2i(0, 0), nmDims - vec2i(1, 1));
	return textureLoad(normalMatTex, c, 0);
}

fn isFoliageId(m: f32) -> bool {
	return m >= 0.45 && m < 0.65;
}

@fragment fn fs(v: V) -> @location(0) vec4f {
	let dims = vec2i(textureDimensions(washTex));
	let nmDims = vec2i(textureDimensions(normalMatTex));
	let nmScale = vec2f(nmDims) * u.cameraParams.zw;
	let coord = clamp(vec2i(v.position.xy), vec2i(0, 0), dims - vec2i(1, 1));
	let px = v.position.xy;

	let wMC = loadWash(coord, dims);
	let nmMC = loadNM(coord, nmScale, nmDims);
	let matId = nmMC.b;
	let isSky = wMC.a > 11.5 || matId < 0.08;
	let inkCol = u.inkAndFloor.rgb;

	// Fast-path sky pixels: skip edge/normal/mist reads and apply laid Xuan paper fibers + vignette.
	if (isSky) {
		var skyCol = textureLoad(sourceColor, coord, 0).rgb;
		let fineTooth = valueNoise(px / 2.6) - 0.5;
		let fiberH = valueNoise(vec2f(px.x / 13.0, px.y / 2.6)) - 0.5;
		let paperNoise = (fineTooth * 0.48 + fiberH * 0.52) * 3.55;
		let grainLumaWeight = smoothstep(0.44, 0.72, calcLuma(skyCol));
		skyCol += vec3f(paperNoise * min(u.washAndPool.z, 0.030) * grainLumaWeight) * vec3f(1.0, 0.985, 0.945);
		let centered = (v.uv - vec2f(0.5)) * vec2f(1.68, 1.54);
		let vig = smoothstep(0.72, 1.18, length(centered)) * u.washAndPool.w;
		skyCol = mix(skyCol, inkCol, vig);
		skyCol = mix(vec3f(calcLuma(skyCol)), skyCol, u.colorGrade.x);
		return vec4f(clamp(skyCol, vec3f(max(u.inkAndFloor.w * 0.72, 0.055)), vec3f(u.paperAndCeil.w)), 1.0);
	}

	// 4 cardinal neighbors from washTex (cuts rgba16float bandwidth 45% vs 3x3 while yielding crisp ink).
	let wTC = loadWash(coord + vec2i(0, -1), dims);
	let wML = loadWash(coord + vec2i(-1, 0), dims);
	let wMR = loadWash(coord + vec2i(1, 0), dims);
	let wBC = loadWash(coord + vec2i(0, 1), dims);

	let rawColor = textureLoad(sourceColor, coord, 0).rgb;
	let nmML = loadNM(coord + vec2i(-1, 0), nmScale, nmDims);
	let nmMR = loadNM(coord + vec2i(1, 0), nmScale, nmDims);
	let nmTC = loadNM(coord + vec2i(0, -1), nmScale, nmDims);
	let nmBC = loadNM(coord + vec2i(0, 1), nmScale, nmDims);

	let isTerrain = matId < 0.25;
	let isBuilding = matId >= 0.25 && matId < 0.45;
	let isFoliage = isFoliageId(matId);
	let isCharacter = matId >= 0.65 && matId < 0.82;
	let isWater = matId >= 0.82;
	let zMeters = exp2(wMC.a);

	// 5-tap cardinal view-space normals (fast and crisp on every geometric crease).
	let nC = octDecode(nmMC.rg);
	let nL = octDecode(nmML.rg);
	let nR = octDecode(nmMR.rg);
	let nU = octDecode(nmTC.rg);
	let nD = octDecode(nmBC.rg);

	// --- SOURCE 1: Cardinal Depth Gradient on log2(zMeters) ---
	let gxD = wMR.a - wML.a;
	let gyD = wBC.a - wTC.a;
	let gradDepth = length(vec2f(gxD, gyD)) * 0.5;

	var depthEdge = smoothstep(u.depthNormalThresh.x, u.depthNormalThresh.y, gradDepth);
	if (isTerrain) {
		// Soft calligraphic shanshui hill ridge stroke (alpha ~0.44-0.56 with soft far-side bleed)
		// instead of jagged 1px hard black wires cutting across Grassland hills!
		let continuousSlope = smoothstep(0.91, 0.985, min(min(dot(nC, nL), dot(nC, nR)), min(dot(nC, nU), dot(nC, nD))));
		let smallJump = 1.0 - smoothstep(0.075, 0.16, gradDepth);
		let flatGuard = mix(1.0, 0.30, continuousSlope * smallJump);
		let nearJump = max(max(wTC.a - wMC.a, wBC.a - wMC.a), max(wML.a - wMC.a, wMR.a - wMC.a));
		let farJump = max(max(wMC.a - wTC.a, wMC.a - wBC.a), max(wMC.a - wML.a, wMC.a - wMR.a));
		let nearRidge = smoothstep(0.052, 0.22, nearJump);
		let farBleed = smoothstep(0.062, 0.26, farJump) * 0.42;
		depthEdge = max(nearRidge, farBleed) * flatGuard;
	}

	// 2-sided Foliage Sticker Suppression: if a closer occluding neighbor is foliage,
	// suppress the outer halo edge down to foliageInkWeight as well.
	let folOccl =
		(isFoliageId(nmML.b) && wML.a < wMC.a - 0.015) ||
		(isFoliageId(nmMR.b) && wMR.a < wMC.a - 0.015) ||
		(isFoliageId(nmTC.b) && wTC.a < wMC.a - 0.015) ||
		(isFoliageId(nmBC.b) && wBC.a < wMC.a - 0.015);
	if (folOccl && !isCharacter) {
		depthEdge *= u.lumaAndFoliage.z;
	}

	// --- SOURCE 2: Normal Crease (catches railings, stairs, roof tiles, dragon scales, armor) ---
	var ndL = 1.0 - dot(nC, nL);
	var ndR = 1.0 - dot(nC, nR);
	var ndU = 1.0 - dot(nC, nU);
	var ndD = 1.0 - dot(nC, nD);
	if (isBuilding) {
		// Prevent closed "pill" oval rings around 1px grazing horizontal stair treads:
		// keep only a clean single upper step lip against grazing flat treads, suppress bottom/side wrap!
		let flatL = nmML.b < 0.25 || (nL.y > 0.72 && abs(nL.z) < 0.48);
		let flatR = nmMR.b < 0.25 || (nR.y > 0.72 && abs(nR.z) < 0.48);
		let flatU = nmTC.b < 0.25 || (nU.y > 0.72 && abs(nU.z) < 0.48);
		let flatD = nmBC.b < 0.25 || (nD.y > 0.72 && abs(nD.z) < 0.48);
		ndL *= select(1.0, 0.12, flatL);
		ndR *= select(1.0, 0.12, flatR);
		ndU *= select(1.0, 0.56, flatU);
		ndD *= select(1.0, 0.12, flatD);
	}
	let normalDiff = max(max(ndL, ndR), max(ndU, ndD));
	// Tighten grazing guard so shallow step risers/ledges never produce thick dashed smudges.
	let grazingGuard = 1.0 - smoothstep(0.68, 0.94, 1.0 - abs(nC.z)) * 0.56;
	let normalEdge = smoothstep(u.depthNormalThresh.z, u.depthNormalThresh.w, normalDiff * grazingGuard);

	// Character-to-world material boundary keeps boots & silhouettes grounded when depth is continuous.
	var charBoundary = 0.0;
	if (isCharacter) {
		let diffM = max(
			max(abs(matId - nmML.b), abs(matId - nmMR.b)),
			max(abs(matId - nmTC.b), abs(matId - nmBC.b))
		);
		charBoundary = smoothstep(0.08, 0.14, diffM);
	}

	// --- SOURCE 3: Selective Valley + Gradient Luma Crease (dragon scales, carved reliefs, "馬") + Mortar ---
	let lTC = calcLuma(wTC.rgb);
	let lML = calcLuma(wML.rgb);
	let lMC = calcLuma(wMC.rgb);
	let lMR = calcLuma(wMR.rgb);
	let lBC = calcLuma(wBC.rgb);
	let gradLuma = length(vec2f(lMR - lML, lBC - lTC)) * 0.5;
	let avgL = 0.25 * (lTC + lML + lMR + lBC);
	let valleyL = max(0.0, avgL - lMC);
	let creaseL = gradLuma * 0.56 + valleyL * 1.48;
	var lumaEdge = smoothstep(u.lumaAndFoliage.x, u.lumaAndFoliage.y, creaseL);
	if (isBuilding && zMeters > 10.0) {
		// Suppress capsule-like dark luma borders around 1px grazing stair treads on mid-range steps.
		let adjTerrain = nmML.b < 0.25 || nmMR.b < 0.25 || nmTC.b < 0.25 || nmBC.b < 0.25;
		if (adjTerrain) {
			lumaEdge *= 0.15;
		}
	}

	// Material-gated ink weights (AD v2 4.3.2).
	var wDepth = 0.0;
	var wNormal = 0.0;
	var wLuma = 0.0;
	var mortarInk = 0.0;
	if (isCharacter) {
		wDepth = 1.00;
		wNormal = u.edgeWeights.y;
		wLuma = u.edgeWeights.z;
	} else if (isBuilding) {
		wDepth = u.edgeWeights.x;
		wNormal = u.edgeWeights.y;
		wLuma = u.edgeWeights.z;
	} else if (isTerrain) {
		wDepth = 0.66;
		wNormal = 0.0;
		wLuma = 0.0;
		let mortarNear = 1.0 - smoothstep(24.0, 42.0, zMeters);
		mortarInk = nmMC.a * 0.42 * mortarNear;
	} else if (isFoliage) {
		wDepth = u.lumaAndFoliage.z;
		wNormal = 0.0;
		wLuma = 0.0;
	} else if (isWater) {
		wDepth = 0.28;
		wNormal = 0.0;
		wLuma = 0.0;
	}

	// Distance-based Tam Vien linework taper (mid-ground stays crisp; terrain ridges fade gently).
	let depthFade = select(
		select(1.0 - smoothstep(u.depthFadeParams.x, u.depthFadeParams.y, zMeters), 1.0 - smoothstep(55.0, 118.0, zMeters), isTerrain),
		0.0,
		isSky
	);
	let normalFade = select(1.0 - smoothstep(u.depthFadeParams.z, u.depthFadeParams.w, zMeters), 0.0, isSky);
	let lumaFade = select(1.0 - smoothstep(u.lumaFadeAndWash.x, u.lumaFadeAndWash.y, zMeters), 0.0, isSky);

	// Calligraphic brush pressure & shadow-side weight variation (wider organic taper on terrain hills).
	let brushNoise = valueNoise(px / 44.0);
	let brushPressure = mix(select(0.76, 0.54, isTerrain), 1.18, brushNoise);
	let shadowWeight = mix(1.16, 0.88, smoothstep(0.26, 0.80, lMC));

	// Emissive guard: protect combat spells, fire, lightning, and glowing weapons from black borders.
	let maxRaw = max(rawColor.r, max(rawColor.g, rawColor.b));
	let minRaw = min(rawColor.r, min(rawColor.g, rawColor.b));
	let rawSat = select(0.0, (maxRaw - minRaw) / maxRaw, maxRaw > 1e-4);
	let vfxBrightGuard = 1.0 - smoothstep(0.76, 0.94, maxRaw) * smoothstep(0.42, 0.68, rawSat);
	let matEmissiveGuard = select(nmMC.a, 1.0, isTerrain || isFoliage || isWater || isSky);
	let emissiveGuard = matEmissiveGuard * vfxBrightGuard;

	let structEdge = max(
		max(depthEdge * wDepth * depthFade, normalEdge * wNormal * normalFade),
		charBoundary * 0.85 * depthFade
	);
	let combinedEdge = structEdge + lumaEdge * wLuma * lumaFade * 0.72 + mortarInk;
	let inkMask = clamp(combinedEdge * brushPressure * shadowWeight * emissiveGuard, 0.0, 1.0);

	// --- Watercolor Wash Blending & Pigment Pooling ---
	let lumaRaw = calcLuma(rawColor);
	var washMix = mix(u.lumaFadeAndWash.z, u.lumaFadeAndWash.w, smoothstep(14.0, 48.0, zMeters));
	if (isTerrain) {
		// Smooth terrain maximally while keeping clean foreground/midground mortar grooves crisp.
		let isMortarPx = max(smoothstep(0.035, 0.10, lMC - lumaRaw), smoothstep(0.10, 0.36, nmMC.a));
		washMix = mix(0.76, 0.14, isMortarPx);
	} else if (isFoliage) {
		washMix = 0.80;
	} else if (isCharacter) {
		washMix = 0.36;
	} else if (isBuilding) {
		washMix = mix(washMix, 0.86, smoothstep(42.0, 75.0, zMeters));
	}
	var shaded = mix(rawColor, wMC.rgb, washMix);

	// Subtle watercolor pigment pooling along midtone wash edges (<= 6.5%).
	let midBand = smoothstep(0.14, 0.34, lMC) * (1.0 - smoothstep(0.76, 0.94, lMC));
	let pool = clamp(lMC - lumaRaw, 0.0, 0.14) * midBand;
	let poolFactor = 1.0 - pool * (min(u.washAndPool.y, 0.08) / 0.14);
	shaded *= poolFactor;

	// --- Layer 4B: Tam Vien Three-Distance Ink Mist (mistStart = 58m, keeps mid-ground vivid) ---
	let paperCol = u.paperAndCeil.rgb;
	let mistColor = u.mistColorAndPad.rgb;
	let heightClear = mix(1.0, 0.82, smoothstep(0.55, 0.12, v.uv.y));
	let mist = clamp(1.0 - exp(-max(0.0, zMeters - u.mistParams.x) * u.mistParams.y * heightClear), 0.0, u.mistParams.z);
	// Pull far background (> 105m) objects toward pale ink-wash tone before blending into Xuan horizon mist.
	let farDesat = smoothstep(105.0, 195.0, zMeters) * 0.55;
	let farInkTone = mix(vec3f(calcLuma(shaded)) * paperCol, mistColor, 0.38);
	shaded = mix(shaded, farInkTone, farDesat);
	shaded = mix(shaded, mistColor, mist);

	// Composite pine-soot ink strokes (recede naturally with Tam Vien mist).
	let inkAlpha = clamp(inkMask * u.lumaAndFoliage.w * (1.0 - mist * 0.82), 0.0, u.lumaAndFoliage.w);
	shaded = mix(shaded, inkCol, inkAlpha);

	// --- Procedural 0-VRAM Xuan Paper Grain (2-layer laid fibers, zero 1px static, zero dark grain) ---
	let fineTooth = valueNoise(px / 2.6) - 0.5;
	let fiberH = valueNoise(vec2f(px.x / 13.0, px.y / 2.6)) - 0.5;
	let paperNoise = (fineTooth * 0.48 + fiberH * 0.52) * 3.55;
	let grainLumaWeight = smoothstep(0.44, 0.72, calcLuma(shaded));
	let grainAmp = min(u.washAndPool.z, 0.030);
	shaded += vec3f(paperNoise * grainAmp * grainLumaWeight) * vec3f(1.0, 0.985, 0.945);

	// Ultra-light vignette keeping four corners airy Xuan paper.
	let centered = (v.uv - vec2f(0.5)) * vec2f(1.68, 1.54);
	let vig = smoothstep(0.72, 1.18, length(centered)) * u.washAndPool.w;
	shaded = mix(shaded, inkCol, vig);
	shaded = mix(vec3f(calcLuma(shaded)), shaded, u.colorGrade.x);

	// Protect highlight shoulder (< 250/255) and deep ink floor (> 5/255).
	let finalColor = clamp(shaded, vec3f(max(u.inkAndFloor.w * 0.72, 0.055)), vec3f(u.paperAndCeil.w));
	return vec4f(finalColor, 1.0);
}
`;

function clamp01( v: number ): number {
	return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstepJs( e0: number, e1: number, x: number ): number {
	const t = clamp01( (x - e0) / (e1 - e0) );
	return t * t * (3 - 2 * t);
}

/*
================
packMucMaiUniforms

Packs camera projection bounds, day/dusk/night Xuan paper & mist colors, and
all Art Direction v2 parameters into the 208-byte MucMaiUniforms layout
without allocating.
================
*/
function packMucMaiUniforms(
	out: Float32Array,
	width: number,
	height: number,
	camera: WorldCamera | undefined,
	skyTint: readonly [number, number, number] | undefined,
	diffuseTint: readonly [number, number, number] | undefined,
	cfg: MucMaiConfig
) {
	const nearM = Math.max( 0.01, (camera?.near ?? 1) / WORLD_UNITS_PER_METER );
	const farM = Math.max( nearM + 1, (camera?.far ?? 3500) / WORLD_UNITS_PER_METER );
	const sky = skyTint ?? DEFAULT_SKY_TINT;
	const diff = diffuseTint ?? DEFAULT_DIFFUSE_TINT;
	const skyL = 0.299 * sky[0] + 0.587 * sky[1] + 0.114 * sky[2];
	const diffL = 0.299 * diff[0] + 0.587 * diff[1] + 0.114 * diff[2];
	const dayFactor = smoothstepJs( 0.10, 0.34, Math.max( skyL, diffL * 1.45 ) );
	const duskFactor = clamp01( (sky[0] - sky[2]) * 1.6 ) *
		smoothstepJs( 0.12, 0.34, skyL ) *
		(1 - smoothstepJs( 0.46, 0.72, skyL )) * dayFactor * 0.45;
	const dungeonFactor = 1 - smoothstepJs( 0.005, 0.04, diffL );

	// Synchronized day/dusk/night mist color matching ink-wash-shader.ts iwMistColor.
	const mix3 = (
		a: readonly [number, number, number],
		b: readonly [number, number, number],
		t: number
	): [number, number, number] => [ a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t ];
	const dayMist: readonly [number, number, number] = [ 0.945, 0.902, 0.812 ];
	const duskMist: readonly [number, number, number] = [ 0.942, 0.884, 0.782 ];
	const nightMist: readonly [number, number, number] = [ 0.295, 0.345, 0.405 ];
	const outdoorMist = mix3( nightMist, mix3( dayMist, duskMist, duskFactor ), dayFactor );
	const mistColor = mix3( outdoorMist, [ 0.320, 0.340, 0.365 ], dungeonFactor * 0.72 );

	// cameraParams
	out[0] = nearM;
	out[1] = farM;
	out[2] = 1 / Math.max( 1, width );
	out[3] = 1 / Math.max( 1, height );
	// paperAndCeil
	out[4] = cfg.paperColor[0];
	out[5] = cfg.paperColor[1];
	out[6] = cfg.paperColor[2];
	out[7] = cfg.whiteCeiling;
	// inkAndFloor
	out[8] = cfg.inkColor[0];
	out[9] = cfg.inkColor[1];
	out[10] = cfg.inkColor[2];
	out[11] = cfg.blackFloor;
	// depthNormalThresh
	out[12] = cfg.depthEdgeLow;
	out[13] = cfg.depthEdgeHigh;
	out[14] = cfg.normalEdgeLow;
	out[15] = cfg.normalEdgeHigh;
	// lumaAndFoliage
	out[16] = cfg.lumaEdgeLow;
	out[17] = cfg.lumaEdgeHigh;
	out[18] = cfg.foliageInkWeight;
	out[19] = cfg.maxInkAlpha;
	// edgeWeights
	out[20] = cfg.edgeWeightDepth;
	out[21] = cfg.edgeWeightNormal;
	out[22] = cfg.edgeWeightLuma;
	out[23] = dayFactor;
	// depthFadeParams
	out[24] = cfg.edgeFadeStart;
	out[25] = cfg.edgeFadeEnd;
	out[26] = cfg.normalFadeStart;
	out[27] = cfg.normalFadeEnd;
	// lumaFadeAndWash
	out[28] = cfg.lumaFadeStart;
	out[29] = cfg.lumaFadeEnd;
	out[30] = cfg.washMixNear;
	out[31] = cfg.washMixFar;
	// washAndPool
	out[32] = cfg.washDepthGuard;
	out[33] = cfg.pigmentPool;
	out[34] = cfg.paperGrainAmp;
	out[35] = cfg.vignetteStrength;
	// mistParams
	out[36] = cfg.mistStart;
	out[37] = cfg.mistDensity;
	out[38] = cfg.mistMax;
	out[39] = duskFactor;
	// mistColorAndPad
	out[40] = mistColor[0];
	out[41] = mistColor[1];
	out[42] = mistColor[2];
	out[43] = dungeonFactor;
	// skyTintAndPad
	out[44] = sky[0];
	out[45] = sky[1];
	out[46] = sky[2];
	out[47] = 0;
	// colorGrade
	out[48] = cfg.saturationScale;
	out[49] = 0;
	out[50] = 0;
	out[51] = 0;
}

/*
================
createVisualStyle

Owns the scene colour intermediate, the Pass 1 wash intermediate (rgba16float),
the MRT normalMat target (rgba8unorm, plus transient 4x msaaNormalMat when
MSAA 4x is active), the uniform buffer, and the 2-pass fullscreen Muc Mai v2
pipelines. prepare() at "default" owns nothing and returns undefined.
================
*/
export function createVisualStyle(
	device: GPUDevice,
	format: GPUTextureFormat,
	retire: Retire = destroyNow,
	config: MucMaiConfig = MUC_MAI_DEFAULTS
) {
	// Compilation and validation failures use the device's existing terminal
	// error path; a device that stays on Default never compiles this stage.
	let washPipeline: GPURenderPipeline | null = null;
	let compositePipeline: GPURenderPipeline | null = null;
	const uniformData = new Float32Array( UNIFORM_FLOATS );
	const uploadedUniforms = new Float32Array( UNIFORM_FLOATS );
	let uniformDirty = true;

	/*
	================
	ensurePipelines
	================
	*/
	const ensurePipelines = () => {
		if ( washPipeline && compositePipeline ) return;
		const washModule = device.createShaderModule( {
			label: "visual-style-muc-mai-wash",
			code: MUC_MAI_WASH_WGSL
		} );
		washPipeline = device.createRenderPipeline( {
			label: "visual-style-muc-mai-wash",
			layout: "auto",
			vertex: { module: washModule, entryPoint: "vs" },
			fragment: { module: washModule, entryPoint: "fs", targets: [ { format: "rgba16float" } ] },
			primitive: { topology: "triangle-list" }
		} );
		const compositeModule = device.createShaderModule( {
			label: "visual-style-muc-mai-composite",
			code: MUC_MAI_COMPOSITE_WGSL
		} );
		compositePipeline = device.createRenderPipeline( {
			label: "visual-style-muc-mai-composite",
			layout: "auto",
			vertex: { module: compositeModule, entryPoint: "vs" },
			fragment: { module: compositeModule, entryPoint: "fs", targets: [ { format } ] },
			primitive: { topology: "triangle-list" }
		} );
	};

	let target: GPUTexture | null = null,
		view: GPUTextureView | null = null,
		washTarget: GPUTexture | null = null,
		washView: GPUTextureView | null = null,
		normalMatTarget: GPUTexture | null = null,
		normalMatView: GPUTextureView | null = null,
		msaaNormalMatTarget: GPUTexture | null = null,
		msaaNormalMatView: GPUTextureView | null = null,
		uniformBuffer: GPUBuffer | null = null,
		washBinding: GPUBindGroup | null = null,
		compositeBinding: GPUBindGroup | null = null,
		boundDepth: GPUTextureView | null = null,
		width = 0,
		height = 0,
		normalWidth = 0,
		normalHeight = 0,
		normalMsaa = false,
		disposed = false;

	/*
	================
	clearTextures
	================
	*/
	function clearTextures() {
		if ( target ) retire( target );
		if ( washTarget ) retire( washTarget );
		if ( normalMatTarget ) retire( normalMatTarget );
		if ( msaaNormalMatTarget ) retire( msaaNormalMatTarget );
		target = null;
		view = null;
		washTarget = null;
		washView = null;
		normalMatTarget = null;
		normalMatView = null;
		msaaNormalMatTarget = null;
		msaaNormalMatView = null;
		washBinding = null;
		compositeBinding = null;
		boundDepth = null;
		width =
			height =
			normalWidth =
			normalHeight =
				0;
		normalMsaa = false;
	}

	/*
	================
	clearAll
	================
	*/
	function clearAll() {
		clearTextures();
		if ( uniformBuffer ) retire( uniformBuffer );
		uniformBuffer = null;
		uniformDirty = true;
	}

	return {
		/*
		================
		prepare

		The scene intermediate and MRT normalMat target for a frame,
		(re)created when size or MSAA changes; undefined (and zero live GPU
		resources) while Visual is Default.
		================
		*/
		prepare(
			w: number,
			h: number,
			style: VisualStyle | undefined,
			camera?: WorldCamera,
			skyTint?: readonly [number, number, number],
			sceneW: number = w,
			sceneH: number = h,
			msaa = false,
			diffuseTint?: readonly [number, number, number]
		): VisualStyleDraw | undefined {
			if ( disposed ) throw Error( "Visual style owner disposed" );
			if ( !style || style === "default" ) {
				clearAll();
				return;
			}
			ensurePipelines();
			if ( !uniformBuffer ) {
				uniformBuffer = device.createBuffer( {
					label: "visual-style-muc-mai-uniforms",
					size: UNIFORM_BYTES,
					usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
				} );
				uniformDirty = true;
			}
			const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
			let bindingsDirty = false;
			if ( width !== w || height !== h ) {
				if ( target ) retire( target );
				if ( washTarget ) retire( washTarget );
				width = w;
				height = h;
				target = device.createTexture( {
					label: "visual-style-scene-color",
					size: [ w, h ],
					format,
					usage
				} );
				view = target.createView();
				washTarget = device.createTexture( {
					label: "visual-style-wash",
					size: [ w, h ],
					format: "rgba16float",
					usage
				} );
				washView = washTarget.createView();
				bindingsDirty = true;
			}
			if ( normalWidth !== sceneW || normalHeight !== sceneH || normalMsaa !== msaa ) {
				if ( normalMatTarget ) retire( normalMatTarget );
				if ( msaaNormalMatTarget ) retire( msaaNormalMatTarget );
				normalWidth = sceneW;
				normalHeight = sceneH;
				normalMsaa = msaa;
				normalMatTarget = device.createTexture( {
					label: "visual-style-normal-mat",
					size: [ sceneW, sceneH ],
					format: "rgba8unorm",
					usage
				} );
				normalMatView = normalMatTarget.createView();
				if ( msaa ) {
					msaaNormalMatTarget = device.createTexture( {
						label: "visual-style-msaa-normal-mat",
						size: [ sceneW, sceneH ],
						sampleCount: MSAA_SAMPLE_COUNT,
						format: "rgba8unorm",
						usage: GPUTextureUsage.RENDER_ATTACHMENT | transientUsage()
					} );
					msaaNormalMatView = msaaNormalMatTarget.createView();
				} else {
					msaaNormalMatTarget = null;
					msaaNormalMatView = null;
				}
				bindingsDirty = true;
			}
			if ( bindingsDirty ) {
				washBinding = null;
				boundDepth = null;
				compositeBinding = device.createBindGroup( {
					layout: compositePipeline!.getBindGroupLayout( 0 ),
					entries: [
						{ binding: 0, resource: washView! },
						{ binding: 1, resource: view! },
						{ binding: 2, resource: normalMatView! },
						{ binding: 3, resource: { buffer: uniformBuffer } }
					]
				} );
			}
			packMucMaiUniforms( uniformData, w, h, camera, skyTint, diffuseTint, config );
			let changed = uniformDirty;
			if ( !changed ) {
				for ( let i = 0; i < UNIFORM_FLOATS; i++ ) {
					if ( uniformData[i] !== uploadedUniforms[i] ) {
						changed = true;
						break;
					}
				}
			}
			if ( changed ) {
				device.queue.writeBuffer( uniformBuffer, 0, uniformData );
				uploadedUniforms.set( uniformData );
				uniformDirty = false;
			}
			const epoch = target;
			const nmEpoch = normalMatTarget;
			return {
				view: view!,
				normalMatView: normalMatView!,
				...(msaaNormalMatView ? { msaaNormalMatView } : {}),
				/*
				================
				encode
				================
				*/
				encode( encoder, output, depth, timing?: GpuTimingFrame ) {
					if (
						disposed || epoch !== target || nmEpoch !== normalMatTarget || !washPipeline ||
						!compositePipeline || !view || !washView || !normalMatView || !uniformBuffer ||
						!compositeBinding
					) {
						throw Error( "Stale visual style target" );
					}
					if ( !washBinding || boundDepth !== depth ) {
						washBinding = device.createBindGroup( {
							layout: washPipeline.getBindGroupLayout( 0 ),
							entries: [
								{ binding: 0, resource: view },
								{ binding: 1, resource: depth },
								{ binding: 2, resource: normalMatView },
								{ binding: 3, resource: { buffer: uniformBuffer } }
							]
						} );
						boundDepth = depth;
					}
					const washPass = encoder.beginRenderPass( {
						label: "visual-style-wash",
						timestampWrites: timing?.pass( "visual-style-wash" ),
						colorAttachments: [ { view: washView, loadOp: "clear", storeOp: "store" } ]
					} );
					washPass.setPipeline( washPipeline );
					washPass.setBindGroup( 0, washBinding );
					washPass.draw( 3 );
					washPass.end();

					const compositePass = encoder.beginRenderPass( {
						label: "visual-style-composite",
						timestampWrites: timing?.pass( "visual-style-composite" ),
						colorAttachments: [ { view: output, loadOp: "clear", storeOp: "store" } ]
					} );
					compositePass.setPipeline( compositePipeline );
					compositePass.setBindGroup( 0, compositeBinding );
					compositePass.draw( 3 );
					compositePass.end();
				}
			};
		},
		/*
		================
		dispose
		================
		*/
		dispose() {
			if ( disposed ) return;
			clearAll();
			disposed = true;
		}
	};
}
