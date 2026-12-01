/*
===========================================================================

visual-style.ts - 1-pass MRT-aware post-processing stage ("Muc Mai v5")

Port-only, not native. Works with UV-space pre-filtered albedo textures
(texture-stylizer.ts) and the simplified 1-tap ink-wash 3D geometry/sky
sibling pipelines (ink-wash-shader.ts + pipelines.ts):
  - Owns sceneColor (canvas format), MRT target 1 normalMat (rgba8unorm:
    octViewNormal.rg, matId 0..6 in b, detailHint in a), optional transient
    4x msaaNormalMat when Experimental MSAA 4x is on, and one uniform buffer.
  - Zero screen-space bilateral/cleanse passes and zero intermediate filter
    targets. Runs strictly 1 fullscreen pass (visual-style-composite):
      1. Geometric Ink Outline in warm sepia #221B16 (3x3 depth Sobel +
         normal crease * 0.85 + character silhouette priority, 1.0-1.35px,
         +/-15% brush pressure, 45-110m distance fade, material-gated weights:
         Character 1.00, Building 0.85, Terrain 0.40, Foliage <= 0.08,
         Sky/Water/VFX 0.00, attenuated by mist).
      2. Tone Control (blackFloor 0.038 sepia, whiteCeiling 0.97 Xuan,
         world saturationScale 0.60 applied before mist/ink so Xuan sky/mist
         and sepia ink stay warm).
      3. Tam Vien Atmospheric Mist (smooth 26m -> 90m -> max 0.65 at 290m,
         synchronized across Day #F2ECE0 / Sunset / Night / Dungeon).
      4. Ultra-fine 0-VRAM procedural Xuan Paper Fibers (<= 0.018, default
         0.012, luma-weighted mix(0.35, 1.0, luma)).

Runs strictly ahead of world labels and UI (HUD Delta-E = 0.0000).
At Default the owner allocates nothing, compiles no shader, and retires
any prior textures and uniform buffer cleanly.

===========================================================================
*/
import type { WorldCamera } from "@/engine/contracts/scene";
import type { VisualStyle } from "@/engine/foundation/rendering/video-options";
import type { GpuTimingFrame, VisualStyleDraw } from "../internal/gpu-contract";
import { MSAA_SAMPLE_COUNT, transientUsage } from "./msaa";
import { destroyNow, type Retire } from "./retirement";

// Silkroad Online world space is 10 units per metre.
export const WORLD_UNITS_PER_METER = 10.0;

export interface MucMaiConfig {
	readonly inkColor: readonly [number, number, number];
	readonly blackFloor: number;
	readonly whiteCeiling: number;
	readonly saturationScale: number;
	readonly depthEdgeLow: number;
	readonly depthEdgeHigh: number;
	readonly normalEdgeLow: number;
	readonly normalEdgeHigh: number;
	readonly normalEdgeWeight: number;
	readonly characterInkWeight: number;
	readonly buildingInkWeight: number;
	readonly terrainInkWeight: number;
	readonly foliageInkWeight: number;
	readonly maxInkAlpha: number;
	readonly edgeFadeStart: number;
	readonly edgeFadeEnd: number;
	readonly brushPressureMin: number;
	readonly brushPressureMax: number;
	readonly mistStart: number;
	readonly mistMid: number;
	readonly mistEnd: number;
	readonly mistMax: number;
	readonly paperGrainAmp: number;
}

// Art Direction v5 defaults (Docs/Art/muc-mai-look-v5.md section 3.3).
export const MUC_MAI_DEFAULTS: MucMaiConfig = Object.freeze( {
	inkColor: [ 0.1333, 0.1059, 0.0863 ] as const, // Sepia #221B16
	blackFloor: 0.038,
	whiteCeiling: 0.97,
	saturationScale: 0.6,
	depthEdgeLow: 0.022,
	depthEdgeHigh: 0.105,
	normalEdgeLow: 0.13,
	normalEdgeHigh: 0.38,
	normalEdgeWeight: 0.85,
	characterInkWeight: 1.0,
	buildingInkWeight: 0.85,
	terrainInkWeight: 0.4,
	foliageInkWeight: 0.06, // <= 0.08
	maxInkAlpha: 0.86,
	edgeFadeStart: 45.0,
	edgeFadeEnd: 110.0,
	brushPressureMin: 0.85,
	brushPressureMax: 1.15,
	mistStart: 26.0,
	mistMid: 90.0,
	mistEnd: 290.0,
	mistMax: 0.65,
	paperGrainAmp: 0.012 // <= 0.018
} );

// 9 vec4f slots = 36 floats = 144 bytes (16-byte aligned).
const UNIFORM_FLOATS = 36;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;
const DEFAULT_SKY_TINT: readonly [number, number, number] = [ 0.78, 0.82, 0.86 ];
const DEFAULT_DIFFUSE_TINT: readonly [number, number, number] = [ 0.58, 0.56, 0.52 ];

// Single-pass composite WGSL: Geometric Ink Outline + Tone Control + Tam Vien Mist + 0-VRAM Xuan Paper Fibers.
const MUC_MAI_COMPOSITE_WGSL = `
struct MucMaiUniforms {
	cameraParams: vec4f,      // nearM, farM, invW, invH
	inkAndFloor: vec4f,       // inkColor.rgb (#221B16), blackFloor (0.038)
	toneParams: vec4f,        // whiteCeiling (0.97), saturationScale (0.60), paperGrainAmp (0.012), maxInkAlpha
	edgeThresholds: vec4f,    // depthEdgeLow, depthEdgeHigh, normalEdgeLow, normalEdgeHigh
	matWeights: vec4f,        // charW (1.0), bldW (0.85), terrW (0.40), folW (0.06)
	fadeAndNormal: vec4f,     // edgeFadeStart (45m), edgeFadeEnd (110m), normalEdgeWeight (0.85), unused
	brushParams: vec4f,       // brushPressureMin (0.85), brushPressureMax (1.15), dayFactor, duskFactor
	mistParams: vec4f,        // mistStart (26m), mistMid (90m), mistEnd (290m), mistMax (0.65)
	mistColorAndPad: vec4f,   // mistColor.rgb, dungeonFactor
};

@group(0) @binding(0) var sourceColor: texture_2d<f32>;
@group(0) @binding(1) var sourceDepth: texture_depth_2d;
@group(0) @binding(2) var normalMatTex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> u: MucMaiUniforms;

struct V {
	@builtin(position) position: vec4f,
	@location(0) uv: vec2f,
};

@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
	let p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0))[i];
	return V(vec4f(p, 0.0, 1.0), vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5));
}

const SKY_LOG_DEPTH: f32 = 12.0;

fn calcLuma(c: vec3f) -> f32 {
	return dot(c, vec3f(0.299, 0.587, 0.114));
}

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

fn decodeMatClass(m: f32) -> i32 {
	return i32(round(clamp(m, 0.0, 1.0) * 6.0));
}

fn linearDepthMeters(raw: f32) -> f32 {
	let n = u.cameraParams.x;
	let f = u.cameraParams.y;
	return (n * f) / max(f - raw * (f - n), 1e-5);
}

fn loadLogDepth(coord: vec2i, depthScale: vec2f, depthDims: vec2i) -> f32 {
	let sc = vec2i(vec2f(coord) * depthScale);
	let c = clamp(sc, vec2i(0, 0), depthDims - vec2i(1, 1));
	let raw = textureLoad(sourceDepth, c, 0);
	if (raw >= 0.999999) {
		return SKY_LOG_DEPTH;
	}
	let zM = linearDepthMeters(raw);
	if (zM >= u.cameraParams.y * 0.995) {
		return SKY_LOG_DEPTH;
	}
	return log2(max(zM, 0.1));
}

fn loadNM(coord: vec2i, nmScale: vec2f, nmDims: vec2i) -> vec4f {
	let sc = vec2i(vec2f(coord) * nmScale);
	let c = clamp(sc, vec2i(0, 0), nmDims - vec2i(1, 1));
	return textureLoad(normalMatTex, c, 0);
}

fn applyToneAndPaper(colIn: vec3f, px: vec2f) -> vec3f {
	var col = colIn;
	// Tone Control: warm sepia blackFloor (0.038) and warm Xuan whiteCeiling (0.97).
	let blackFloor = u.inkAndFloor.w;
	let whiteCeil = u.toneParams.x;
	let floorTint = vec3f(blackFloor * 1.08, blackFloor * 0.98, blackFloor * 0.86);
	let ceilTint = vec3f(whiteCeil * 1.005, whiteCeil * 0.998, whiteCeil * 0.982);
	col = floorTint + clamp(col, vec3f(0.0), vec3f(1.0)) * (ceilTint - floorTint);

	// 0-VRAM ultra-fine procedural Xuan paper fibers (<= 0.018, luma-weighted).
	let fiberH = valueNoise(vec2f(px.x / 18.0, px.y / 3.0)) - 0.5;
	let fiberV = valueNoise(vec2f(px.x / 3.5, px.y / 16.0)) - 0.5;
	let paperFiber = (fiberH * 0.62 + fiberV * 0.38) * 2.0;
	let grainAmp = min(u.toneParams.z, 0.018);
	let grainWeight = mix(0.35, 1.0, calcLuma(col));
	col += vec3f(paperFiber * grainAmp * grainWeight) * vec3f(1.0, 0.99, 0.96);

	return clamp(col, vec3f(blackFloor * 0.85), vec3f(whiteCeil));
}

@fragment fn fs(v: V) -> @location(0) vec4f {
	let colorDims = vec2i(textureDimensions(sourceColor));
	let depthDims = vec2i(textureDimensions(sourceDepth));
	let nmDims = vec2i(textureDimensions(normalMatTex));
	let depthScale = vec2f(depthDims) * u.cameraParams.zw;
	let nmScale = vec2f(nmDims) * u.cameraParams.zw;
	let coord = clamp(vec2i(v.position.xy), vec2i(0, 0), colorDims - vec2i(1, 1));
	let px = v.position.xy;

	let baseColor = textureLoad(sourceColor, coord, 0).rgb;
	let dMC = loadLogDepth(coord, depthScale, depthDims);
	let nmMC = loadNM(coord, nmScale, nmDims);
	let matClass = decodeMatClass(nmMC.b);
	let detailHint = nmMC.a;

	// Fast early-out for Sky ONLY (matClass == 0): zero outline/mist/desaturation cost.
	// Far terrain/geometry whose depth approaches camera far plane keeps matClass != 0
	// so it still receives saturation 0.60 and full Tam Vien horizon mist.
	if (matClass == 0) {
		return vec4f(applyToneAndPaper(baseColor, px), 1.0);
	}

	let zMeters = select(exp2(dMC), u.cameraParams.y, dMC > 11.5);
	let isTerrain = matClass == 1;
	let isBuilding = matClass == 2;
	let isFoliage = matClass == 3;
	let isCharacter = matClass == 4;
	let isWater = matClass == 5;
	let isVfx = matClass == 6;

	// --- 3. Tam Vien Atmospheric Mist (2-tier smooth 26m -> 90m -> max 0.65 at 290m) ---
	let mistStart = u.mistParams.x;
	let mistMid = u.mistParams.y;
	let mistEnd = u.mistParams.z;
	let mistMax = u.mistParams.w;
	let outdoorDay = u.brushParams.z * (1.0 - u.mistColorAndPad.w);
	let nearStrength = mix(0.11, 0.19, outdoorDay);
	let tNear = smoothstep(mistStart, mistMid, zMeters) * nearStrength;
	let tFar = smoothstep(mistMid, mistEnd, zMeters) * (mistMax - nearStrength);
	let horizonBand = mix(0.90, 1.00, smoothstep(0.75, 0.34, v.uv.y) * smoothstep(0.05, 0.26, v.uv.y));
	let mistFactor = clamp((tNear + tFar) * horizonBand, 0.0, mistMax);

	// --- 1. Geometric Ink Outline (Sepia #221B16) ---
	var inkAlpha = 0.0;
	let distFade = 1.0 - clamp(
		(zMeters - u.fadeAndNormal.x) / max(u.fadeAndNormal.y - u.fadeAndNormal.x, 1.0),
		0.0,
		1.0
	);

	// Skip outline math completely for Water, VFX, and pixels past fade distance (110m).
	if (!isWater && !isVfx && distFade > 0.001) {
		// 3x3 Depth Sobel on log2(zMeters) -> clean 1.0-1.35px geometric silhouette.
		let dTL = loadLogDepth(coord + vec2i(-1, -1), depthScale, depthDims);
		let dTC = loadLogDepth(coord + vec2i(0, -1), depthScale, depthDims);
		let dTR = loadLogDepth(coord + vec2i(1, -1), depthScale, depthDims);
		let dML = loadLogDepth(coord + vec2i(-1, 0), depthScale, depthDims);
		let dMR = loadLogDepth(coord + vec2i(1, 0), depthScale, depthDims);
		let dBL = loadLogDepth(coord + vec2i(-1, 1), depthScale, depthDims);
		let dBC = loadLogDepth(coord + vec2i(0, 1), depthScale, depthDims);
		let dBR = loadLogDepth(coord + vec2i(1, 1), depthScale, depthDims);

		let gxD = (-dTL - 2.0 * dML - dBL + dTR + 2.0 * dMR + dBR) * 0.25;
		let gyD = (-dTL - 2.0 * dTC - dTR + dBL + 2.0 * dBC + dBR) * 0.25;
		let gradDepth = length(vec2f(gxD, gyD));

		// Cardinal normal + material neighbors.
		let nmML = loadNM(coord + vec2i(-1, 0), nmScale, nmDims);
		let nmMR = loadNM(coord + vec2i(1, 0), nmScale, nmDims);
		let nmTC = loadNM(coord + vec2i(0, -1), nmScale, nmDims);
		let nmBC = loadNM(coord + vec2i(0, 1), nmScale, nmDims);

		let mL = decodeMatClass(nmML.b);
		let mR = decodeMatClass(nmMR.b);
		let mU = decodeMatClass(nmTC.b);
		let mD = decodeMatClass(nmBC.b);

		let nC = octDecode(nmMC.rg);
		let nL = octDecode(nmML.rg);
		let nR = octDecode(nmMR.rg);
		let nU = octDecode(nmTC.rg);
		let nD = octDecode(nmBC.rg);

		var depthEdge = smoothstep(u.edgeThresholds.x, u.edgeThresholds.y, gradDepth);
		if (isTerrain) {
			// Clean shanshui ridge lines only on real terrain height drops, zero wireframe on gentle hills.
			let contSlope = smoothstep(0.92, 0.985, min(min(dot(nC, nL), dot(nC, nR)), min(dot(nC, nU), dot(nC, nD))));
			let smallJump = 1.0 - smoothstep(0.065, 0.14, gradDepth);
			let flatGuard = mix(1.0, 0.22, contSlope * smallJump);
			let nearJump = max(max(dTC - dMC, dBC - dMC), max(dML - dMC, dMR - dMC));
			depthEdge = smoothstep(0.038, 0.16, nearJump) * flatGuard;
		}

		// 2-sided foliage occlusion suppression: prevent black sticker halos behind tree leaves.
		let folOccl =
			(mL == 3 && dML < dMC - 0.015) ||
			(mR == 3 && dMR < dMC - 0.015) ||
			(mU == 3 && dTC < dMC - 0.015) ||
			(mD == 3 && dBC < dMC - 0.015);
		if (folOccl && !isCharacter) {
			depthEdge *= u.matWeights.w;
		}

		// Normal Crease (4-cardinal dot diff with grazing-angle guard).
		var ndL = 1.0 - dot(nC, nL);
		var ndR = 1.0 - dot(nC, nR);
		var ndU = 1.0 - dot(nC, nU);
		var ndD = 1.0 - dot(nC, nD);
		if (isBuilding) {
			// Prevent spurious double crease where vertical walls meet flat floor slabs.
			let flatL = mL == 1 || (nL.y > 0.76 && abs(nL.z) < 0.48);
			let flatR = mR == 1 || (nR.y > 0.76 && abs(nR.z) < 0.48);
			let flatU = mU == 1 || (nU.y > 0.76 && abs(nU.z) < 0.48);
			let flatD = mD == 1 || (nD.y > 0.76 && abs(nD.z) < 0.48);
			ndL *= select(1.0, 0.18, flatL);
			ndR *= select(1.0, 0.18, flatR);
			ndU *= select(1.0, 0.55, flatU);
			ndD *= select(1.0, 0.18, flatD);
		}
		let normalDiff = max(max(ndL, ndR), max(ndU, ndD));
		let grazingGuard = 1.0 - smoothstep(0.68, 0.94, 1.0 - abs(nC.z)) * 0.52;
		var normalCrease = smoothstep(u.edgeThresholds.z, u.edgeThresholds.w, normalDiff * grazingGuard);
		// Respect clean detailHint (0.0 on signboard interior so "Ma" calligraphy is never smudged).
		if (isBuilding && detailHint < 0.5) {
			normalCrease = 0.0;
		}
		if (isTerrain || isFoliage) {
			normalCrease = 0.0;
		}

		// Character silhouette priority (ensures strong figure-ground readability even in grayscale).
		var charSilhouette = 0.0;
		if (isCharacter) {
			let boundary = mL != 4 || mR != 4 || mU != 4 || mD != 4;
			charSilhouette = select(0.0, 0.90, boundary);
		}

		// Material weight (Character 1.00, Building 0.85, Terrain 0.40, Foliage <= 0.08).
		var matWeight = 0.0;
		if (isCharacter) {
			matWeight = u.matWeights.x;
		} else if (isBuilding) {
			matWeight = u.matWeights.y;
		} else if (isTerrain) {
			matWeight = u.matWeights.z;
		} else if (isFoliage) {
			matWeight = min(u.matWeights.w, 0.08);
		}

		let rawEdge = max(max(depthEdge, normalCrease * u.fadeAndNormal.z), charSilhouette);

		// Low-frequency smooth calligraphic brush pressure (+/-15%).
		let brushNoise = valueNoise(px / 48.0);
		let brushPressure = mix(u.brushParams.x, u.brushParams.y, brushNoise);

		// Protect bright additive/emissive VFX sparkles from dark outlines.
		let cMax = max(baseColor.r, max(baseColor.g, baseColor.b));
		let cMin = min(baseColor.r, min(baseColor.g, baseColor.b));
		let sat = select(0.0, (cMax - cMin) / cMax, cMax > 1e-4);
		let vfxBright = smoothstep(0.88, 0.98, cMax) * smoothstep(0.50, 0.72, sat) * smoothstep(0.50, 0.70, calcLuma(baseColor));
		let emissiveGuard = 1.0 - vfxBright;

		let maxAlpha = select(u.toneParams.w, max(u.toneParams.w, 0.88), isCharacter);
		inkAlpha = clamp(
			rawEdge * matWeight * distFade * brushPressure * emissiveGuard * (1.0 - mistFactor) * maxAlpha,
			0.0,
			maxAlpha
		);
	}

	// Apply world saturation scale (0.60) BEFORE mist and sepia ink so Xuan mist & #221B16 ink stay warm.
	let satMul = u.toneParams.y;
	var worldColor = baseColor;
	if (abs(satMul - 1.0) > 1e-4) {
		let l = calcLuma(worldColor);
		worldColor = clamp(mix(vec3f(l), worldColor, satMul), vec3f(0.0), vec3f(1.0));
	}

	// Composite Tam Vien mist first, then geometric sepia ink (already attenuated by 1 - mistFactor).
	var shaded = mix(worldColor, u.mistColorAndPad.rgb, mistFactor);
	shaded = mix(shaded, u.inkAndFloor.rgb, inkAlpha);

	// Tone Control + 0-VRAM ultra-fine Xuan Paper Fibers.
	return vec4f(applyToneAndPaper(shaded, px), 1.0);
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

Packs camera projection bounds, synchronized Day/Sunset/Night/Dungeon mist
colors (Art Direction v5 section 3.2), and 1-pass composite parameters into
the 144-byte MucMaiUniforms buffer without allocating.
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
		(1 - smoothstepJs( 0.46, 0.72, skyL )) * dayFactor * 0.55;
	const dungeonFactor = 1 - smoothstepJs( 0.005, 0.04, diffL );

	// Synchronized section 3.2 mist colors matching ink-wash-shader.ts iwMistColor.
	const mix3 = (
		a: readonly [number, number, number],
		b: readonly [number, number, number],
		t: number
	): [number, number, number] => [ a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t ];
	const dayMist: readonly [number, number, number] = [ 0.949, 0.925, 0.878 ]; // #F2ECE0
	const sunsetMist: readonly [number, number, number] = [ 0.902, 0.796, 0.659 ]; // #E6CBA8
	const nightMist: readonly [number, number, number] = [ 0.176, 0.208, 0.259 ]; // #2D3542
	const dungeonMist: readonly [number, number, number] = [ 0.180, 0.157, 0.137 ]; // #2E2823
	const outdoorMist = mix3( nightMist, mix3( dayMist, sunsetMist, duskFactor ), dayFactor );
	const mistColor = mix3( outdoorMist, dungeonMist, dungeonFactor );

	// cameraParams
	out[0] = nearM;
	out[1] = farM;
	out[2] = 1 / Math.max( 1, width );
	out[3] = 1 / Math.max( 1, height );
	// inkAndFloor
	out[4] = cfg.inkColor[0];
	out[5] = cfg.inkColor[1];
	out[6] = cfg.inkColor[2];
	out[7] = cfg.blackFloor;
	// toneParams
	out[8] = cfg.whiteCeiling;
	out[9] = cfg.saturationScale;
	out[10] = cfg.paperGrainAmp;
	out[11] = cfg.maxInkAlpha;
	// edgeThresholds
	out[12] = cfg.depthEdgeLow;
	out[13] = cfg.depthEdgeHigh;
	out[14] = cfg.normalEdgeLow;
	out[15] = cfg.normalEdgeHigh;
	// matWeights
	out[16] = cfg.characterInkWeight;
	out[17] = cfg.buildingInkWeight;
	out[18] = cfg.terrainInkWeight;
	out[19] = cfg.foliageInkWeight;
	// fadeAndNormal
	out[20] = cfg.edgeFadeStart;
	out[21] = cfg.edgeFadeEnd;
	out[22] = cfg.normalEdgeWeight;
	out[23] = 0;
	// brushParams
	out[24] = cfg.brushPressureMin;
	out[25] = cfg.brushPressureMax;
	out[26] = dayFactor;
	out[27] = duskFactor;
	// mistParams
	out[28] = cfg.mistStart;
	out[29] = cfg.mistMid;
	out[30] = cfg.mistEnd;
	out[31] = cfg.mistMax;
	// mistColorAndPad
	out[32] = mistColor[0];
	out[33] = mistColor[1];
	out[34] = mistColor[2];
	out[35] = dungeonFactor;
}

/*
================
createVisualStyle

Owns the scene colour intermediate, the MRT normalMat target (rgba8unorm,
plus transient 4x msaaNormalMat when MSAA 4x is active), the uniform buffer,
and the single-pass Muc Mai v5 composite pipeline. prepare() at "default"
owns nothing and returns undefined.
================
*/
export function createVisualStyle(
	device: GPUDevice,
	format: GPUTextureFormat,
	retire: Retire = destroyNow,
	config: MucMaiConfig = MUC_MAI_DEFAULTS
) {
	let compositePipeline: GPURenderPipeline | null = null;
	const uniformData = new Float32Array( UNIFORM_FLOATS );
	const uploadedUniforms = new Float32Array( UNIFORM_FLOATS );
	let uniformDirty = true;

	/*
	================
	ensurePipeline
	================
	*/
	const ensurePipeline = () => {
		if ( compositePipeline ) return;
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
		normalMatTarget: GPUTexture | null = null,
		normalMatView: GPUTextureView | null = null,
		msaaNormalMatTarget: GPUTexture | null = null,
		msaaNormalMatView: GPUTextureView | null = null,
		uniformBuffer: GPUBuffer | null = null,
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
		if ( normalMatTarget ) retire( normalMatTarget );
		if ( msaaNormalMatTarget ) retire( msaaNormalMatTarget );
		target = null;
		view = null;
		normalMatTarget = null;
		normalMatView = null;
		msaaNormalMatTarget = null;
		msaaNormalMatView = null;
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
			ensurePipeline();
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
				width = w;
				height = h;
				target = device.createTexture( {
					label: "visual-style-scene-color",
					size: [ w, h ],
					format,
					usage
				} );
				view = target.createView();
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
				compositeBinding = null;
				boundDepth = null;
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
						disposed || epoch !== target || nmEpoch !== normalMatTarget || !compositePipeline ||
						!view || !normalMatView || !uniformBuffer
					) {
						throw Error( "Stale visual style target" );
					}
					if ( !compositeBinding || boundDepth !== depth ) {
						compositeBinding = device.createBindGroup( {
							layout: compositePipeline.getBindGroupLayout( 0 ),
							entries: [
								{ binding: 0, resource: view },
								{ binding: 1, resource: depth },
								{ binding: 2, resource: normalMatView },
								{ binding: 3, resource: { buffer: uniformBuffer } }
							]
						} );
						boundDepth = depth;
					}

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
			disposed = true;
			clearAll();
			compositePipeline = null;
		}
	};
}
