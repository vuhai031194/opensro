/*
===========================================================================

visual-style.ts - 2-pass scene-only post-processing stage ("Muc Mai")

Port-only, not native. When Visual is set to "muc-mai", the 3D scene
(after bloom, HDR tone-map, MSAA and render-scale resolve) lands in this
owner's colour intermediate and two fullscreen WGSL passes run ahead of
world labels and UI:
  1. visual-style-wash: linearizes hardware scene depth (standard WebGPU
     0..1 depth -> metres at 10 world units/m), packs log2(zMeters) into
     washTex.a (rgba16float), and computes a 13-tap depth-aware Kuwahara
     brush-wash filter into washTex.rgb.
  2. visual-style-composite: samples washTex in a 3x3 neighbourhood for
     both Depth Sobel (on .a) and Luma Sobel (on smoothed .rgb), then
     applies five-tone pine-soot ink on warm Xuan paper, hue-selective
     mineral chroma, subtle pigment pooling, Three-Distance ink mist,
     procedural 0-VRAM Xuan paper grain, and soft vignette.

At Default the owner allocates nothing, compiles no shader, and retires
any prior textures and uniform buffer cleanly.

===========================================================================
*/
import type { WorldCamera } from "@/engine/contracts/scene";
import type { VisualStyle } from "@/engine/foundation/rendering/video-options";
import type { GpuTimingFrame, VisualStyleDraw } from "../internal/gpu-contract";
import { destroyNow, type Retire } from "./retirement";

// Silkroad Online world space is 10 units per metre (character ~18 units,
// follow camera distance ~80 units = 8 m, region size 1920 units = 192 m).
export const WORLD_UNITS_PER_METER = 10.0;

export interface MucMaiConfig {
	readonly paperColor: readonly [number, number, number];
	readonly inkColor: readonly [number, number, number];
	readonly inkToneSoftStep: number;
	readonly blackFloor: number;
	readonly whiteCeiling: number;
	readonly satBase: number;
	readonly satRedBoost: number;
	readonly satGoldBoost: number;
	readonly emissiveKeep: number;
	readonly depthEdgeLow: number;
	readonly depthEdgeHigh: number;
	readonly lumaEdgeLow: number;
	readonly lumaEdgeHigh: number;
	readonly edgeWeightDepth: number;
	readonly edgeWeightLuma: number;
	readonly edgeFadeStart: number;
	readonly edgeFadeEnd: number;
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
	readonly skyPaperBlend: number;
	readonly paperGrainAmp: number;
	readonly vignetteStrength: number;
}

// Art Director reference defaults (Docs/Art/muc-mai-look.md section 6.2),
// calibrated within each parameter's safe tuning range against live OpenSRO scenes.
export const MUC_MAI_DEFAULTS: MucMaiConfig = Object.freeze( {
	paperColor: [ 0.945, 0.902, 0.808 ] as const,
	inkColor: [ 0.094, 0.102, 0.122 ] as const,
	inkToneSoftStep: 0.26,
	blackFloor: 0.075,
	whiteCeiling: 0.94,
	satBase: 0.36,
	satRedBoost: 0.28,
	satGoldBoost: 0.16,
	emissiveKeep: 0.78,
	depthEdgeLow: 0.042,
	depthEdgeHigh: 0.165,
	lumaEdgeLow: 0.15,
	lumaEdgeHigh: 0.38,
	edgeWeightDepth: 0.76,
	edgeWeightLuma: 0.22,
	edgeFadeStart: 24.0,
	edgeFadeEnd: 92.0,
	lumaFadeStart: 10.0,
	lumaFadeEnd: 46.0,
	maxInkAlpha: 0.82,
	washMixNear: 0.44,
	washMixFar: 0.68,
	washDepthGuard: 0.055,
	pigmentPool: 0.08,
	mistStart: 32.0,
	mistDensity: 0.010,
	mistMax: 0.65,
	skyPaperBlend: 0.38,
	paperGrainAmp: 0.026,
	vignetteStrength: 0.14
} );

// 11 vec4f slots = 44 floats = 176 bytes (16-byte aligned).
const UNIFORM_FLOATS = 44;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;
const DEFAULT_SKY_TINT: readonly [number, number, number] = [ 0.925, 0.894, 0.827 ];

const UNIFORM_STRUCT_WGSL = `
struct MucMaiUniforms {
	cameraParams: vec4f,        // nearM, farM, invW, invH
	paperInkTone: vec4f,        // paperColor.rgb, inkToneSoftStep
	inkAndFloor: vec4f,         // inkColor.rgb, blackFloor
	satParams: vec4f,           // satBase, satRedBoost, satGoldBoost, emissiveKeep
	edgeThresholds: vec4f,      // depthEdgeLow, depthEdgeHigh, lumaEdgeLow, lumaEdgeHigh
	edgeWeightsAndAlpha: vec4f, // edgeWeightDepth, edgeWeightLuma, maxInkAlpha, whiteCeiling
	edgeFades: vec4f,           // edgeFadeStart, edgeFadeEnd, lumaFadeStart, lumaFadeEnd
	washParams: vec4f,          // washMixNear, washMixFar, washDepthGuard, pigmentPool
	mistParams: vec4f,          // mistStart, mistDensity, mistMax, skyPaperBlend
	paperSkyTint: vec4f,        // skyTint.rgb, paperGrainAmp
	vignetteParams: vec4f,      // vignetteStrength, 0, 0, 0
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

// Pass 1: linearize depth -> log2(zMeters) in washTex.a; 13-tap depth-aware
// Kuwahara brush-wash smoothing in washTex.rgb.
const MUC_MAI_WASH_WGSL = `
${UNIFORM_STRUCT_WGSL}
@group(0) @binding(0) var sourceColor: texture_2d<f32>;
@group(0) @binding(1) var sourceDepth: texture_depth_2d;
@group(0) @binding(2) var<uniform> u: MucMaiUniforms;

${FULLSCREEN_VERTEX_WGSL}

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

@fragment fn fs(v: V) -> @location(0) vec4f {
	let colorDims = vec2i(textureDimensions(sourceColor));
	let depthDims = vec2i(textureDimensions(sourceDepth));
	let coord = clamp(vec2i(v.position.xy), vec2i(0, 0), colorDims - vec2i(1, 1));
	let c0 = sampleColor(coord, colorDims);
	let d0 = sampleLogDepth(coord, depthDims);

	// Sky pixels skip brush smoothing to save bandwidth and keep clouds soft.
	if (d0 > 11.5) {
		return vec4f(c0, SKY_LOG_DEPTH);
	}

	let invGuard = 1.0 / max(u.washParams.z, 0.01);
	let l0 = calcLuma(c0);

	// 12 surrounding taps shared across 4 Kuwahara quadrants (13 taps total).
	let cL = sampleColor(coord + vec2i(-1, 0), colorDims);
	let cR = sampleColor(coord + vec2i(1, 0), colorDims);
	let cU = sampleColor(coord + vec2i(0, -1), colorDims);
	let cD = sampleColor(coord + vec2i(0, 1), colorDims);

	let cUL = sampleColor(coord + vec2i(-1, -1), colorDims);
	let cUR = sampleColor(coord + vec2i(1, -1), colorDims);
	let cDL = sampleColor(coord + vec2i(-1, 1), colorDims);
	let cDR = sampleColor(coord + vec2i(1, 1), colorDims);

	let cUL2 = sampleColor(coord + vec2i(-2, -1), colorDims);
	let cUR2 = sampleColor(coord + vec2i(2, -1), colorDims);
	let cDL2 = sampleColor(coord + vec2i(-2, 1), colorDims);
	let cDR2 = sampleColor(coord + vec2i(2, 1), colorDims);

	let wL = exp(-pow(abs(sampleLogDepth(coord + vec2i(-1, 0), depthDims) - d0) * invGuard, 2.0));
	let wR = exp(-pow(abs(sampleLogDepth(coord + vec2i(1, 0), depthDims) - d0) * invGuard, 2.0));
	let wU = exp(-pow(abs(sampleLogDepth(coord + vec2i(0, -1), depthDims) - d0) * invGuard, 2.0));
	let wD = exp(-pow(abs(sampleLogDepth(coord + vec2i(0, 1), depthDims) - d0) * invGuard, 2.0));

	let wUL = exp(-pow(abs(sampleLogDepth(coord + vec2i(-1, -1), depthDims) - d0) * invGuard, 2.0));
	let wUR = exp(-pow(abs(sampleLogDepth(coord + vec2i(1, -1), depthDims) - d0) * invGuard, 2.0));
	let wDL = exp(-pow(abs(sampleLogDepth(coord + vec2i(-1, 1), depthDims) - d0) * invGuard, 2.0));
	let wDR = exp(-pow(abs(sampleLogDepth(coord + vec2i(1, 1), depthDims) - d0) * invGuard, 2.0));

	let wUL2 = exp(-pow(abs(sampleLogDepth(coord + vec2i(-2, -1), depthDims) - d0) * invGuard, 2.0));
	let wUR2 = exp(-pow(abs(sampleLogDepth(coord + vec2i(2, -1), depthDims) - d0) * invGuard, 2.0));
	let wDL2 = exp(-pow(abs(sampleLogDepth(coord + vec2i(-2, 1), depthDims) - d0) * invGuard, 2.0));
	let wDR2 = exp(-pow(abs(sampleLogDepth(coord + vec2i(2, 1), depthDims) - d0) * invGuard, 2.0));

	let lL = calcLuma(cL);
	let lR = calcLuma(cR);
	let lU = calcLuma(cU);
	let lD = calcLuma(cD);
	let lUL = calcLuma(cUL);
	let lUR = calcLuma(cUR);
	let lDL = calcLuma(cDL);
	let lDR = calcLuma(cDR);
	let lUL2 = calcLuma(cUL2);
	let lUR2 = calcLuma(cUR2);
	let lDL2 = calcLuma(cDL2);
	let lDR2 = calcLuma(cDR2);

	// Quadrant 0: Upper-Left
	let sw0 = 1.0 + wL + wU + wUL + wUL2;
	let m0 = (c0 + cL * wL + cU * wU + cUL * wUL + cUL2 * wUL2) / sw0;
	let lm0 = (l0 + lL * wL + lU * wU + lUL * wUL + lUL2 * wUL2) / sw0;
	let v0 = max((l0 * l0 + lL * lL * wL + lU * lU * wU + lUL * lUL * wUL + lUL2 * lUL2 * wUL2) / sw0 - lm0 * lm0, 0.0);

	// Quadrant 1: Upper-Right
	let sw1 = 1.0 + wR + wU + wUR + wUR2;
	let m1 = (c0 + cR * wR + cU * wU + cUR * wUR + cUR2 * wUR2) / sw1;
	let lm1 = (l0 + lR * wR + lU * wU + lUR * wUR + lUR2 * wUR2) / sw1;
	let v1 = max((l0 * l0 + lR * lR * wR + lU * lU * wU + lUR * lUR * wUR + lUR2 * lUR2 * wUR2) / sw1 - lm1 * lm1, 0.0);

	// Quadrant 2: Lower-Left
	let sw2 = 1.0 + wL + wD + wDL + wDL2;
	let m2 = (c0 + cL * wL + cD * wD + cDL * wDL + cDL2 * wDL2) / sw2;
	let lm2 = (l0 + lL * wL + lD * wD + lDL * wDL + lDL2 * wDL2) / sw2;
	let v2 = max((l0 * l0 + lL * lL * wL + lD * lD * wD + lDL * lDL * wDL + lDL2 * lDL2 * wDL2) / sw2 - lm2 * lm2, 0.0);

	// Quadrant 3: Lower-Right
	let sw3 = 1.0 + wR + wD + wDR + wDR2;
	let m3 = (c0 + cR * wR + cD * wD + cDR * wDR + cDR2 * wDR2) / sw3;
	let lm3 = (l0 + lR * wR + lD * wD + lDR * wDR + lDR2 * wDR2) / sw3;
	let v3 = max((l0 * l0 + lR * lR * wR + lD * lD * wD + lDR * lDR * wDR + lDR2 * lDR2 * wDR2) / sw3 - lm3 * lm3, 0.0);

	// Soft Kuwahara variance weighting avoids hard block edges while flattening noise.
	let k0 = exp(-v0 * 26.0);
	let k1 = exp(-v1 * 26.0);
	let k2 = exp(-v2 * 26.0);
	let k3 = exp(-v3 * 26.0);
	let washed = (m0 * k0 + m1 * k1 + m2 * k2 + m3 * k3) / max(k0 + k1 + k2 + k3, 1e-4);

	return vec4f(washed, d0);
}
`;

// Pass 2: 3x3 Depth + Luma Sobel on washTex, five-tone pine-soot ink on warm
// Xuan paper, selective mineral chroma, pigment pooling, Three-Distance mist,
// procedural 0-VRAM Xuan paper grain, and soft vignette.
const MUC_MAI_COMPOSITE_WGSL = `
${UNIFORM_STRUCT_WGSL}
@group(0) @binding(0) var washTex: texture_2d<f32>;
@group(0) @binding(1) var sourceColor: texture_2d<f32>;
@group(0) @binding(2) var<uniform> u: MucMaiUniforms;

${FULLSCREEN_VERTEX_WGSL}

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

fn rgbToHsv(c: vec3f) -> vec3f {
	let cMax = max(c.r, max(c.g, c.b));
	let cMin = min(c.r, min(c.g, c.b));
	let delta = cMax - cMin;
	var h: f32 = 0.0;
	if (delta > 1e-5) {
		if (cMax == c.r) {
			h = ((c.g - c.b) / delta) % 6.0;
		} else if (cMax == c.g) {
			h = (c.b - c.r) / delta + 2.0;
		} else {
			h = (c.r - c.g) / delta + 4.0;
		}
		h *= 60.0;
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

fn hueDistance(h: f32, center: f32) -> f32 {
	let d = abs(h - center);
	return min(d, 360.0 - d);
}

fn fiveToneInkRamp(t: f32, inkCol: vec3f, paperCol: vec3f) -> vec3f {
	let nung = vec3f(0.205, 0.225, 0.255);
	let trung = vec3f(0.415, 0.438, 0.455);
	let dam = vec3f(0.655, 0.665, 0.640);
	let thanh = vec3f(0.825, 0.808, 0.752);
	if (t < 0.25) {
		return mix(inkCol, nung, t * 4.0);
	} else if (t < 0.50) {
		return mix(nung, trung, (t - 0.25) * 4.0);
	} else if (t < 0.75) {
		return mix(trung, dam, (t - 0.50) * 4.0);
	} else if (t < 0.90) {
		return mix(dam, thanh, (t - 0.75) / 0.15);
	}
	return mix(thanh, paperCol, (t - 0.90) / 0.10);
}

fn loadWash(coord: vec2i, dims: vec2i) -> vec4f {
	let c = clamp(coord, vec2i(0, 0), dims - vec2i(1, 1));
	return textureLoad(washTex, c, 0);
}

@fragment fn fs(v: V) -> @location(0) vec4f {
	let dims = vec2i(textureDimensions(washTex));
	let coord = clamp(vec2i(v.position.xy), vec2i(0, 0), dims - vec2i(1, 1));
	let px = v.position.xy;

	// 3x3 single-texture reads from washTex: both logDepth (.a) and smoothed RGB.
	let wTL = loadWash(coord + vec2i(-1, -1), dims);
	let wTC = loadWash(coord + vec2i(0, -1), dims);
	let wTR = loadWash(coord + vec2i(1, -1), dims);
	let wML = loadWash(coord + vec2i(-1, 0), dims);
	let wMC = loadWash(coord, dims);
	let wMR = loadWash(coord + vec2i(1, 0), dims);
	let wBL = loadWash(coord + vec2i(-1, 1), dims);
	let wBC = loadWash(coord + vec2i(0, 1), dims);
	let wBR = loadWash(coord + vec2i(1, 1), dims);

	let rawColor = textureLoad(sourceColor, coord, 0).rgb;
	let isSky = wMC.a > 11.5;
	let zMeters = select(exp2(wMC.a), u.cameraParams.y, isSky);

	// Depth Sobel 3x3 on log2(zMeters), normalized by kernel sum 4.0.
	let gxD = -wTL.a + wTR.a - 2.0 * wML.a + 2.0 * wMR.a - wBL.a + wBR.a;
	let gyD = -wTL.a - 2.0 * wTC.a - wTR.a + wBL.a + 2.0 * wBC.a + wBR.a;
	let gradDepth = length(vec2f(gxD, gyD)) * 0.25;
	let depthEdge = smoothstep(u.edgeThresholds.x, u.edgeThresholds.y, gradDepth);

	// Luma Sobel 3x3 on smoothed washTex.rgb, normalized by kernel sum 4.0.
	let lTL = calcLuma(wTL.rgb);
	let lTC = calcLuma(wTC.rgb);
	let lTR = calcLuma(wTR.rgb);
	let lML = calcLuma(wML.rgb);
	let lMC = calcLuma(wMC.rgb);
	let lMR = calcLuma(wMR.rgb);
	let lBL = calcLuma(wBL.rgb);
	let lBC = calcLuma(wBC.rgb);
	let lBR = calcLuma(wBR.rgb);
	let gxL = -lTL + lTR - 2.0 * lML + 2.0 * lMR - lBL + lBR;
	let gyL = -lTL - 2.0 * lTC - lTR + lBL + 2.0 * lBC + lBR;
	let gradLuma = length(vec2f(gxL, gyL)) * 0.25;
	let lumaEdge = smoothstep(u.edgeThresholds.z, u.edgeThresholds.w, gradLuma);

	// Distance-based Three-Distance contour fades.
	let depthFade = select(1.0 - smoothstep(u.edgeFades.x, u.edgeFades.y, zMeters), 0.0, isSky);
	let lumaFade = select(1.0 - smoothstep(u.edgeFades.z, u.edgeFades.w, zMeters), 0.0, isSky);

	// Organic brush pressure modulation and emissive guard against black halos.
	let brushPressure = mix(0.82, 1.15, valueNoise(px / 48.0));
	let maxRaw = max(rawColor.r, max(rawColor.g, rawColor.b));
	let emissiveMask = 1.0 - smoothstep(0.72, 0.90, maxRaw);
	let rawEdge = depthEdge * u.edgeWeightsAndAlpha.x * depthFade + lumaEdge * u.edgeWeightsAndAlpha.y * lumaFade;
	let inkMask = clamp(rawEdge * brushPressure * emissiveMask, 0.0, 1.0);

	// Blend raw detail with brush-washed colour by distance + subtle pigment pooling.
	let washMix = mix(u.washParams.x, u.washParams.y, smoothstep(12.0, 25.0, zMeters));
	let baseColor = select(mix(rawColor, wMC.rgb, washMix), rawColor, isSky);
	let lumaRaw = calcLuma(rawColor);
	let midBand = smoothstep(0.10, 0.30, lMC) * (1.0 - smoothstep(0.75, 0.95, lMC));
	let pool = clamp(lMC - lumaRaw, 0.0, 0.15) * midBand;
	let poolFactor = select(1.0 - pool * (min(u.washParams.w, 0.095) / 0.15), 1.0, isSky);

	// Five-tone ink tonal shaping: preserve rich pine-soot darks while lifting
	// midtones and brights smoothly onto warm Xuan paper (resilient across day/overcast).
	let baseLuma = calcLuma(baseColor);
	let gammaLift = pow(clamp(baseLuma, 0.0, 1.0), 0.76);
	let paperCurve = mix(gammaLift, smoothstep(0.03, 0.88, gammaLift), 0.62);
	let fgWeight = select(1.0 - smoothstep(8.0, 28.0, zMeters), 0.0, isSky);
	let contrasted = mix(paperCurve, clamp((paperCurve - 0.44) * 1.28 + 0.44, 0.0, 1.0), fgWeight * 0.80);

	let bands = 4.0;
	let scaled = contrasted * bands;
	let stepped = (floor(scaled) + smoothstep(0.16, 0.84, fract(scaled))) / bands;
	let inkLuma = mix(contrasted, stepped, u.paperInkTone.w);

	let blackFloor = u.inkAndFloor.w;
	let whiteCeiling = u.edgeWeightsAndAlpha.w;
	let mappedLuma = blackFloor + inkLuma * (whiteCeiling - blackFloor);
	let rampT = clamp((mappedLuma - blackFloor) / max(whiteCeiling - blackFloor, 0.01), 0.0, 1.0);
	let paperCol = u.paperInkTone.rgb;
	let inkCol = u.inkAndFloor.rgb;
	let neutralInk = fiveToneInkRamp(rampT, inkCol, paperCol);

	// Selective mineral chroma retention by hue (vermilion, ochre, jade, indigo, emissive).
	let hsv = rgbToHsv(baseColor);
	let hDeg = hsv.x;
	let sRaw = hsv.y;
	let redW = 1.0 - smoothstep(14.0, 32.0, hueDistance(hDeg, 5.0));
	let goldW = 1.0 - smoothstep(14.0, 28.0, hueDistance(hDeg, 42.0));
	let blueW = 1.0 - smoothstep(32.0, 62.0, hueDistance(hDeg, 212.0));

	// Shift harsh 2005 yellow-green foliage slightly toward tranquil celadon/jade.
	let yellowGreen = 1.0 - smoothstep(15.0, 42.0, hueDistance(hDeg, 92.0));
	let hMineral = hDeg + yellowGreen * 22.0;

	var satKeep = u.satParams.x + redW * u.satParams.y + goldW * u.satParams.z + blueW * 0.06;
	let emissiveChroma = smoothstep(0.58, 0.72, sRaw) * smoothstep(0.50, 0.65, baseLuma);
	satKeep = mix(satKeep, u.satParams.w, emissiveChroma);

	// Apply retained mineral pigment cleanly over the warm Xuan paper base (no double desaturation).
	let targetSat = clamp(max(sRaw * satKeep, 0.11 * smoothstep(0.15, 0.65, mappedLuma)), 0.0, 0.85);
	let mineral = hsvToRgb(vec3f(hMineral, targetSat, clamp(mappedLuma / max(1.0 - targetSat * 0.35, 0.35), 0.0, whiteCeiling)));
	let mineralLuma = max(calcLuma(mineral), 1e-4);
	let mineralBalanced = clamp(mineral * (mappedLuma / mineralLuma), vec3f(0.0), vec3f(whiteCeiling));
	let paperTint = paperCol / max(calcLuma(paperCol), 0.01);
	let warmPaperLift = mix(vec3f(1.0), paperTint, mix(0.78, 1.0, smoothstep(0.18, 0.75, mappedLuma)));
	let warmMineral = mineralBalanced * warmPaperLift;
	let chromaMix = clamp(0.76 + targetSat * 0.65 + emissiveChroma * 0.25, 0.0, 0.96);
	var shaded = mix(neutralInk, clamp(warmMineral, vec3f(0.0), vec3f(whiteCeiling)), chromaMix) * poolFactor;

	// Atmospheric Three-Distance ink mist (separate gentle treatment for sky).
	let skyTint = clamp(u.paperSkyTint.rgb, vec3f(0.22), vec3f(0.95));
	let mistColor = mix(paperCol, skyTint, 0.14);
	if (isSky) {
		let skyBase = mix(shaded, paperCol, u.mistParams.w);
		let horizonMist = smoothstep(0.22, 0.56, v.uv.y) * 0.22;
		shaded = mix(skyBase, mistColor, horizonMist);
	} else {
		let mist = clamp(1.0 - exp(-max(0.0, zMeters - u.mistParams.x) * u.mistParams.y), 0.0, u.mistParams.z);
		shaded = mix(shaded, mistColor, mist);
	}

	// Composite pine-soot ink contour lines over the scene (distance fades already applied in inkMask).
	let inkAlpha = clamp(inkMask * u.edgeWeightsAndAlpha.z, 0.0, u.edgeWeightsAndAlpha.z);
	shaded = mix(shaded, inkCol, inkAlpha);

	// Procedural 0-VRAM Xuan paper grain (fine pore + dual 5:1 cellulose fibers).
	let fineGrain = valueNoise(px / 2.5) - 0.5;
	let fiberH = valueNoise(vec2f(px.x / 12.5, px.y / 2.5)) - 0.5;
	let rotPx = vec2f(px.x * 0.9659258 - px.y * 0.2588190, px.x * 0.2588190 + px.y * 0.9659258);
	let fiberT = valueNoise(vec2f(rotPx.x / 12.5, rotPx.y / 2.5)) - 0.5;
	let paperNoise = (fineGrain * 0.45 + fiberH * 0.30 + fiberT * 0.25) * 2.0;
	let grainLumaWeight = mix(0.35, 1.0, smoothstep(0.25, 0.60, calcLuma(shaded)));
	let grainAmp = min(u.paperSkyTint.w, 0.035);
	shaded += vec3f(paperNoise * grainAmp * grainLumaWeight) * vec3f(1.0, 0.985, 0.945);

	// Soft ink vignette framing without obscuring HUD edges.
	let centered = (v.uv - vec2f(0.5)) * vec2f(1.70, 1.55);
	let vig = smoothstep(0.68, 1.15, length(centered)) * u.vignetteParams.x;
	shaded = mix(shaded, inkCol, vig);

	// Protect highlight shoulder (< 250/255) and deep ink floor (> 5/255).
	let finalColor = clamp(shaded, vec3f(0.055), vec3f(0.962));
	return vec4f(finalColor, 1.0);
}
`;

/*
================
packMucMaiUniforms

Packs camera projection bounds, sky tint, and all 22 Art Direction parameters
into the 176-byte MucMaiUniforms buffer layout without allocating.
================
*/
function packMucMaiUniforms(
	out: Float32Array,
	width: number,
	height: number,
	camera: WorldCamera | undefined,
	skyTint: readonly [number, number, number] | undefined,
	cfg: MucMaiConfig
) {
	const nearM = Math.max( 0.01, (camera?.near ?? 1) / WORLD_UNITS_PER_METER );
	const farM = Math.max( nearM + 1, (camera?.far ?? 3500) / WORLD_UNITS_PER_METER );
	const sky = skyTint ?? DEFAULT_SKY_TINT;
	// cameraParams
	out[0] = nearM;
	out[1] = farM;
	out[2] = 1 / Math.max( 1, width );
	out[3] = 1 / Math.max( 1, height );
	// paperInkTone
	out[4] = cfg.paperColor[0];
	out[5] = cfg.paperColor[1];
	out[6] = cfg.paperColor[2];
	out[7] = cfg.inkToneSoftStep;
	// inkAndFloor
	out[8] = cfg.inkColor[0];
	out[9] = cfg.inkColor[1];
	out[10] = cfg.inkColor[2];
	out[11] = cfg.blackFloor;
	// satParams
	out[12] = cfg.satBase;
	out[13] = cfg.satRedBoost;
	out[14] = cfg.satGoldBoost;
	out[15] = cfg.emissiveKeep;
	// edgeThresholds
	out[16] = cfg.depthEdgeLow;
	out[17] = cfg.depthEdgeHigh;
	out[18] = cfg.lumaEdgeLow;
	out[19] = cfg.lumaEdgeHigh;
	// edgeWeightsAndAlpha
	out[20] = cfg.edgeWeightDepth;
	out[21] = cfg.edgeWeightLuma;
	out[22] = cfg.maxInkAlpha;
	out[23] = cfg.whiteCeiling;
	// edgeFades
	out[24] = cfg.edgeFadeStart;
	out[25] = cfg.edgeFadeEnd;
	out[26] = cfg.lumaFadeStart;
	out[27] = cfg.lumaFadeEnd;
	// washParams
	out[28] = cfg.washMixNear;
	out[29] = cfg.washMixFar;
	out[30] = cfg.washDepthGuard;
	out[31] = cfg.pigmentPool;
	// mistParams
	out[32] = cfg.mistStart;
	out[33] = cfg.mistDensity;
	out[34] = cfg.mistMax;
	out[35] = cfg.skyPaperBlend;
	// paperSkyTint
	out[36] = sky[0];
	out[37] = sky[1];
	out[38] = sky[2];
	out[39] = cfg.paperGrainAmp;
	// vignetteParams
	out[40] = cfg.vignetteStrength;
	out[41] = 0;
	out[42] = 0;
	out[43] = 0;
}

/*
================
createVisualStyle

Owns the scene colour intermediate, the Pass 1 wash intermediate (rgba16float),
the uniform buffer, and the 2-pass fullscreen Muc Mai pipelines.
prepare() at "default" owns nothing and returns undefined.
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
		uniformBuffer: GPUBuffer | null = null,
		washBinding: GPUBindGroup | null = null,
		compositeBinding: GPUBindGroup | null = null,
		boundDepth: GPUTextureView | null = null,
		width = 0,
		height = 0,
		disposed = false;

	/*
	================
	clearTextures
	================
	*/
	function clearTextures() {
		if ( target ) retire( target );
		if ( washTarget ) retire( washTarget );
		target = null;
		view = null;
		washTarget = null;
		washView = null;
		washBinding = null;
		compositeBinding = null;
		boundDepth = null;
		width = height = 0;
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

		The scene intermediate for a w x h frame, (re)created when the size
		changes; undefined (and zero live GPU resources) while Visual is Default.
		================
		*/
		prepare(
			w: number,
			h: number,
			style: VisualStyle | undefined,
			camera?: WorldCamera,
			skyTint?: readonly [number, number, number]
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
			if ( width !== w || height !== h ) {
				clearTextures();
				width = w;
				height = h;
				const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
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
				compositeBinding = device.createBindGroup( {
					layout: compositePipeline!.getBindGroupLayout( 0 ),
					entries: [
						{ binding: 0, resource: washView },
						{ binding: 1, resource: view },
						{ binding: 2, resource: { buffer: uniformBuffer } }
					]
				} );
			}
			packMucMaiUniforms( uniformData, w, h, camera, skyTint, config );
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
			return {
				view: view!,
				/*
				================
				encode
				================
				*/
				encode( encoder, output, depth, timing?: GpuTimingFrame ) {
					if (
						disposed || epoch !== target || !washPipeline || !compositePipeline || !view || !washView ||
						!uniformBuffer || !compositeBinding
					) {
						throw Error( "Stale visual style target" );
					}
					if ( !washBinding || boundDepth !== depth ) {
						washBinding = device.createBindGroup( {
							layout: washPipeline.getBindGroupLayout( 0 ),
							entries: [
								{ binding: 0, resource: view },
								{ binding: 1, resource: depth },
								{ binding: 2, resource: { buffer: uniformBuffer } }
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
