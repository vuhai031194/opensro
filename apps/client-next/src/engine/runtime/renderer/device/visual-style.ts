/*
===========================================================================

visual-style.ts - 3-pass MRT-aware post-processing stage ("Muc Mai v3")

Port-only, not native. Works with the lazy ink-wash 3D geometry/sky sibling
pipelines (ink-wash-shader.ts + pipelines.ts):
  - Owns sceneColor, filterATex (rgba16float), lineATex (r8unorm), filterBTex
    (rgba16float), and MRT target 1 normalMat (rgba8unorm: octViewNormal.rg,
    matId.b, detailValley.a) plus optional transient 4x msaaNormalMat when
    Experimental MSAA 4x is on.
  - Pass 1 (visual-style-filter-a): MRT Target 0 filterATex (.rgb Horizontal
    SNN-Bilateral R=3 7-tap with Depth+Normal+Mat+Range guards; .a log2(zMeters))
    + Target 1 lineATex (.r 4-Axis Directional Line Bridge Stage 1 + Isolated-
    Speckle Rejection). Sky, MAT_SIGN_SHARP, and MAT_VFX early-out cleanly.
  - Pass 2 (visual-style-filter-b): filterBTex (.rgb Vertical SNN-Bilateral
    R=3 7-tap + Soft 5-Tier Ngu Sac Mac quantization per material with soft
    skin handling; .a 4-Axis Line Bridge Stage 2 over r=1..2).
  - Pass 3 (visual-style-composite): Unified 4-Source Coherent Ink (Depth Sobel
    + Normal Crease + Character Boundary with NPC mid-taper + Single-Stamp XDoG
    Coherent Valley), Xuan-Ink Neutral Dam Thai grading around saturationScale
    0.50 (warm Xuan sky protected), subtle pigment pooling, Tam Vien mist,
    0-VRAM Xuan paper fibers, and light vignette.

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
	readonly skyWarmPreserve: number;
	readonly sigmaRangeBld: number;
	readonly sigmaRangeTerr: number;
	readonly quantSteps: number;
	readonly quantMixBld: number;
	readonly quantMixChar: number;
	readonly quantMixTerr: number;
	readonly quantMixFol: number;
	readonly bridgeGain: number;
	readonly speckleLow: number;
	readonly speckleHigh: number;
	readonly xdogPhi: number;
	readonly xdogEps: number;
	readonly mortarMaxAlpha: number;
	readonly mortarFadeStart: number;
	readonly mortarFadeEnd: number;
	readonly washMixBld: number;
	readonly washMixChar: number;
	readonly washMixTerr: number;
	readonly washMixFol: number;
	readonly brushPressureMin: number;
	readonly brushPressureMax: number;
	readonly charMidTaperStart: number;
	readonly charMidTaperEnd: number;
}

// Art Director v3 reference defaults (Docs/Art/muc-mai-look-v3.md section 5.3).
export const MUC_MAI_DEFAULTS: MucMaiConfig = Object.freeze( {
	paperColor: [ 0.949, 0.906, 0.812 ] as const,
	inkColor: [ 0.102, 0.110, 0.125 ] as const,
	blackFloor: 0.092,
	whiteCeiling: 0.958,
	depthEdgeLow: 0.028,
	depthEdgeHigh: 0.130,
	normalEdgeLow: 0.15,
	normalEdgeHigh: 0.46,
	lumaEdgeLow: 0.15,
	lumaEdgeHigh: 0.28,
	edgeWeightDepth: 0.88,
	edgeWeightNormal: 0.74,
	edgeWeightLuma: 0.42,
	foliageInkWeight: 0.11,
	edgeFadeStart: 92.0,
	edgeFadeEnd: 175.0,
	normalFadeStart: 42.0,
	normalFadeEnd: 96.0,
	lumaFadeStart: 36.0,
	lumaFadeEnd: 54.0,
	maxInkAlpha: 0.80,
	washMixNear: 0.88,
	washMixFar: 0.90,
	washDepthGuard: 0.045,
	pigmentPool: 0.045,
	mistStart: 92.0,
	mistDensity: 0.0095,
	mistMax: 0.78,
	paperGrainAmp: 0.0315,
	vignetteStrength: 0.075,
	saturationScale: 0.5,
	skyWarmPreserve: 1.0,
	sigmaRangeBld: 0.165,
	sigmaRangeTerr: 0.20,
	quantSteps: 5.0,
	quantMixBld: 0.48,
	quantMixChar: 0.50,
	quantMixTerr: 0.28,
	quantMixFol: 0.35,
	bridgeGain: 0.96,
	speckleLow: 0.11,
	speckleHigh: 0.29,
	xdogPhi: 3.4,
	xdogEps: 0.31,
	mortarMaxAlpha: 0.42,
	mortarFadeStart: 18.0,
	mortarFadeEnd: 32.0,
	washMixBld: 0.90,
	washMixChar: 0.82,
	washMixTerr: 0.92,
	washMixFol: 0.84,
	brushPressureMin: 0.82,
	brushPressureMax: 1.12,
	charMidTaperStart: 12.0,
	charMidTaperEnd: 30.0
} );

// 18 vec4f slots = 72 floats = 288 bytes (16-byte aligned).
const UNIFORM_FLOATS = 72;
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
	skyTintAndPad: vec4f,       // skyTint.rgb, skyWarmPreserve
	colorGrade: vec4f,          // saturationScale, mortarMaxAlpha, mortarFadeStart, mortarFadeEnd
	snnAndQuant: vec4f,         // sigmaRangeBld, sigmaRangeTerr, quantSteps, quantMixBld
	quantExtra: vec4f,          // quantMixChar, quantMixTerr, quantMixFol, bridgeGain
	bridgeAndXdog: vec4f,       // speckleLow, speckleHigh, xdogPhi, xdogEps
	washByMat: vec4f,           // washMixBld, washMixChar, washMixTerr, washMixFol
	brushAndChar: vec4f,        // brushPressureMin, brushPressureMax, charMidTaperStart, charMidTaperEnd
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

const COMMON_HELPERS_WGSL = `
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

fn calcLuma(c: vec3f) -> f32 {
	return dot(c, vec3f(0.299, 0.587, 0.114));
}

fn perceptualDist(a: vec3f, b: vec3f) -> f32 {
	return length((a - b) * vec3f(0.85, 1.15, 0.75));
}

fn isTerrainId(m: f32) -> bool { return m >= 0.075 && m < 0.25; }
fn isBuildingId(m: f32) -> bool { return m >= 0.25 && m < 0.40; }
fn isSignSharpId(m: f32) -> bool { return m >= 0.40 && m < 0.515; }
fn isFoliageId(m: f32) -> bool { return m >= 0.515 && m < 0.665; }
fn isCharacterId(m: f32) -> bool { return m >= 0.665 && m < 0.815; }
fn isWaterId(m: f32) -> bool { return m >= 0.815 && m < 0.93; }
fn isVfxId(m: f32) -> bool { return m >= 0.93; }
`;

// Pass 1 (visual-style-filter-a):
//   Target 0 filterATex (rgba16float): .rgb Horizontal SNN-Bilateral R=3 (7-tap, Triple Guard), .a log2(zMeters)
//   Target 1 lineATex (r8unorm): .r 4-Axis Directional Line Bridge Stage 1 + Isolated-Speckle Rejection
const MUC_MAI_FILTER_A_WGSL = `
${UNIFORM_STRUCT_WGSL}
@group(0) @binding(0) var sourceColor: texture_2d<f32>;
@group(0) @binding(1) var sourceDepth: texture_depth_2d;
@group(0) @binding(2) var normalMatTex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> u: MucMaiUniforms;

${FULLSCREEN_VERTEX_WGSL}
${COMMON_HELPERS_WGSL}

struct FilterAOut {
	@location(0) filterA: vec4f,
	@location(1) lineA: vec4f,
};

const SKY_LOG_DEPTH: f32 = 12.0;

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

@fragment fn fs(v: V) -> FilterAOut {
	let colorDims = vec2i(textureDimensions(sourceColor));
	let depthDims = vec2i(textureDimensions(sourceDepth));
	let nmDims = vec2i(textureDimensions(normalMatTex));
	let nmScale = vec2f(nmDims) * u.cameraParams.zw;
	let coord = clamp(vec2i(v.position.xy), vec2i(0, 0), colorDims - vec2i(1, 1));

	let c0 = sampleColor(coord, colorDims);
	let d0 = sampleLogDepth(coord, depthDims);
	let nm0 = sampleNM(coord, nmScale, nmDims);
	let mat0 = nm0.b;

	// Fast early-out: sky skips filtering & line bridging completely.
	if (d0 > 11.5 || mat0 < 0.075) {
		return FilterAOut(vec4f(c0, SKY_LOG_DEPTH), vec4f(0.0, 0.0, 0.0, 1.0));
	}
	// MAT_SIGN_SHARP ("馬"), MAT_VFX, and MAT_WATER bypass SNN smoothing & line bridging.
	if (isSignSharpId(mat0) || isVfxId(mat0) || isWaterId(mat0)) {
		return FilterAOut(vec4f(c0, d0), vec4f(0.0, 0.0, 0.0, 1.0));
	}

	let isTerrain = isTerrainId(mat0);
	let isFoliage = isFoliageId(mat0);
	let isCharacter = isCharacterId(mat0);
	let guardNormals = !isTerrain && !isFoliage;
	let normLo = select(0.72, 0.42, isCharacter);
	let normHi = select(0.92, 0.76, isCharacter);
	let n0 = select(vec3f(0.0, 0.0, 1.0), octDecode(nm0.rg), guardNormals);
	let invGuard = 1.0 / max(u.washAndPool.x, 0.01);
	let sigmaRange = select(u.snnAndQuant.x, u.snnAndQuant.y, isTerrain || isFoliage);
	let invSigma = 1.0 / max(sigmaRange, 0.02);

	// Horizontal SNN-Bilateral: full R=3 (7-tap) on buildings & characters; R=2 on foliage; fast R=1 on procedural terrain.
	let maxK = select(select(3, 2, isFoliage), 1, isTerrain);
	var sumCol = c0;
	var sumW = 1.0;
	let spatialW = array<f32, 3>(1.0, 0.85, 0.65);
	var nmL1 = nm0;
	var nmR1 = nm0;

	for (var k: i32 = 1; k <= maxK; k++) {
		let pA = coord - vec2i(k, 0);
		let pB = coord + vec2i(k, 0);
		let nmA = sampleNM(pA, nmScale, nmDims);
		let nmB = sampleNM(pB, nmScale, nmDims);
		if (k == 1) {
			nmL1 = nmA;
			nmR1 = nmB;
		}
		let sameA = abs(nmA.b - mat0) < 0.08;
		let sameB = abs(nmB.b - mat0) < 0.08;
		var gNormA = 0.0;
		var dDiffA = 0.0;
		var cA = c0;
		var distA = 9.0;
		var validA = false;
		if (sameA) {
			gNormA = select(1.0, smoothstep(normLo, normHi, dot(n0, octDecode(nmA.rg))), guardNormals);
			if (gNormA >= 0.2) {
				let dA = sampleLogDepth(pA, depthDims);
				dDiffA = (dA - d0) * invGuard;
				validA = dDiffA * dDiffA < 1.62;
				if (validA) {
					cA = sampleColor(pA, colorDims);
					distA = perceptualDist(cA, c0);
				}
			}
		}
		var gNormB = 0.0;
		var dDiffB = 0.0;
		var cB = c0;
		var distB = 9.0;
		var validB = false;
		if (sameB) {
			gNormB = select(1.0, smoothstep(normLo, normHi, dot(n0, octDecode(nmB.rg))), guardNormals);
			if (gNormB >= 0.2) {
				let dB = sampleLogDepth(pB, depthDims);
				dDiffB = (dB - d0) * invGuard;
				validB = dDiffB * dDiffB < 1.62;
				if (validB) {
					cB = sampleColor(pB, colorDims);
					distB = perceptualDist(cB, c0);
				}
			}
		}
		let sw = spatialW[k - 1];
		let snnA = select(1.0, select(1.0, 0.35, distA > distB), validA && validB);
		let snnB = select(1.0, select(1.0, 0.35, distB > distA), validA && validB);
		if (validA) {
			let rTermA = distA * invSigma;
			let wA = sw * gNormA * snnA * exp(-(dDiffA * dDiffA + rTermA * rTermA));
			sumCol += cA * wA;
			sumW += wA;
		}
		if (validB) {
			let rTermB = distB * invSigma;
			let wB = sw * gNormB * snnB * exp(-(dDiffB * dDiffB + rTermB * rTermB));
			sumCol += cB * wB;
			sumW += wB;
		}
	}
	let filteredRgb = sumCol / sumW;

	// 4-Axis Directional Line Bridge Stage 1 + Isolated-Speckle Rejection (covers Five Gate 38-52m; skips distant walls/hills).
	var outValley = 0.0;
	if (!isFoliage && d0 < select(5.90, 5.15, isTerrain)) {
		let v0 = nm0.a;
		let vL = select(0.0, nmL1.a, abs(nmL1.b - mat0) < 0.08);
		let vR = select(0.0, nmR1.a, abs(nmR1.b - mat0) < 0.08);
		let nmU = sampleNM(coord + vec2i(0, -1), nmScale, nmDims);
		let nmD = sampleNM(coord + vec2i(0, 1), nmScale, nmDims);
		let vU = select(0.0, nmU.a, abs(nmU.b - mat0) < 0.08);
		let vD = select(0.0, nmD.a, abs(nmD.b - mat0) < 0.08);

		let cardMax = max(v0, max(max(vL, vR), max(vU, vD)));
		if (cardMax > 0.01) {
			let nmUL = sampleNM(coord + vec2i(-1, -1), nmScale, nmDims);
			let nmDR = sampleNM(coord + vec2i(1, 1), nmScale, nmDims);
			let nmUR = sampleNM(coord + vec2i(1, -1), nmScale, nmDims);
			let nmDL = sampleNM(coord + vec2i(-1, 1), nmScale, nmDims);

			let vUL = select(0.0, nmUL.a, abs(nmUL.b - mat0) < 0.08);
			let vDR = select(0.0, nmDR.a, abs(nmDR.b - mat0) < 0.08);
			let vUR = select(0.0, nmUR.a, abs(nmUR.b - mat0) < 0.08);
			let vDL = select(0.0, nmDL.a, abs(nmDL.b - mat0) < 0.08);

			let bestBridge = max(
				max(min(vL, vR), min(vU, vD)),
				max(min(vUL, vDR), min(vUR, vDL))
			);
			let bestAvg = 0.5 * max(
				max(vL + vR, vU + vD),
				max(vUL + vDR, vUR + vDL)
			);
			let healed = max(v0, bestBridge * u.quantExtra.w);
			let lineEvidence = max(bestBridge, min(v0, bestAvg));
			let coherentSupport = smoothstep(u.bridgeAndXdog.x, u.bridgeAndXdog.y, lineEvidence);
			// Zero sideways dilation: only preserve centerline v0 or bridged gap bestBridge (no bestAvg spill!).
			outValley = clamp(mix(healed, healed * 0.72 + bestBridge * 0.28, 0.35) * coherentSupport, 0.0, 1.0);
		}
	}

	return FilterAOut(vec4f(filteredRgb, d0), vec4f(outValley, 0.0, 0.0, 1.0));
}
`;

// Pass 2 (visual-style-filter-b):
//   Output filterBTex (rgba16float):
//     .rgb Vertical SNN-Bilateral R=3 (7-tap) + Soft 5-Tier Ngu Sac Mac Quantization
//     .a   4-Axis Directional Line Bridge Stage 2 (r=1..2px, heals 1-3px gaps cleanly)
const MUC_MAI_FILTER_B_WGSL = `
${UNIFORM_STRUCT_WGSL}
@group(0) @binding(0) var filterATex: texture_2d<f32>;
@group(0) @binding(1) var lineATex: texture_2d<f32>;
@group(0) @binding(2) var normalMatTex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> u: MucMaiUniforms;

${FULLSCREEN_VERTEX_WGSL}
${COMMON_HELPERS_WGSL}

fn loadFA(coord: vec2i, dims: vec2i) -> vec4f {
	let c = clamp(coord, vec2i(0, 0), dims - vec2i(1, 1));
	return textureLoad(filterATex, c, 0);
}

fn loadLineA(coord: vec2i, dims: vec2i) -> f32 {
	let c = clamp(coord, vec2i(0, 0), dims - vec2i(1, 1));
	return textureLoad(lineATex, c, 0).r;
}

fn loadNM(coord: vec2i, nmScale: vec2f, nmDims: vec2i) -> vec4f {
	let sc = vec2i(vec2f(coord) * nmScale);
	let c = clamp(sc, vec2i(0, 0), nmDims - vec2i(1, 1));
	return textureLoad(normalMatTex, c, 0);
}

fn softInkQuantize(luma: f32, steps: f32, softness: f32) -> f32 {
	let scaled = clamp(luma, 0.04, 0.96) * steps;
	let base = floor(scaled);
	let frac = fract(scaled);
	let smoothFrac = smoothstep(0.5 - softness, 0.5 + softness, frac);
	return (base + smoothFrac) / steps;
}

fn bridgeTap2(
	coord: vec2i,
	dir: vec2i,
	mat0: f32,
	same1: bool,
	dims: vec2i,
	nmScale: vec2f,
	nmDims: vec2i
) -> f32 {
	if (!same1) {
		return 0.0;
	}
	let p2 = coord + dir * 2;
	let v2 = loadLineA(p2, dims);
	if (v2 <= 0.04) {
		return 0.0;
	}
	let nm2 = loadNM(p2, nmScale, nmDims);
	return select(0.0, v2 * 0.94, abs(nm2.b - mat0) < 0.08);
}

@fragment fn fs(v: V) -> @location(0) vec4f {
	let dims = vec2i(textureDimensions(filterATex));
	let nmDims = vec2i(textureDimensions(normalMatTex));
	let nmScale = vec2f(nmDims) * u.cameraParams.zw;
	let coord = clamp(vec2i(v.position.xy), vec2i(0, 0), dims - vec2i(1, 1));

	let f0 = loadFA(coord, dims);
	let c0 = f0.rgb;
	let d0 = f0.a;
	let nm0 = loadNM(coord, nmScale, nmDims);
	let mat0 = nm0.b;

	if (d0 > 11.5 || mat0 < 0.075 || isSignSharpId(mat0) || isVfxId(mat0) || isWaterId(mat0)) {
		return vec4f(c0, 0.0);
	}

	let isTerrain = isTerrainId(mat0);
	let isBuilding = isBuildingId(mat0);
	let isFoliage = isFoliageId(mat0);
	let isCharacter = isCharacterId(mat0);
	let guardNormals = !isTerrain && !isFoliage;
	let normLo = select(0.72, 0.42, isCharacter);
	let normHi = select(0.92, 0.76, isCharacter);
	let n0 = select(vec3f(0.0, 0.0, 1.0), octDecode(nm0.rg), guardNormals);
	let invGuard = 1.0 / max(u.washAndPool.x, 0.01);
	let sigmaRange = select(u.snnAndQuant.x, u.snnAndQuant.y, isTerrain || isFoliage);
	let invSigma = 1.0 / max(sigmaRange, 0.02);

	// Vertical SNN-Bilateral: full R=3 (7-tap) on buildings & characters; R=2 on foliage; fast R=1 on procedural terrain.
	let maxK = select(select(3, 2, isFoliage), 1, isTerrain);
	var sumCol = c0;
	var sumW = 1.0;
	let spatialW = array<f32, 3>(1.0, 0.85, 0.65);
	var sameU1 = false;
	var sameD1 = false;
	var sameU2 = false;
	var sameD2 = false;

	for (var k: i32 = 1; k <= maxK; k++) {
		let pA = coord - vec2i(0, k);
		let pB = coord + vec2i(0, k);
		let nmA = loadNM(pA, nmScale, nmDims);
		let nmB = loadNM(pB, nmScale, nmDims);
		let sameA = abs(nmA.b - mat0) < 0.08;
		let sameB = abs(nmB.b - mat0) < 0.08;
		if (k == 1) {
			sameU1 = sameA;
			sameD1 = sameB;
		} else if (k == 2) {
			sameU2 = sameU1 && sameA;
			sameD2 = sameD1 && sameB;
		}
		var gNormA = 0.0;
		var dDiffA = 0.0;
		var cA = c0;
		var distA = 9.0;
		var validA = false;
		if (sameA) {
			gNormA = select(1.0, smoothstep(normLo, normHi, dot(n0, octDecode(nmA.rg))), guardNormals);
			if (gNormA >= 0.2) {
				let fA = loadFA(pA, dims);
				dDiffA = (fA.a - d0) * invGuard;
				validA = dDiffA * dDiffA < 1.62;
				if (validA) {
					cA = fA.rgb;
					distA = perceptualDist(cA, c0);
				}
			}
		}
		var gNormB = 0.0;
		var dDiffB = 0.0;
		var cB = c0;
		var distB = 9.0;
		var validB = false;
		if (sameB) {
			gNormB = select(1.0, smoothstep(normLo, normHi, dot(n0, octDecode(nmB.rg))), guardNormals);
			if (gNormB >= 0.2) {
				let fB = loadFA(pB, dims);
				dDiffB = (fB.a - d0) * invGuard;
				validB = dDiffB * dDiffB < 1.62;
				if (validB) {
					cB = fB.rgb;
					distB = perceptualDist(cB, c0);
				}
			}
		}
		let sw = spatialW[k - 1];
		let snnA = select(1.0, select(1.0, 0.35, distA > distB), validA && validB);
		let snnB = select(1.0, select(1.0, 0.35, distB > distA), validA && validB);
		if (validA) {
			let rTermA = distA * invSigma;
			let wA = sw * gNormA * snnA * exp(-(dDiffA * dDiffA + rTermA * rTermA));
			sumCol += cA * wA;
			sumW += wA;
		}
		if (validB) {
			let rTermB = distB * invSigma;
			let wB = sw * gNormB * snnB * exp(-(dDiffB * dDiffB + rTermB * rTermB));
			sumCol += cB * wB;
			sumW += wB;
		}
	}
	let washed = sumCol / sumW;

	// Soft 5-Tier Ngu Sac Mac Quantization (AD v3 section 2.2), protecting skin smoothness & additive VFX.
	let cMax = max(washed.r, max(washed.g, washed.b));
	let cMin = min(washed.r, min(washed.g, washed.b));
	let cSat = select(0.0, (cMax - cMin) / cMax, cMax > 1e-4);
	let wL = max(calcLuma(washed), 1e-4);
	let vfxBright = smoothstep(0.86, 0.97, cMax) * smoothstep(0.48, 0.72, cSat) * smoothstep(0.46, 0.66, wL);

	var quantMix = 0.0;
	var softness = 0.26;
	if (isBuilding) {
		quantMix = u.snnAndQuant.w;
		softness = 0.25;
	} else if (isCharacter) {
		let isSkin = smoothstep(1.03, 1.11, washed.r / max(washed.g, 0.01))
			* smoothstep(1.04, 1.13, washed.g / max(washed.b, 0.01))
			* smoothstep(0.42, 0.56, wL)
			* (1.0 - smoothstep(0.32, 0.46, cSat));
		quantMix = mix(u.quantExtra.x, 0.38, isSkin);
		softness = mix(0.24, 0.30, isSkin);
	} else if (isTerrain) {
		quantMix = u.quantExtra.y;
		softness = 0.30;
	} else if (isFoliage) {
		quantMix = u.quantExtra.z;
		softness = 0.28;
	}
	quantMix *= (1.0 - vfxBright);
	let qL = softInkQuantize(wL, u.snnAndQuant.z, softness);
	let targetL = mix(wL, qL, quantMix);
	let quantized = clamp(washed * (targetL / wL), vec3f(0.04), vec3f(0.96));

	// 4-Axis Directional Line Bridge Stage 2 (r=1..2px heals 1-3px gaps; covers Five Gate 38-52m, skips distant walls/hills).
	var coherentValley = 0.0;
	if (!isFoliage && d0 < select(5.90, 5.15, isTerrain)) {
		let v0 = loadLineA(coord, dims);
		let rL1 = loadLineA(coord + vec2i(-1, 0), dims);
		let rR1 = loadLineA(coord + vec2i(1, 0), dims);
		let rU1 = loadLineA(coord + vec2i(0, -1), dims);
		let rD1 = loadLineA(coord + vec2i(0, 1), dims);
		let rUL1 = loadLineA(coord + vec2i(-1, -1), dims);
		let rDR1 = loadLineA(coord + vec2i(1, 1), dims);
		let rUR1 = loadLineA(coord + vec2i(1, -1), dims);
		let rDL1 = loadLineA(coord + vec2i(-1, 1), dims);
		let nearMax = max(
			max(v0, max(max(rL1, rR1), max(rU1, rD1))),
			max(max(rUL1, rDR1), max(rUR1, rDL1))
		);
		if (nearMax > 0.02) {
			let sameL1 = abs(loadNM(coord + vec2i(-1, 0), nmScale, nmDims).b - mat0) < 0.08;
			let sameR1 = abs(loadNM(coord + vec2i(1, 0), nmScale, nmDims).b - mat0) < 0.08;
			let sameUL1 = abs(loadNM(coord + vec2i(-1, -1), nmScale, nmDims).b - mat0) < 0.08;
			let sameDR1 = abs(loadNM(coord + vec2i(1, 1), nmScale, nmDims).b - mat0) < 0.08;
			let sameUR1 = abs(loadNM(coord + vec2i(1, -1), nmScale, nmDims).b - mat0) < 0.08;
			let sameDL1 = abs(loadNM(coord + vec2i(-1, 1), nmScale, nmDims).b - mat0) < 0.08;

			let vL1 = select(0.0, rL1, sameL1);
			let vR1 = select(0.0, rR1, sameR1);
			let vU1 = select(0.0, rU1, sameU1);
			let vD1 = select(0.0, rD1, sameD1);
			let vUL1 = select(0.0, rUL1, sameUL1);
			let vDR1 = select(0.0, rDR1, sameDR1);
			let vUR1 = select(0.0, rUR1, sameUR1);
			let vDL1 = select(0.0, rDL1, sameDL1);

			let vL2 = bridgeTap2(coord, vec2i(-1, 0), mat0, sameL1, dims, nmScale, nmDims);
			let vR2 = bridgeTap2(coord, vec2i(1, 0), mat0, sameR1, dims, nmScale, nmDims);
			var vU2 = 0.0;
			var vD2 = 0.0;
			if (maxK >= 2) {
				vU2 = select(0.0, loadLineA(coord + vec2i(0, -2), dims) * 0.94, sameU2);
				vD2 = select(0.0, loadLineA(coord + vec2i(0, 2), dims) * 0.94, sameD2);
			} else {
				vU2 = bridgeTap2(coord, vec2i(0, -1), mat0, sameU1, dims, nmScale, nmDims);
				vD2 = bridgeTap2(coord, vec2i(0, 1), mat0, sameD1, dims, nmScale, nmDims);
			}
			let vUL2 = bridgeTap2(coord, vec2i(-1, -1), mat0, sameUL1, dims, nmScale, nmDims);
			let vDR2 = bridgeTap2(coord, vec2i(1, 1), mat0, sameDR1, dims, nmScale, nmDims);
			let vUR2 = bridgeTap2(coord, vec2i(1, -1), mat0, sameUR1, dims, nmScale, nmDims);
			let vDL2 = bridgeTap2(coord, vec2i(-1, 1), mat0, sameDL1, dims, nmScale, nmDims);

			let bH = min(max(vL1, vL2), max(vR1, vR2));
			let bV = min(max(vU1, vU2), max(vD1, vD2));
			let bD1 = min(max(vUL1, vUL2), max(vDR1, vDR2));
			let bD2 = min(max(vUR1, vUR2), max(vDL1, vDL2));
			let bestBridge = max(max(bH, bV), max(bD1, bD2));

			let bestAvg = 0.5 * max(
				max(vL1 + vR1, vU1 + vD1),
				max(vUL1 + vDR1, vUR1 + vDL1)
			);
			let healed = max(v0, bestBridge * u.quantExtra.w);
			// Axis-aware 5x5 continuity filter + 1D cross-axis ridge thinning on terrain mortar:
			// preserves 1px-wide continuous radial & curved lines (unlike wide-blob massGate) while
			// erasing isolated <5px speckles (sumR2 ~ 0) and trimming 3-5px bloated shoulders to 1-2px!
			let runH = max(vL1, vL2) + max(vR1, vR2) + v0;
			let runV = max(vU1, vU2) + max(vD1, vD2) + v0;
			let runD1 = max(vUL1, vUL2) + max(vDR1, vDR2) + v0;
			let runD2 = max(vUR1, vUR2) + max(vDL1, vDL2) + v0;
			let bestAxisRun = max(max(runH, runV), max(runD1, runD2));
			let sumR1 = v0 + vL1 + vR1 + vU1 + vD1 + vUL1 + vDR1 + vUR1 + vDL1;
			let sumR2 = vL2 + vR2 + vU2 + vD2 + vUL2 + vDR2 + vUR2 + vDL2;
			let ringGate = smoothstep(0.85, 1.65, sumR2);
			let axisGate = smoothstep(1.05, 1.85, bestAxisRun + bestBridge * 0.70);
			let spanGate = smoothstep(2.20, 3.60, sumR1 + sumR2 + max(0.0, bestBridge - v0) * 1.5);
			let axialRunGate = select(1.0, ringGate * max(axisGate, spanGate), isTerrain);

			// Safe outer-shoulder-only ridge thinning on terrain mortar:
			// keeps 1px/2px centerlines & curved arcs 100% unbroken while trimming bloated 3-5px bevel edges!
			var ridgeKeep = 1.0;
			if (isTerrain) {
				let axH = vL1 + vR1 + 0.5 * (vL2 + vR2);
				let axV = vU1 + vD1 + 0.5 * (vU2 + vD2);
				let axD1 = vUL1 + vDR1 + 0.5 * (vUL2 + vDR2);
				let axD2 = vUR1 + vDL1 + 0.5 * (vUR2 + vDL2);
				var bestAx = axH;
				var crossMax = max(vU1, vD1);
				var crossMin = min(vU1, vD1);
				if (axV > bestAx) {
					bestAx = axV;
					crossMax = max(vL1, vR1);
					crossMin = min(vL1, vR1);
				}
				if (axD1 > bestAx) {
					bestAx = axD1;
					crossMax = max(vUR1, vDL1);
					crossMin = min(vUR1, vDL1);
				}
				if (axD2 > bestAx) {
					crossMax = max(vUL1, vDR1);
					crossMin = min(vUL1, vDR1);
				}
				let isOuterShoulder = smoothstep(0.06, 0.26, crossMax - healed) * (1.0 - smoothstep(0.24, 0.52, crossMin));
				ridgeKeep = 1.0 - isOuterShoulder * 0.62;
			}

			let lineEvidence = max(bestBridge, min(v0, bestAvg));
			let coherentSupport = smoothstep(u.bridgeAndXdog.x, u.bridgeAndXdog.y, lineEvidence) * axialRunGate;
			// Zero sideways dilation onto slab pixels; ridgeKeep tapers bloated bevel shoulders cleanly.
			coherentValley = clamp(mix(healed, healed * 0.72 + bestBridge * 0.28, 0.35) * coherentSupport * ridgeKeep, 0.0, 1.0);
		}
	}

	return vec4f(quantized, coherentValley);
}
`;

// Pass 3 (visual-style-composite):
//   Unified 4-Source Coherent Ink + Single-Stamp XDoG + Xuan-Ink Neutral Dam Thai Grading
//   (warm Xuan sky protected from 0.30 crush) + Subtle Pigment Pooling + Tam Vien Mist +
//   0-VRAM Xuan Paper Fibers + Light Vignette.
const MUC_MAI_COMPOSITE_WGSL = `
${UNIFORM_STRUCT_WGSL}
@group(0) @binding(0) var filterBTex: texture_2d<f32>;
@group(0) @binding(1) var filterATex: texture_2d<f32>;
@group(0) @binding(2) var sourceColor: texture_2d<f32>;
@group(0) @binding(3) var normalMatTex: texture_2d<f32>;
@group(0) @binding(4) var<uniform> u: MucMaiUniforms;

${FULLSCREEN_VERTEX_WGSL}
${COMMON_HELPERS_WGSL}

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

fn loadFB(coord: vec2i, dims: vec2i) -> vec4f {
	let c = clamp(coord, vec2i(0, 0), dims - vec2i(1, 1));
	return textureLoad(filterBTex, c, 0);
}

fn loadFA(coord: vec2i, dims: vec2i) -> vec4f {
	let c = clamp(coord, vec2i(0, 0), dims - vec2i(1, 1));
	return textureLoad(filterATex, c, 0);
}

fn loadNM(coord: vec2i, nmScale: vec2f, nmDims: vec2i) -> vec4f {
	let sc = vec2i(vec2f(coord) * nmScale);
	let c = clamp(sc, vec2i(0, 0), nmDims - vec2i(1, 1));
	return textureLoad(normalMatTex, c, 0);
}

@fragment fn fs(v: V) -> @location(0) vec4f {
	let dims = vec2i(textureDimensions(filterBTex));
	let nmDims = vec2i(textureDimensions(normalMatTex));
	let nmScale = vec2f(nmDims) * u.cameraParams.zw;
	let coord = clamp(vec2i(v.position.xy), vec2i(0, 0), dims - vec2i(1, 1));
	let px = v.position.xy;

	let fB = loadFB(coord, dims);
	let fA = loadFA(coord, dims);
	let nmMC = loadNM(coord, nmScale, nmDims);
	let matId = nmMC.b;
	let dMC = fA.a;
	let isSky = dMC > 11.5 || matId < 0.075;
	let inkCol = u.inkAndFloor.rgb;

	// Fast-path sky pixels: laid Xuan paper fibers + ultra-light vignette.
	// AD v3 Mandate: NEVER apply 0.30 grey desaturation crush to the warm Xuan sky!
	if (isSky) {
		var skyCol = textureLoad(sourceColor, coord, 0).rgb;
		let fineTooth = valueNoise(px / 2.6) - 0.5;
		let fiberH = valueNoise(vec2f(px.x / 13.0, px.y / 2.6)) - 0.5;
		let paperNoise = (fineTooth * 0.48 + fiberH * 0.52) * 3.55;
		let grainLumaWeight = smoothstep(0.46, 0.74, calcLuma(skyCol));
		skyCol += vec3f(paperNoise * min(u.washAndPool.z * 1.15, 0.033) * grainLumaWeight) * vec3f(1.0, 0.985, 0.945);
		let centered = (v.uv - vec2f(0.5)) * vec2f(1.68, 1.54);
		let vig = smoothstep(0.74, 1.20, length(centered)) * u.washAndPool.w;
		skyCol = mix(skyCol, inkCol, vig);
		let skySat = mix(u.colorGrade.x, 1.0, u.skyTintAndPad.w);
		skyCol = mix(vec3f(calcLuma(skyCol)), skyCol, skySat);
		return vec4f(clamp(skyCol, vec3f(max(u.inkAndFloor.w * 0.72, 0.055)), vec3f(u.paperAndCeil.w)), 1.0);
	}

	let rawColor = textureLoad(sourceColor, coord, 0).rgb;
	let isTerrain = isTerrainId(matId);
	let isBuilding = isBuildingId(matId);
	let isSignSharp = isSignSharpId(matId);
	let isFoliage = isFoliageId(matId);
	let isCharacter = isCharacterId(matId);
	let isWater = isWaterId(matId);
	let isVfx = isVfxId(matId);
	let zMeters = exp2(dMC);

	// 4 cardinal neighbors for Depth Sobel & Normal Crease (reading logZ from filterATex.a).
	let dTC = loadFA(coord + vec2i(0, -1), dims).a;
	let dML = loadFA(coord + vec2i(-1, 0), dims).a;
	let dMR = loadFA(coord + vec2i(1, 0), dims).a;
	let dBC = loadFA(coord + vec2i(0, 1), dims).a;

	let nmML = loadNM(coord + vec2i(-1, 0), nmScale, nmDims);
	let nmMR = loadNM(coord + vec2i(1, 0), nmScale, nmDims);
	let nmTC = loadNM(coord + vec2i(0, -1), nmScale, nmDims);
	let nmBC = loadNM(coord + vec2i(0, 1), nmScale, nmDims);

	let nC = octDecode(nmMC.rg);
	let nL = octDecode(nmML.rg);
	let nR = octDecode(nmMR.rg);
	let nU = octDecode(nmTC.rg);
	let nD = octDecode(nmBC.rg);

	// --- SOURCE 1: Cardinal Depth Gradient on log2(zMeters) ---
	let gradDepth = length(vec2f(dMR - dML, dBC - dTC)) * 0.5;
	var depthEdge = smoothstep(u.depthNormalThresh.x, u.depthNormalThresh.y, gradDepth);
	if (isTerrain) {
		// Smooth shanshui hill ridge stroke without harsh wireframe edges.
		let continuousSlope = smoothstep(0.91, 0.985, min(min(dot(nC, nL), dot(nC, nR)), min(dot(nC, nU), dot(nC, nD))));
		let smallJump = 1.0 - smoothstep(0.075, 0.16, gradDepth);
		let flatGuard = mix(1.0, 0.28, continuousSlope * smallJump);
		let nearJump = max(max(dTC - dMC, dBC - dMC), max(dML - dMC, dMR - dMC));
		let farJump = max(max(dMC - dTC, dMC - dBC), max(dMC - dML, dMC - dMR));
		let nearRidge = smoothstep(0.052, 0.22, nearJump);
		let farBleed = smoothstep(0.062, 0.26, farJump) * 0.42;
		depthEdge = max(nearRidge, farBleed) * flatGuard;
	}

	// 2-sided Foliage Sticker Suppression.
	let folOccl =
		(isFoliageId(nmML.b) && dML < dMC - 0.015) ||
		(isFoliageId(nmMR.b) && dMR < dMC - 0.015) ||
		(isFoliageId(nmTC.b) && dTC < dMC - 0.015) ||
		(isFoliageId(nmBC.b) && dBC < dMC - 0.015);
	if (folOccl && !isCharacter) {
		depthEdge *= u.lumaAndFoliage.z;
	}

	// --- SOURCE 2: Normal Crease ---
	var ndL = 1.0 - dot(nC, nL);
	var ndR = 1.0 - dot(nC, nR);
	var ndU = 1.0 - dot(nC, nU);
	var ndD = 1.0 - dot(nC, nD);
	if (isBuilding) {
		let flatL = isTerrainId(nmML.b) || (nL.y > 0.72 && abs(nL.z) < 0.48);
		let flatR = isTerrainId(nmMR.b) || (nR.y > 0.72 && abs(nR.z) < 0.48);
		let flatU = isTerrainId(nmTC.b) || (nU.y > 0.72 && abs(nU.z) < 0.48);
		let flatD = isTerrainId(nmBC.b) || (nD.y > 0.72 && abs(nD.z) < 0.48);
		ndL *= select(1.0, 0.12, flatL);
		ndR *= select(1.0, 0.12, flatR);
		ndU *= select(1.0, 0.56, flatU);
		ndD *= select(1.0, 0.12, flatD);
	}
	let normalDiff = max(max(ndL, ndR), max(ndU, ndD));
	let grazingGuard = 1.0 - smoothstep(0.68, 0.94, 1.0 - abs(nC.z)) * 0.56;
	let normalEdge = smoothstep(u.depthNormalThresh.z, u.depthNormalThresh.w, normalDiff * grazingGuard);

	// --- SOURCE 3: Character Boundary with NPC mid-range taper (12-30m) ---
	let charMidTaper = mix(1.0, 0.52, smoothstep(u.brushAndChar.z, u.brushAndChar.w, zMeters));
	var charBoundary = 0.0;
	if (isCharacter) {
		let diffM = max(
			max(abs(matId - nmML.b), abs(matId - nmMR.b)),
			max(abs(matId - nmTC.b), abs(matId - nmBC.b))
		);
		charBoundary = smoothstep(0.08, 0.14, diffM) * charMidTaper;
	}

	// --- SOURCE 4: Single-Stamp Soft Anti-Aliased XDoG on 4-Axis Coherent Valley (filterBTex.a) ---
	// Zero-cost on Grassland (cv == 0 skips neighbor loads 100%) & zero extra tanh calls (low VGPR):
	// linear 8-neighbor pinch bridge + isolated-dot guard preserves 360-deg thin 1.5-2px mortar strokes
	// with silky anti-aliased edges while erasing >= 85% of <5px slab fragments!
	var cvEff = fB.a;
	let xPhi = u.bridgeAndXdog.z;
	let xEps = u.bridgeAndXdog.w;
	if (isTerrain && zMeters < u.colorGrade.w && cvEff > 0.04) {
		let cvL = loadFB(coord + vec2i(-1, 0), dims).a;
		let cvR = loadFB(coord + vec2i(1, 0), dims).a;
		let cvU = loadFB(coord + vec2i(0, -1), dims).a;
		let cvD = loadFB(coord + vec2i(0, 1), dims).a;
		let cvUL = loadFB(coord + vec2i(-1, -1), dims).a;
		let cvDR = loadFB(coord + vec2i(1, 1), dims).a;
		let cvUR = loadFB(coord + vec2i(1, -1), dims).a;
		let cvDL = loadFB(coord + vec2i(-1, 1), dims).a;
		let cBridge = max(max(min(cvL, cvR), min(cvU, cvD)), max(min(cvUL, cvDR), min(cvUR, cvDL)));
		let nb8 = cvL + cvR + cvU + cvD + cvUL + cvDR + cvUR + cvDL;
		cvEff = max(cvEff, cBridge) * smoothstep(0.75, 1.55, nb8);
	}
	let xdogLine = clamp(0.5 + 0.5 * tanh(xPhi * (cvEff - xEps)), 0.0, 1.0) * smoothstep(0.22, 0.46, cvEff);

	// Clean post-SNN perceptual color/luma boundary ink on buildings (out to 54m: Five Gate lantern medallions,
	// roof/panels, stone pedestal facets) AND non-skin characters (chest brass brackets, armor).
	var lumaEdge = 0.0;
	let doMatEdge = (isBuilding && zMeters < u.lumaFadeAndWash.y) || (isCharacter && zMeters < 24.0);
	if (doMatEdge) {
		let cC = fB.rgb;
		let sameML = abs(nmML.b - matId) < 0.08;
		let sameMR = abs(nmMR.b - matId) < 0.08;
		let sameTC = abs(nmTC.b - matId) < 0.08;
		let sameBC = abs(nmBC.b - matId) < 0.08;
		let cL = select(cC, loadFB(coord + vec2i(-1, 0), dims).rgb, sameML);
		let cR = select(cC, loadFB(coord + vec2i(1, 0), dims).rgb, sameMR);
		let cU = select(cC, loadFB(coord + vec2i(0, -1), dims).rgb, sameTC);
		let cD = select(cC, loadFB(coord + vec2i(0, 1), dims).rgb, sameBC);
		let dX = max(perceptualDist(cR, cC), perceptualDist(cL, cC));
		let dY = max(perceptualDist(cD, cC), perceptualDist(cU, cC));
		let gradC = length(vec2f(dX, dY)) * 0.72;
		let eLo = select(u.lumaAndFoliage.x, u.lumaAndFoliage.x + 0.06, isCharacter);
		let eHi = select(u.lumaAndFoliage.y, u.lumaAndFoliage.y + 0.08, isCharacter);
		lumaEdge = smoothstep(eLo, eHi, gradC);
		if (isCharacter) {
			let cMaxC = max(cC.r, max(cC.g, cC.b));
			let cMinC = min(cC.r, min(cC.g, cC.b));
			let cSatC = select(0.0, (cMaxC - cMinC) / cMaxC, cMaxC > 1e-4);
			let isSkinC = smoothstep(1.03, 1.11, cC.r / max(cC.g, 0.01))
				* smoothstep(1.04, 1.13, cC.g / max(cC.b, 0.01))
				* smoothstep(0.42, 0.56, calcLuma(cC))
				* (1.0 - smoothstep(0.32, 0.46, cSatC));
			lumaEdge *= (1.0 - isSkinC * 0.92) * charMidTaper * 0.45;
		} else if (zMeters > 10.0) {
			let adjTerrain = isTerrainId(nmML.b) || isTerrainId(nmMR.b) || isTerrainId(nmTC.b) || isTerrainId(nmBC.b);
			if (adjTerrain) {
				lumaEdge *= 0.15;
			}
		}
	}

	// Per-pixel view-ray cosine for accurate horizontal floor grazing fade across all camera pitches.
	let rayV = normalize(vec3f((v.uv.x * 2.0 - 1.0) * 1.02, (1.0 - v.uv.y * 2.0) * 0.577, -1.0));
	let ndotv = max(0.0, dot(nC, -rayV));

	// Material-gated ink weights (AD v3 sections 3.2 & 4.1).
	var wDepth = 0.0;
	var wNormal = 0.0;
	var valleyInk = 0.0;
	var mortarShare = 0.0;
	if (isCharacter) {
		wDepth = 1.00;
		wNormal = 0.72;
		valleyInk = xdogLine * 0.58 * charMidTaper * (1.0 - smoothstep(18.0, 34.0, zMeters));
	} else if (isBuilding) {
		wDepth = u.edgeWeights.x;
		wNormal = u.edgeWeights.y;
		let propFade = 1.0 - smoothstep(42.0, 58.0, zMeters);
		valleyInk = xdogLine * 0.64 * propFade;
	} else if (isSignSharp) {
		// Outer board frame only; interior "馬" calligraphy stays 100% untouched.
		wDepth = 0.62;
		wNormal = 0.36;
	} else if (isTerrain) {
		wDepth = 0.64;
		let mortarDistFade = 1.0 - smoothstep(u.colorGrade.z, u.colorGrade.w, zMeters);
		let grazingFade = smoothstep(0.12, 0.34, ndotv);
		valleyInk = xdogLine * u.colorGrade.y * mortarDistFade * grazingFade;
		mortarShare = clamp(valleyInk * 2.2, 0.0, 1.0);
	} else if (isFoliage) {
		wDepth = u.lumaAndFoliage.z;
	} else if (isWater) {
		wDepth = 0.26;
	}

	let depthFade = select(
		1.0 - smoothstep(u.depthFadeParams.x, u.depthFadeParams.y, zMeters),
		1.0 - smoothstep(55.0, 118.0, zMeters),
		isTerrain
	);
	let normalFade = 1.0 - smoothstep(u.depthFadeParams.z, u.depthFadeParams.w, zMeters);
	let lumaFade = 1.0 - smoothstep(u.lumaFadeAndWash.x, u.lumaFadeAndWash.y, zMeters);

	// Tightened calligraphic brush pressure [0.82, 1.12] (and [0.92, 1.08] on mortar) so lines stay unbroken.
	let brushNoise = valueNoise(px / 44.0);
	let brushMin = select(select(u.brushAndChar.x, 0.78, isTerrain && mortarShare < 0.2), 0.92, mortarShare >= 0.2);
	let brushMax = select(u.brushAndChar.y, 1.08, mortarShare >= 0.2);
	let brushPressure = mix(brushMin, brushMax, brushNoise);
	let lFB = calcLuma(fB.rgb);
	let shadowWeight = mix(1.14, 0.90, smoothstep(0.26, 0.80, lFB));

	// Emissive VFX guard (protects both MAT_VFX meshes and bright additive combat spell particles;
	// luma guard >= 0.46 prevents Five Gate red lanterns from triggering neon VFX bypass).
	let maxRaw = max(rawColor.r, max(rawColor.g, rawColor.b));
	let minRaw = min(rawColor.r, min(rawColor.g, rawColor.b));
	let rawSat = select(0.0, (maxRaw - minRaw) / maxRaw, maxRaw > 1e-4);
	let vfxBright = smoothstep(0.86, 0.97, maxRaw) * smoothstep(0.48, 0.72, rawSat) * smoothstep(0.46, 0.66, calcLuma(rawColor));
	let vfxMask = max(select(0.0, 1.0, isVfx), vfxBright);
	let emissiveGuard = 1.0 - vfxMask;

	let structEdge = max(
		max(depthEdge * wDepth * depthFade, normalEdge * wNormal * normalFade),
		charBoundary * 0.85 * depthFade
	);
	let combinedEdge = max(max(structEdge, valleyInk), lumaEdge * u.edgeWeights.z * lumaFade * 0.88);
	let inkMask = clamp(combinedEdge * brushPressure * shadowWeight * emissiveGuard, 0.0, 1.0);

	// --- SNN-Bilateral + Ngu Sac Mac Wash Blending (AD v3 Table 5.3) ---
	let lumaRaw = calcLuma(rawColor);
	var washMix = 0.0;
	if (isBuilding) {
		washMix = mix(u.washByMat.x, u.lumaFadeAndWash.w, smoothstep(30.0, 60.0, zMeters));
	} else if (isCharacter) {
		washMix = u.washByMat.y;
	} else if (isTerrain) {
		washMix = u.washByMat.z;
	} else if (isFoliage) {
		washMix = u.washByMat.w;
	}
	washMix *= (1.0 - vfxMask);
	var shaded = mix(rawColor, fB.rgb, washMix);

	// Subtle watercolor pigment pooling along midtone wash edges (<= 4.5%; off for floor slabs/sign/VFX).
	if (!isSignSharp && !isVfx && !isTerrain) {
		let midBand = smoothstep(0.16, 0.36, lFB) * (1.0 - smoothstep(0.76, 0.94, lFB));
		let pool = clamp(lFB - lumaRaw, 0.0, 0.14) * midBand;
		let poolFactor = 1.0 - pool * (min(u.washAndPool.y, 0.05) / 0.14);
		shaded *= poolFactor;
	}

	// --- Tam Vien Three-Distance Ink Mist (92m+) ---
	let paperCol = u.paperAndCeil.rgb;
	let mistColor = u.mistColorAndPad.rgb;
	let heightClear = mix(1.0, 0.82, smoothstep(0.55, 0.12, v.uv.y));
	let mist = clamp(1.0 - exp(-max(0.0, zMeters - u.mistParams.x) * u.mistParams.y * heightClear), 0.0, u.mistParams.z);
	let farDesat = smoothstep(105.0, 195.0, zMeters) * 0.55;
	let farInkTone = mix(vec3f(calcLuma(shaded)) * paperCol, mistColor, 0.38);
	shaded = mix(shaded, farInkTone, farDesat);
	shaded = mix(shaded, mistColor, mist);

	// --- Xuan-Ink Neutral Dam Thai Grading around saturationScale = 0.50 (AD v3 section 5.1) ---
	// Interpolates toward the warm Xuan paper <-> cool clear pine-soot ink axis (NOT dead grey),
	// with role-based saturation tiers (0.94 stone/walls, 1.18 grass/foliage/wood/sign, 1.30 char/focal).
	let sLuma = calcLuma(shaded);
	let paperNorm = paperCol / max(calcLuma(paperCol), 1e-4);
	let pineSootNorm = vec3f(0.94, 0.97, 1.03);
	let xuanInkAxis = mix(pineSootNorm, paperNorm, smoothstep(0.35, 0.65, sLuma)) * sLuma;

	let shMax = max(shaded.r, max(shaded.g, shaded.b));
	let shMin = min(shaded.r, min(shaded.g, shaded.b));
	let shSat = select(0.0, (shMax - shMin) / shMax, shMax > 1e-4);
	let isFocalMineral = isBuilding && shSat > 0.28 && sLuma > 0.18;
	let isWarmWood = (isBuilding || isCharacter) && !isFocalMineral && shaded.r > shaded.b * 1.20 && shSat > 0.20;
	let isGreenOrDirtTerr = isTerrain && (shaded.g > shaded.r * 1.02 || shSat > 0.26);

	var roleMult = 0.94;
	if (isCharacter || isFocalMineral) {
		roleMult = 1.30;
	} else if (isFoliage || isGreenOrDirtTerr || isWarmWood) {
		roleMult = 1.18;
	} else if (isSignSharp) {
		roleMult = 1.18;
	}
	var effSat = clamp(u.colorGrade.x * roleMult, 0.22, 0.75);
	effSat = mix(effSat, 0.80, vfxMask);
	shaded = mix(xuanInkAxis, shaded, effSat);

	// Composite unified calligraphic ink strokes (crisp pine-soot dark ink #222427 on thinned mortar).
	let maxAlpha = select(u.lumaAndFoliage.w, max(u.lumaAndFoliage.w, 0.84), isCharacter);
	let mortarStrokeCol = vec3f(0.135, 0.142, 0.155);
	let strokeCol = mix(inkCol, mortarStrokeCol, mortarShare * (1.0 - structEdge));
	let inkAlpha = clamp(inkMask * maxAlpha * (1.0 - mist * 0.82), 0.0, maxAlpha);
	shaded = mix(shaded, strokeCol, inkAlpha);

	// --- Procedural 0-VRAM Xuan Paper Grain (2-layer laid fibers, strongest in high-key luu bach &
	// gently sealed on painted mineral wash slabs so stone interiors stay silky clean, damped on mortar) ---
	let fineTooth = valueNoise(px / 2.6) - 0.5;
	let fiberH = valueNoise(vec2f(px.x / 13.0, px.y / 2.6)) - 0.5;
	let paperNoise = (fineTooth * 0.48 + fiberH * 0.52) * 3.55;
	let grainLumaWeight = smoothstep(0.54, 0.84, calcLuma(shaded)) * (1.0 - mortarShare);
	let grainAmp = min(u.washAndPool.z, 0.032);
	shaded += vec3f(paperNoise * grainAmp * grainLumaWeight) * vec3f(1.0, 0.985, 0.945);

	// Ultra-light vignette keeping four corners airy Xuan paper.
	let centered = (v.uv - vec2f(0.5)) * vec2f(1.68, 1.54);
	let vig = smoothstep(0.74, 1.20, length(centered)) * u.washAndPool.w;
	shaded = mix(shaded, inkCol, vig);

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
all Art Direction v3 parameters into the 288-byte MucMaiUniforms layout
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
	const dayFactor = smoothstepJs( 0.05, 0.17, Math.max( skyL, diffL * 1.45 ) );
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
	out[47] = cfg.skyWarmPreserve;
	// colorGrade
	out[48] = cfg.saturationScale;
	out[49] = cfg.mortarMaxAlpha;
	out[50] = cfg.mortarFadeStart;
	out[51] = cfg.mortarFadeEnd;
	// snnAndQuant
	out[52] = cfg.sigmaRangeBld;
	out[53] = cfg.sigmaRangeTerr;
	out[54] = cfg.quantSteps;
	out[55] = cfg.quantMixBld;
	// quantExtra
	out[56] = cfg.quantMixChar;
	out[57] = cfg.quantMixTerr;
	out[58] = cfg.quantMixFol;
	out[59] = cfg.bridgeGain;
	// bridgeAndXdog
	out[60] = cfg.speckleLow;
	out[61] = cfg.speckleHigh;
	out[62] = cfg.xdogPhi;
	out[63] = cfg.xdogEps;
	// washByMat
	out[64] = cfg.washMixBld;
	out[65] = cfg.washMixChar;
	out[66] = cfg.washMixTerr;
	out[67] = cfg.washMixFol;
	// brushAndChar
	out[68] = cfg.brushPressureMin;
	out[69] = cfg.brushPressureMax;
	out[70] = cfg.charMidTaperStart;
	out[71] = cfg.charMidTaperEnd;
}

/*
================
createVisualStyle

Owns the scene colour intermediate, the Pass 1 MRT intermediates (filterATex
rgba16float + lineATex r8unorm), the Pass 2 intermediate (filterBTex
rgba16float), the MRT normalMat target (rgba8unorm, plus transient 4x
msaaNormalMat when MSAA 4x is active), the uniform buffer, and the 3-pass
fullscreen Muc Mai v3 pipelines. prepare() at "default" owns nothing and
returns undefined.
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
	let filterAPipeline: GPURenderPipeline | null = null;
	let filterBPipeline: GPURenderPipeline | null = null;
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
		if ( filterAPipeline && filterBPipeline && compositePipeline ) return;
		const filterAModule = device.createShaderModule( {
			label: "visual-style-muc-mai-filter-a",
			code: MUC_MAI_FILTER_A_WGSL
		} );
		filterAPipeline = device.createRenderPipeline( {
			label: "visual-style-muc-mai-filter-a",
			layout: "auto",
			vertex: { module: filterAModule, entryPoint: "vs" },
			fragment: {
				module: filterAModule,
				entryPoint: "fs",
				targets: [ { format: "rgba16float" }, { format: "r8unorm" } ]
			},
			primitive: { topology: "triangle-list" }
		} );
		const filterBModule = device.createShaderModule( {
			label: "visual-style-muc-mai-filter-b",
			code: MUC_MAI_FILTER_B_WGSL
		} );
		filterBPipeline = device.createRenderPipeline( {
			label: "visual-style-muc-mai-filter-b",
			layout: "auto",
			vertex: { module: filterBModule, entryPoint: "vs" },
			fragment: { module: filterBModule, entryPoint: "fs", targets: [ { format: "rgba16float" } ] },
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
		filterATarget: GPUTexture | null = null,
		filterAView: GPUTextureView | null = null,
		lineATarget: GPUTexture | null = null,
		lineAView: GPUTextureView | null = null,
		filterBTarget: GPUTexture | null = null,
		filterBView: GPUTextureView | null = null,
		normalMatTarget: GPUTexture | null = null,
		normalMatView: GPUTextureView | null = null,
		msaaNormalMatTarget: GPUTexture | null = null,
		msaaNormalMatView: GPUTextureView | null = null,
		uniformBuffer: GPUBuffer | null = null,
		filterABinding: GPUBindGroup | null = null,
		filterBBinding: GPUBindGroup | null = null,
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
		if ( filterATarget ) retire( filterATarget );
		if ( lineATarget ) retire( lineATarget );
		if ( filterBTarget ) retire( filterBTarget );
		if ( normalMatTarget ) retire( normalMatTarget );
		if ( msaaNormalMatTarget ) retire( msaaNormalMatTarget );
		target = null;
		view = null;
		filterATarget = null;
		filterAView = null;
		lineATarget = null;
		lineAView = null;
		filterBTarget = null;
		filterBView = null;
		normalMatTarget = null;
		normalMatView = null;
		msaaNormalMatTarget = null;
		msaaNormalMatView = null;
		filterABinding = null;
		filterBBinding = null;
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
				if ( filterATarget ) retire( filterATarget );
				if ( lineATarget ) retire( lineATarget );
				if ( filterBTarget ) retire( filterBTarget );
				width = w;
				height = h;
				target = device.createTexture( {
					label: "visual-style-scene-color",
					size: [ w, h ],
					format,
					usage
				} );
				view = target.createView();
				filterATarget = device.createTexture( {
					label: "visual-style-filter-a",
					size: [ w, h ],
					format: "rgba16float",
					usage
				} );
				filterAView = filterATarget.createView();
				lineATarget = device.createTexture( {
					label: "visual-style-line-a",
					size: [ w, h ],
					format: "r8unorm",
					usage
				} );
				lineAView = lineATarget.createView();
				filterBTarget = device.createTexture( {
					label: "visual-style-filter-b",
					size: [ w, h ],
					format: "rgba16float",
					usage
				} );
				filterBView = filterBTarget.createView();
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
				filterABinding = null;
				boundDepth = null;
				filterBBinding = device.createBindGroup( {
					layout: filterBPipeline!.getBindGroupLayout( 0 ),
					entries: [
						{ binding: 0, resource: filterAView! },
						{ binding: 1, resource: lineAView! },
						{ binding: 2, resource: normalMatView! },
						{ binding: 3, resource: { buffer: uniformBuffer } }
					]
				} );
				compositeBinding = device.createBindGroup( {
					layout: compositePipeline!.getBindGroupLayout( 0 ),
					entries: [
						{ binding: 0, resource: filterBView! },
						{ binding: 1, resource: filterAView! },
						{ binding: 2, resource: view! },
						{ binding: 3, resource: normalMatView! },
						{ binding: 4, resource: { buffer: uniformBuffer } }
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
						disposed || epoch !== target || nmEpoch !== normalMatTarget || !filterAPipeline ||
						!filterBPipeline || !compositePipeline || !view || !filterAView || !lineAView ||
						!filterBView || !normalMatView || !uniformBuffer || !filterBBinding || !compositeBinding
					) {
						throw Error( "Stale visual style target" );
					}
					if ( !filterABinding || boundDepth !== depth ) {
						filterABinding = device.createBindGroup( {
							layout: filterAPipeline.getBindGroupLayout( 0 ),
							entries: [
								{ binding: 0, resource: view },
								{ binding: 1, resource: depth },
								{ binding: 2, resource: normalMatView },
								{ binding: 3, resource: { buffer: uniformBuffer } }
							]
						} );
						boundDepth = depth;
					}

					const filterAPass = encoder.beginRenderPass( {
						label: "visual-style-filter-a",
						timestampWrites: timing?.pass( "visual-style-filter-a" ),
						colorAttachments: [
							{ view: filterAView, loadOp: "clear", storeOp: "store" },
							{ view: lineAView, loadOp: "clear", storeOp: "store" }
						]
					} );
					filterAPass.setPipeline( filterAPipeline );
					filterAPass.setBindGroup( 0, filterABinding );
					filterAPass.draw( 3 );
					filterAPass.end();

					const filterBPass = encoder.beginRenderPass( {
						label: "visual-style-filter-b",
						timestampWrites: timing?.pass( "visual-style-filter-b" ),
						colorAttachments: [ { view: filterBView, loadOp: "clear", storeOp: "store" } ]
					} );
					filterBPass.setPipeline( filterBPipeline );
					filterBPass.setBindGroup( 0, filterBBinding );
					filterBPass.draw( 3 );
					filterBPass.end();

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
