/*
===========================================================================

visual-style.ts - 1-pass MRT-aware post-processing stage ("Muc Mai v6")

Port-only, not native. Works with UV-space pre-filtered albedo textures
(texture-stylizer.ts), lazy Tier-2 HD overrides (muc-mai-overrides.ts), and
the 1-tap ink-wash 3D geometry/sky sibling pipelines (ink-wash-shader.ts):
  - Owns sceneColor (canvas format), MRT target 1 normalMat (rgba8unorm:
    octViewNormal.rg, matId 0..6 in b, detailHint in a), optional transient
    4x msaaNormalMat when Experimental MSAA 4x is on, and one uniform buffer.
  - Zero screen-space bilateral/cleanse passes and zero intermediate filter
    targets. Runs strictly 1 fullscreen pass (visual-style-composite):
      1. Selective Lacquer Saturation (smooth HSV smoothstep transitions,
         zero banding: calm stone/wall/earth 0.45-0.58 vs vermilion Chu Sa
         0.88-1.02, gold/autumn 0.85-1.00, ceramic blue 0.82-0.96, warm
         skin/wood 0.76-0.88, sage grass/foliage 0.58-0.72; Sky/Mist/Ink
         exempt).
      2. Soft Contact Shadow under character feet (0.30-0.38) and vertical
         pillar bases (0.18-0.24) in warm sepia #3B3128 (0 extra passes).
      3. Height-Aware Tam Vien Atmospheric Mist (26/90/290m, max 0.65,
         camera ray height relY from MucMaiUniforms: hugs hill/building
         bases <=2.5m, attenuates smoothly on elevated canopies to <=55%
         so mid-distance trees never bleach white, opens 95-220m).
      4. 3x3 Subpixel AA Calligraphic Ink Outline in warm sepia #221B16
         (zero binary 1px select(); 4 cardinal 1.0 + 4 diagonal 0.65
         coverage + depthSobel + normalCrease, distance taper 1.15-1.35px
         near -> 0.85-1.05px mid -> 0% at 55-110m, +/-15% brush pressure,
         wet-edge color blend, Foliage <= 0.06, Sky/Water/VFX 0.00).
      5. Tone Control (blackFloor 0.038 sepia, whiteCeiling 0.97 Xuan) +
         0-VRAM procedural Xuan Paper Fibers (<= 0.018).

Runs strictly ahead of world labels and UI (HUD Delta-E = 0.0000).
At Default the owner allocates nothing, compiles no shader, and retires
any prior textures and uniform buffer cleanly.

===========================================================================
*/
import type { WorldCamera } from "@/engine/contracts/scene";
import type { VisualStyle } from "@/engine/foundation/rendering/video-options";
import { cameraBasis, projectionTangents } from "@/engine/foundation/rendering/world-math";
import type { GpuTimingFrame, VisualStyleDraw } from "../internal/gpu-contract";
import { MSAA_SAMPLE_COUNT, transientUsage } from "./msaa";
import { destroyNow, type Retire } from "./retirement";
import { ANIME_COMPOSITE_WGSL, ANIME_DEFAULTS, packAnimeUniforms } from "./visual-style-anime";

export { ANIME_DEFAULTS };

// Silkroad Online world space is 10 units per metre.
export const WORLD_UNITS_PER_METER = 10.0;
const FOLLOW_CAMERA_LIFT_UNITS = 14.2;

export interface MucMaiConfig {
	readonly inkColor: readonly [number, number, number];
	readonly blackFloor: number;
	readonly whiteCeiling: number;
	readonly saturationScale: number;
	readonly lacquerRedSat: number;
	readonly lacquerGoldSat: number;
	readonly lacquerBlueSat: number;
	readonly lacquerSkinWoodSat: number;
	readonly lacquerGreenSat: number;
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
	readonly foliageMistFloor: number;
	readonly highMistFloor: number;
	readonly charContactShadow: number;
	readonly pillarContactShadow: number;
	readonly paperGrainAmp: number;
}

// Art Direction v6 defaults (Docs/Art/muc-mai-look-v6.md sections 2.2-2.4).
export const MUC_MAI_DEFAULTS: MucMaiConfig = Object.freeze( {
	inkColor: [ 0.1333, 0.1059, 0.0863 ] as const, // Sepia #221B16
	blackFloor: 0.038,
	whiteCeiling: 0.97,
	saturationScale: 0.48, // Calm stone/wall/earth baseline (0.45-0.58)
	lacquerRedSat: 0.96, // Vermilion Chu Sa (0.88-1.02)
	lacquerGoldSat: 0.90, // Gold dragon & autumn leaves (0.85-1.00)
	lacquerBlueSat: 0.88, // Glazed ceramic roof tiles (0.82-0.96)
	lacquerSkinWoodSat: 0.84, // Character skin & warm wood (0.76-0.88)
	lacquerGreenSat: 0.64, // Sage grass & green foliage (0.58-0.72)
	depthEdgeLow: 0.022,
	depthEdgeHigh: 0.105,
	normalEdgeLow: 0.13,
	normalEdgeHigh: 0.38,
	normalEdgeWeight: 0.85,
	characterInkWeight: 1.0,
	buildingInkWeight: 0.85,
	terrainInkWeight: 0.36,
	foliageInkWeight: 0.04, // <= 0.06
	maxInkAlpha: 0.86,
	edgeFadeStart: 55.0,
	edgeFadeEnd: 110.0,
	brushPressureMin: 0.85,
	brushPressureMax: 1.15,
	mistStart: 26.0,
	mistMid: 90.0,
	mistEnd: 290.0,
	mistMax: 0.65,
	foliageMistFloor: 0.36, // <= 55% canopy mist vs hill base
	highMistFloor: 0.40, // 0.38-0.45 elevated mist attenuation
	charContactShadow: 0.36, // 0.30-0.38 character foot contact shadow
	pillarContactShadow: 0.22, // 0.18-0.24 pillar base contact shadow
	paperGrainAmp: 0.012 // <= 0.018
} );

// 14 vec4f slots = 56 floats = 224 bytes (16-byte aligned).
const UNIFORM_FLOATS = 56;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;
const DEFAULT_SKY_TINT: readonly [number, number, number] = [ 0.78, 0.82, 0.86 ];
const DEFAULT_DIFFUSE_TINT: readonly [number, number, number] = [ 0.58, 0.56, 0.52 ];

// Single-pass composite WGSL (Muc Mai v6).
const MUC_MAI_COMPOSITE_WGSL = `
struct MucMaiUniforms {
	cameraParams: vec4f,         // nearM, farM, invW, invH
	inkAndFloor: vec4f,          // inkColor.rgb (#221B16), blackFloor (0.038)
	toneParams: vec4f,           // whiteCeiling (0.97), baseSatScale (0.50), paperGrainAmp (0.012), maxInkAlpha
	edgeThresholds: vec4f,       // depthEdgeLow, depthEdgeHigh, normalEdgeLow, normalEdgeHigh
	matWeights: vec4f,           // charW (1.0), bldW (0.85), terrW (0.40), folW (0.06)
	fadeAndNormal: vec4f,        // edgeFadeStart (55m), edgeFadeEnd (110m), normalEdgeWeight (0.85), charContact (0.34)
	brushParams: vec4f,          // brushPressureMin (0.85), brushPressureMax (1.15), dayFactor, duskFactor
	mistParams: vec4f,           // mistStart (26m), mistMid (90m), mistEnd (290m), mistMax (0.65)
	mistColorAndPad: vec4f,      // mistColor.rgb, dungeonFactor
	camForwardAndPosY: vec4f,    // camForward.xyz (unit), camPosYMeters
	camRightAndGroundY: vec4f,   // (camRight * tanX).xyz, groundRefYMeters
	camUpAndPillar: vec4f,       // (camUp * tanY).xyz, pillarContact (0.21)
	lacquerSat1: vec4f,          // redSat (0.96), goldSat (0.94), blueSat (0.90), skinWoodSat (0.84)
	lacquerSat2: vec4f,          // greenSat (0.64), foliageMistFloor (0.36), highMistFloor (0.42), camUpUnitY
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
const CONTACT_SEPIA: vec3f = vec3f(0.2314, 0.1922, 0.1569); // #3B3128

fn calcLuma(c: vec3f) -> f32 {
	return dot(c, vec3f(0.299, 0.587, 0.114));
}

fn rgbToHsv(c: vec3f) -> vec3f {
	let cMax = max(c.r, max(c.g, c.b));
	let cMin = min(c.r, min(c.g, c.b));
	let delta = cMax - cMin;
	var h = 0.0;
	if (delta > 1e-5) {
		if (cMax == c.r) { h = 60.0 * (((c.g - c.b) / delta) % 6.0); }
		else if (cMax == c.g) { h = 60.0 * (((c.b - c.r) / delta) + 2.0); }
		else { h = 60.0 * (((c.r - c.g) / delta) + 4.0); }
		if (h < 0.0) { h += 360.0; }
	}
	return vec3f(h, select(0.0, delta / cMax, cMax > 1e-5), cMax);
}

fn hsvToRgb(hsv: vec3f) -> vec3f {
	let h = ((hsv.x % 360.0) + 360.0) % 360.0;
	let c = clamp(hsv.z, 0.0, 1.0) * clamp(hsv.y, 0.0, 1.0);
	let x = c * (1.0 - abs(((h / 60.0) % 2.0) - 1.0));
	let m = clamp(hsv.z, 0.0, 1.0) - c;
	var rgb = vec3f(c, 0.0, x);
	if (h < 60.0) { rgb = vec3f(c, x, 0.0); }
	else if (h < 120.0) { rgb = vec3f(x, c, 0.0); }
	else if (h < 180.0) { rgb = vec3f(0.0, c, x); }
	else if (h < 240.0) { rgb = vec3f(0.0, x, c); }
	else if (h < 300.0) { rgb = vec3f(x, 0.0, c); }
	return rgb + vec3f(m);
}

fn hueRangeWeight(h: f32, centerDeg: f32, halfWidth: f32, feather: f32) -> f32 {
	let rawD = abs(h - centerDeg);
	let d = min(rawD, 360.0 - rawD);
	return 1.0 - smoothstep(halfWidth, halfWidth + feather, d);
}

// Section 2.2: Selective Lacquer Saturation (smoothstep transitions, zero hard branches -> zero banding).
fn applySelectiveLacquerSaturation(rgbIn: vec3f, matClass: i32) -> vec3f {
	let c = clamp(rgbIn, vec3f(0.0), vec3f(1.0));
	let hsv = rgbToHsv(c);
	let h = hsv.x;
	let s = hsv.y;
	let v = hsv.z;

	let stoneBase = u.toneParams.y;
	let baseSat = select(stoneBase, 0.72, matClass == 4);

	let redW = hueRangeWeight(h, 6.0, 14.0, 10.0) * smoothstep(0.22, 0.36, s);
	let goldW = hueRangeWeight(h, 46.0, 11.0, 10.0) * smoothstep(0.26, 0.42, s);
	let blueW = hueRangeWeight(h, 212.0, 20.0, 12.0) * smoothstep(0.12, 0.26, s);
	// Warm skin on characters (matClass 4) and rich dark timber on buildings (matClass 2, v < 0.62, s > 0.26);
	// never boost pale warm limestone/plaza tiles (matClass 1 or light stone).
	let skinWoodGate = select(
		select(0.0, smoothstep(0.26, 0.40, s) * (1.0 - smoothstep(0.50, 0.66, v)), matClass == 2),
		smoothstep(0.10, 0.22, s) * (1.0 - smoothstep(0.48, 0.64, s)),
		matClass == 4
	);
	let skinWoodW = hueRangeWeight(h, 27.0, 9.0, 9.0) * skinWoodGate;
	let greenGate = select(0.50, 1.0, matClass == 1 || matClass == 3);
	let greenW = hueRangeWeight(h, 115.0, 40.0, 12.0) * smoothstep(0.10, 0.22, s) * greenGate;

	let neutralStone = (1.0 - smoothstep(0.24, 0.38, s)) * select(0.0, 1.0, matClass == 1 || matClass == 2);

	var targetScale = baseSat;
	targetScale = mix(targetScale, u.lacquerSat2.x, greenW);
	targetScale = mix(targetScale, u.lacquerSat1.w, skinWoodW);
	targetScale = mix(targetScale, u.lacquerSat1.z, blueW);
	targetScale = mix(targetScale, u.lacquerSat1.y, goldW);
	targetScale = mix(targetScale, u.lacquerSat1.x, redW);
	targetScale = mix(targetScale, stoneBase, neutralStone * (1.0 - max(blueW, redW)) * 0.88);

	let newS = clamp(s * targetScale, 0.0, 1.0);
	return hsvToRgb(vec3f(h, newS, v));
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

fn viewNormalWorldY(vn: vec3f) -> f32 {
	// Inverse of iwViewNormal: worldN.y = vn.x * camR.y + vn.y * camU.y - vn.z * camF.y (camR.y = 0).
	return vn.y * u.lacquerSat2.w - vn.z * u.camForwardAndPosY.y;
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

fn loadDepthMeters(coord: vec2i, depthScale: vec2f, depthDims: vec2i) -> f32 {
	let sc = vec2i(vec2f(coord) * depthScale);
	let c = clamp(sc, vec2i(0, 0), depthDims - vec2i(1, 1));
	let raw = textureLoad(sourceDepth, c, 0);
	if (raw >= 0.999999) {
		return u.cameraParams.y;
	}
	return linearDepthMeters(raw);
}

fn loadNM(coord: vec2i, nmScale: vec2f, nmDims: vec2i) -> vec4f {
	let sc = vec2i(vec2f(coord) * nmScale);
	let c = clamp(sc, vec2i(0, 0), nmDims - vec2i(1, 1));
	return textureLoad(normalMatTex, c, 0);
}

fn applyToneAndPaper(colIn: vec3f, px: vec2f) -> vec3f {
	var col = colIn;
	let blackFloor = u.inkAndFloor.w;
	let whiteCeil = u.toneParams.x;
	let floorTint = vec3f(blackFloor * 1.08, blackFloor * 0.98, blackFloor * 0.86);
	let ceilTint = vec3f(whiteCeil * 1.005, whiteCeil * 0.998, whiteCeil * 0.982);
	col = floorTint + clamp(col, vec3f(0.0), vec3f(1.0)) * (ceilTint - floorTint);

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

	// --- Section 2.3: Height-Aware Tam Vien Atmospheric Mist (0 extra G-buffers) ---
	let ndc = vec2f(v.uv.x * 2.0 - 1.0, 1.0 - v.uv.y * 2.0);
	let rayVec = u.camForwardAndPosY.xyz + ndc.x * u.camRightAndGroundY.xyz + ndc.y * u.camUpAndPillar.xyz;
	let relY = (u.camForwardAndPosY.w + rayVec.y * zMeters) - u.camRightAndGroundY.w;

	let mistStart = u.mistParams.x;
	let mistMid = u.mistParams.y;
	let mistEnd = u.mistParams.z;
	let mistMax = u.mistParams.w;
	let outdoorDay = u.brushParams.z * (1.0 - u.mistColorAndPad.w);
	let nearStrength = mix(0.11, 0.19, outdoorDay);
	let tNear = smoothstep(mistStart, mistMid, zMeters) * nearStrength;
	let tFar = smoothstep(mistMid, mistEnd, zMeters) * (mistMax - nearStrength);

	// Mid-distance (26-95m) hugs low ground/foundations (relY <= 2.5m), attenuates smoothly on elevated canopies
	// (foliage <= 0.35 so mid-distance trees stay <= 55% vs hill base), opens smoothly 105-230m.
	let heightRise = select(smoothstep(2.4, 11.5, relY), smoothstep(1.5, 6.2, relY), isFoliage);
	let midFloor = select(u.lacquerSat2.z, u.lacquerSat2.y, isFoliage);
	let midHeightAtten = mix(1.0, midFloor, heightRise);
	let farOpen = smoothstep(105.0, 230.0, zMeters);
	let heightAttenNear = mix(midHeightAtten, 1.0, farOpen);
	let heightAttenFar = mix(midHeightAtten, 1.0, 0.28 + 0.72 * farOpen);
	let horizonBand = mix(0.92, 1.00, smoothstep(0.75, 0.34, v.uv.y) * smoothstep(0.05, 0.26, v.uv.y));
	let mistFactor = clamp((tNear * heightAttenNear + tFar * heightAttenFar) * horizonBand, 0.0, mistMax);

	// --- Section 2.4.A & B: 3x3 AA Calligraphic Ink + Soft Contact Shadow (material-specialized for <= 1.4ms GPU) ---
	var inkAlpha = 0.0;
	var contactShadow = 0.0;
	let distFade = 1.0 - smoothstep(u.fadeAndNormal.x, u.fadeAndNormal.y, zMeters);

	// Foliage (matClass == 3), Water (5), VFX (6) skip heavy neighbor loops (foliage outline <= 0.06 -> 0.0, zero sticker border).
	if (!isWater && !isVfx && !isFoliage && (distFade > 0.001 || ((isTerrain || isBuilding) && zMeters < 45.0))) {
		let nC = octDecode(nmMC.rg);
		let worldNY = viewNormalWorldY(nC);
		let isGroundFloor = (isTerrain || (isBuilding && worldNY > 0.72)) && zMeters < 45.0;

		let dTC = loadLogDepth(coord + vec2i(0, -1), depthScale, depthDims);
		let dML = loadLogDepth(coord + vec2i(-1, 0), depthScale, depthDims);
		let dMR = loadLogDepth(coord + vec2i(1, 0), depthScale, depthDims);
		let dBC = loadLogDepth(coord + vec2i(0, 1), depthScale, depthDims);

		let nmTC = loadNM(coord + vec2i(0, -1), nmScale, nmDims);
		let nmML = loadNM(coord + vec2i(-1, 0), nmScale, nmDims);
		let nmMR = loadNM(coord + vec2i(1, 0), nmScale, nmDims);
		let nmBC = loadNM(coord + vec2i(0, 1), nmScale, nmDims);

		let mU = decodeMatClass(nmTC.b);
		let mL = decodeMatClass(nmML.b);
		let mR = decodeMatClass(nmMR.b);
		let mD = decodeMatClass(nmBC.b);

		if (distFade > 0.001) {
			var depthEdge = 0.0;
			var normalCrease = 0.0;
			var edgeCoverage = 0.0;

			if (isTerrain) {
				let nearJump = max(max(dTC - dMC, dBC - dMC), max(dML - dMC, dMR - dMC));
				if (nearJump > 0.036) {
					let nL = octDecode(nmML.rg);
					let nR = octDecode(nmMR.rg);
					let nU = octDecode(nmTC.rg);
					let nD = octDecode(nmBC.rg);
					let contSlope = smoothstep(0.92, 0.985, min(min(dot(nC, nL), dot(nC, nR)), min(dot(nC, nU), dot(nC, nD))));
					let cardGrad = length(vec2f(dMR - dML, dBC - dTC)) * 0.5;
					let smallJump = 1.0 - smoothstep(0.065, 0.14, cardGrad);
					let flatGuard = mix(1.0, 0.22, contSlope * smallJump);
					depthEdge = smoothstep(0.040, 0.17, nearJump) * flatGuard;
				}
			} else {
				// Buildings and Characters: full 8-tap Sobel depth edge with distance taper.
				let dTL = loadLogDepth(coord + vec2i(-1, -1), depthScale, depthDims);
				let dTR = loadLogDepth(coord + vec2i(1, -1), depthScale, depthDims);
				let dBL = loadLogDepth(coord + vec2i(-1, 1), depthScale, depthDims);
				let dBR = loadLogDepth(coord + vec2i(1, 1), depthScale, depthDims);
				let gxD = (-dTL - 2.0 * dML - dBL + dTR + 2.0 * dMR + dBR) * 0.25;
				let gyD = (-dTL - 2.0 * dTC - dTR + dBL + 2.0 * dBC + dBR) * 0.25;
				let gradDepth = length(vec2f(gxD, gyD));

				let nearTighten = mix(0.86, 1.0, smoothstep(6.0, 14.0, zMeters));
				let midThin = mix(1.0, 1.18, smoothstep(14.0, 55.0, zMeters));
				let dScale = nearTighten * midThin;
				depthEdge = smoothstep(u.edgeThresholds.x * dScale, u.edgeThresholds.y * dScale, gradDepth);

				// Cardinal 4-neighbor normal crease (only when detailHint >= 0.5 or Character).
				if (isCharacter || detailHint >= 0.5) {
					let nL = octDecode(nmML.rg);
					let nR = octDecode(nmMR.rg);
					let nU = octDecode(nmTC.rg);
					let nD = octDecode(nmBC.rg);
					var ndL = 1.0 - dot(nC, nL);
					var ndR = 1.0 - dot(nC, nR);
					var ndU = 1.0 - dot(nC, nU);
					var ndD = 1.0 - dot(nC, nD);
					if (isBuilding) {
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
					normalCrease = smoothstep(u.edgeThresholds.z, u.edgeThresholds.w, normalDiff * grazingGuard);
				}

				// Section 2.4.A: 3x3 Subpixel Coverage Silhouette AA on Character (4 cardinal 1.0 + 4 diagonal 0.65).
				if (isCharacter) {
					let mTL = decodeMatClass(loadNM(coord + vec2i(-1, -1), nmScale, nmDims).b);
					let mTR = decodeMatClass(loadNM(coord + vec2i(1, -1), nmScale, nmDims).b);
					let mBL = decodeMatClass(loadNM(coord + vec2i(-1, 1), nmScale, nmDims).b);
					let mBR = decodeMatClass(loadNM(coord + vec2i(1, 1), nmScale, nmDims).b);
					let weightedDiff =
						select(0.0, 1.0, mL != 4) + select(0.0, 1.0, mR != 4) +
						select(0.0, 1.0, mU != 4) + select(0.0, 1.0, mD != 4) +
						select(0.0, 0.65, mTL != 4) + select(0.0, 0.65, mTR != 4) +
						select(0.0, 0.65, mBL != 4) + select(0.0, 0.65, mBR != 4);
					edgeCoverage = smoothstep(0.14, 0.72, weightedDiff / 3.3);
				}
			}

			// 2-sided foliage occlusion suppression (smooth coverage, zero sticker halo).
			if (!isCharacter && depthEdge > 0.001) {
				let folOcclCount =
					select(0.0, 1.0, mL == 3 && dML < dMC - 0.015) +
					select(0.0, 1.0, mR == 3 && dMR < dMC - 0.015) +
					select(0.0, 1.0, mU == 3 && dTC < dMC - 0.015) +
					select(0.0, 1.0, mD == 3 && dBC < dMC - 0.015);
				if (folOcclCount > 0.0) {
					depthEdge *= mix(1.0, min(u.matWeights.w, 0.06), smoothstep(0.0, 1.5, folOcclCount));
				}
			}

			let matWeight = select(
				select(u.matWeights.z, u.matWeights.y, isBuilding),
				u.matWeights.x,
				isCharacter
			);
			let rawEdge = max(max(depthEdge, normalCrease * u.fadeAndNormal.z), edgeCoverage * 0.90);

			if (rawEdge > 0.001) {
				// Distance taper: near 1.15-1.35px -> mid 0.85-1.05px -> far 0%.
				let strokeTaper = mix(1.12, 0.88, smoothstep(10.0, 52.0, zMeters));
				let brushNoise = valueNoise(px / 48.0);
				let brushPressure = mix(u.brushParams.x, u.brushParams.y, brushNoise);

				let cMax = max(baseColor.r, max(baseColor.g, baseColor.b));
				let cMin = min(baseColor.r, min(baseColor.g, baseColor.b));
				let sat = select(0.0, (cMax - cMin) / cMax, cMax > 1e-4);
				let vfxBright = smoothstep(0.88, 0.98, cMax) * smoothstep(0.50, 0.72, sat) * smoothstep(0.50, 0.70, calcLuma(baseColor));
				let emissiveGuard = 1.0 - vfxBright;

				let maxAlpha = select(u.toneParams.w, max(u.toneParams.w, 0.88), isCharacter);
				inkAlpha = clamp(
					rawEdge * matWeight * distFade * strokeTaper * brushPressure * emissiveGuard * (1.0 - mistFactor) * maxAlpha,
					0.0,
					maxAlpha
				);
			}
		}

		// --- Section 2.4.B: Soft Contact Shadow under character feet & vertical pillar bases (0 extra passes) ---
		if (isGroundFloor) {
			let zScale = clamp(12.0 / max(zMeters, 2.5), 0.48, 1.38);
			// Cheap 3-tap upward probe catches character feet (<0.5% screen pixels) and pillar bases cleanly.
			let pC = loadNM(coord + vec2i(0, i32(round(-4.0 * zScale))), nmScale, nmDims);
			let pL = loadNM(coord + vec2i(i32(round(-4.5 * zScale)), i32(round(-3.5 * zScale))), nmScale, nmDims);
			let pR = loadNM(coord + vec2i(i32(round(4.5 * zScale)), i32(round(-3.5 * zScale))), nmScale, nmDims);
			let mpC = decodeMatClass(pC.b);
			let mpL = decodeMatClass(pL.b);
			let mpR = decodeMatClass(pR.b);

			let nearChar = mU == 4 || mL == 4 || mR == 4 || mD == 4 || mpC == 4 || mpL == 4 || mpR == 4;
			var charCov = 0.0;
			if (nearChar) {
				var charAcc = 0.0;
				var wTot = 0.0;
				var cOff = array<vec2f, 9>(
					vec2f(0.0, -1.5), vec2f(-3.5, -1.5), vec2f(3.5, -1.5),
					vec2f(0.0, -4.0), vec2f(-6.0, -3.5), vec2f(6.0, -3.5),
					vec2f(0.0, -7.0), vec2f(-4.0, -6.5), vec2f(4.0, -6.5)
				);
				var cW = array<f32, 9>(
					1.00, 0.85, 0.85,
					0.95, 0.65, 0.65,
					0.70, 0.50, 0.50
				);
				for (var k: i32 = 0; k < 9; k++) {
					let oc = coord + vec2i(round(cOff[k] * zScale));
					let nmK = loadNM(oc, nmScale, nmDims);
					let wK = cW[k];
					wTot += wK;
					if (decodeMatClass(nmK.b) == 4) {
						let zK = loadDepthMeters(oc, depthScale, depthDims);
						let dz = abs(zMeters - zK);
						if (dz < 1.35) {
							charAcc += wK * (1.0 - smoothstep(0.35, 1.35, dz));
						}
					}
				}
				charCov = smoothstep(0.03, 0.30, charAcc / max(wTot, 1.0)) * u.fadeAndNormal.w;
			}

			var pilCov = 0.0;
			let nearBld = mU == 2 || mL == 2 || mR == 2 || mpC == 2;
			if (nearBld && charCov < u.camUpAndPillar.w) {
				var pilAcc = 0.0;
				var pOff = array<vec2f, 4>(
					vec2f(0.0, -1.5), vec2f(-2.5, -1.5), vec2f(2.5, -1.5), vec2f(0.0, -3.8)
				);
				var pW = array<f32, 4>(1.0, 0.78, 0.78, 0.72);
				for (var k: i32 = 0; k < 4; k++) {
					let oc = coord + vec2i(round(pOff[k] * zScale));
					let nmK = loadNM(oc, nmScale, nmDims);
					if (decodeMatClass(nmK.b) == 2) {
						let nyK = abs(viewNormalWorldY(octDecode(nmK.rg)));
						if (nyK < 0.45) {
							let zK = loadDepthMeters(oc, depthScale, depthDims);
							let dz = abs(zMeters - zK);
							if (dz < 0.90) {
								let dMatch = 1.0 - smoothstep(0.22, 0.90, dz);
								let vMask = 1.0 - smoothstep(0.28, 0.45, nyK);
								pilAcc += pW[k] * dMatch * vMask;
							}
						}
					}
				}
				pilCov = smoothstep(0.06, 0.55, pilAcc / 3.28) * u.camUpAndPillar.w;
			}

			if (charCov > 0.001 || pilCov > 0.001) {
				let cFade = (1.0 - smoothstep(28.0, 45.0, zMeters)) * (1.0 - mistFactor);
				contactShadow = clamp(max(charCov, pilCov) * cFade, 0.0, 0.38);
			}
		}
	}

	// Apply Selective Lacquer Saturation BEFORE mist and sepia ink (Sky/Mist/Ink remain exempt).
	var worldColor = applySelectiveLacquerSaturation(baseColor, matClass);

	// Apply warm sepia Soft Contact Shadow on ground/floor around feet & pillar bases.
	if (contactShadow > 0.001) {
		worldColor = mix(worldColor, CONTACT_SEPIA, contactShadow);
	}

	// Composite Height-Aware Tam Vien mist, then AA wet-brush sepia ink.
	var shaded = mix(worldColor, u.mistColorAndPad.rgb, mistFactor);
	if (inkAlpha > 0.001) {
		let softEdgeInk = mix(shaded * 0.25, u.inkAndFloor.rgb, 0.75);
		let effectiveInk = mix(softEdgeInk, u.inkAndFloor.rgb, smoothstep(0.0, 0.45, inkAlpha));
		shaded = mix(shaded, effectiveInk, inkAlpha);
	}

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

	// Synchronized Day (#F2ECE0) / Sunset (#E6CBA8) / Night (#2D3542) / Dungeon (#2E2823) mist colors.
	const mix1 = ( a: number, b: number, t: number ) => a + (b - a) * t;
	const mR = mix1( mix1( 0.176, mix1( 0.949, 0.902, duskFactor ), dayFactor ), 0.180, dungeonFactor );
	const mG = mix1( mix1( 0.208, mix1( 0.925, 0.796, duskFactor ), dayFactor ), 0.157, dungeonFactor );
	const mB = mix1( mix1( 0.259, mix1( 0.878, 0.659, duskFactor ), dayFactor ), 0.137, dungeonFactor );

	// Camera basis & ground reference height in meters (zero-allocation scalar math).
	const aspect = Math.max( 1, width ) / Math.max( 1, height );
	let fx = 0, fy = 0, fz = 1;
	let rx = 1, ry = 0, rz = 0;
	let ux = 0, uy = 1, uz = 0;
	let tanY = Math.tan( Math.PI / 6 ), tanX = tanY * aspect;
	let camPosYMeters = 0, groundRefYMeters = 0;
	if ( camera ) {
		try {
			const basis = cameraBasis( camera );
			fx = basis.forward[0];
			fy = basis.forward[1];
			fz = basis.forward[2];
			rx = basis.right[0];
			ry = basis.right[1];
			rz = basis.right[2];
			ux = basis.up[0];
			uy = basis.up[1];
			uz = basis.up[2];
		} catch {
			// Degenerate eye==target fallback.
		}
		if ( Number.isFinite( camera.fov ) && camera.fov > 0 && camera.fov < Math.PI ) {
			const t = projectionTangents( camera, aspect );
			tanX = t.tanX;
			tanY = t.tanY;
		}
		camPosYMeters = camera.eye[1] / WORLD_UNITS_PER_METER;
		groundRefYMeters = (camera.target[1] - (camera.follow ? FOLLOW_CAMERA_LIFT_UNITS : 0)) / WORLD_UNITS_PER_METER;
	}

	let idx = 0;
	const put4 = ( a: number, b: number, c: number, d: number ) => {
		out[idx++] = a;
		out[idx++] = b;
		out[idx++] = c;
		out[idx++] = d;
	};
	put4( nearM, farM, 1 / Math.max( 1, width ), 1 / Math.max( 1, height ) );
	put4( cfg.inkColor[0], cfg.inkColor[1], cfg.inkColor[2], cfg.blackFloor );
	put4( cfg.whiteCeiling, cfg.saturationScale, cfg.paperGrainAmp, cfg.maxInkAlpha );
	put4( cfg.depthEdgeLow, cfg.depthEdgeHigh, cfg.normalEdgeLow, cfg.normalEdgeHigh );
	put4( cfg.characterInkWeight, cfg.buildingInkWeight, cfg.terrainInkWeight, cfg.foliageInkWeight );
	put4( cfg.edgeFadeStart, cfg.edgeFadeEnd, cfg.normalEdgeWeight, cfg.charContactShadow );
	put4( cfg.brushPressureMin, cfg.brushPressureMax, dayFactor, duskFactor );
	put4( cfg.mistStart, cfg.mistMid, cfg.mistEnd, cfg.mistMax );
	put4( mR, mG, mB, dungeonFactor );
	put4( fx, fy, fz, camPosYMeters );
	put4( rx * tanX, ry * tanX, rz * tanX, groundRefYMeters );
	put4( ux * tanY, uy * tanY, uz * tanY, cfg.pillarContactShadow );
	put4( cfg.lacquerRedSat, cfg.lacquerGoldSat, cfg.lacquerBlueSat, cfg.lacquerSkinWoodSat );
	put4( cfg.lacquerGreenSat, cfg.foliageMistFloor, cfg.highMistFloor, uy );
}

/*
================
createVisualStyle

Owns the scene colour intermediate, the MRT normalMat target (rgba8unorm,
plus transient 4x msaaNormalMat when MSAA 4x is active), the uniform buffer,
and lazy 1-pass composite pipelines for "muc-mai" and "anime". prepare() at
"default" owns nothing, compiles nothing, and returns undefined.
================
*/
export function createVisualStyle(
	device: GPUDevice,
	format: GPUTextureFormat,
	retire: Retire = destroyNow,
	config: MucMaiConfig = MUC_MAI_DEFAULTS,
	animeConfig: MucMaiConfig = ANIME_DEFAULTS
) {
	let mucMaiPipeline: GPURenderPipeline | null = null;
	let animePipeline: GPURenderPipeline | null = null;
	const uniformData = new Float32Array( UNIFORM_FLOATS );
	const uploadedUniforms = new Float32Array( UNIFORM_FLOATS );
	let uniformDirty = true;

	const ensurePipeline = ( style: "muc-mai" | "anime" ): GPURenderPipeline => {
		if ( style === "anime" ) {
			if ( !animePipeline ) {
				const compositeModule = device.createShaderModule( {
					label: "visual-style-anime-composite",
					code: ANIME_COMPOSITE_WGSL
				} );
				animePipeline = device.createRenderPipeline( {
					label: "visual-style-anime-composite",
					layout: "auto",
					vertex: { module: compositeModule, entryPoint: "vs" },
					fragment: { module: compositeModule, entryPoint: "fs", targets: [ { format } ] },
					primitive: { topology: "triangle-list" }
				} );
			}
			return animePipeline;
		}
		if ( !mucMaiPipeline ) {
			const compositeModule = device.createShaderModule( {
				label: "visual-style-muc-mai-composite",
				code: MUC_MAI_COMPOSITE_WGSL
			} );
			mucMaiPipeline = device.createRenderPipeline( {
				label: "visual-style-muc-mai-composite",
				layout: "auto",
				vertex: { module: compositeModule, entryPoint: "vs" },
				fragment: { module: compositeModule, entryPoint: "fs", targets: [ { format } ] },
				primitive: { topology: "triangle-list" }
			} );
		}
		return mucMaiPipeline;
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
		boundPipeline: GPURenderPipeline | null = null,
		width = 0,
		height = 0,
		normalWidth = 0,
		normalHeight = 0,
		normalMsaa = false,
		disposed = false;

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
		boundPipeline = null;
		width =
			height =
			normalWidth =
			normalHeight =
				0;
		normalMsaa = false;
	}

	function clearAll() {
		clearTextures();
		if ( uniformBuffer ) retire( uniformBuffer );
		uniformBuffer = null;
		uniformDirty = true;
	}

	return {
		prepare(
			w: number,
			h: number,
			style: VisualStyle | undefined,
			camera?: WorldCamera,
			skyTint?: readonly [number, number, number],
			sceneW: number = w,
			sceneH: number = h,
			msaa = false,
			diffuseTint?: readonly [number, number, number],
			skyTimeOfDay?: number
		): VisualStyleDraw | undefined {
			if ( disposed ) throw Error( "Visual style owner disposed" );
			if ( !style || style === "default" ) {
				clearAll();
				return;
			}
			const activePipeline = ensurePipeline( style );
			if ( !uniformBuffer ) {
				uniformBuffer = device.createBuffer( {
					label: "visual-style-uniforms",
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
			if ( bindingsDirty || boundPipeline !== activePipeline ) {
				compositeBinding = null;
				boundDepth = null;
				boundPipeline = null;
			}
			if ( style === "anime" ) {
				packAnimeUniforms( uniformData, w, h, camera, skyTint, diffuseTint, animeConfig, skyTimeOfDay );
			} else {
				packMucMaiUniforms( uniformData, w, h, camera, skyTint, diffuseTint, config );
			}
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
				encode( encoder, output, depth, timing?: GpuTimingFrame ) {
					if (
						disposed || epoch !== target || nmEpoch !== normalMatTarget ||
						!view || !normalMatView || !uniformBuffer
					) {
						throw Error( "Stale visual style target" );
					}
					if ( !compositeBinding || boundDepth !== depth || boundPipeline !== activePipeline ) {
						compositeBinding = device.createBindGroup( {
							layout: activePipeline.getBindGroupLayout( 0 ),
							entries: [
								{ binding: 0, resource: view },
								{ binding: 1, resource: depth },
								{ binding: 2, resource: normalMatView },
								{ binding: 3, resource: { buffer: uniformBuffer } }
							]
						} );
						boundDepth = depth;
						boundPipeline = activePipeline;
					}

					const compositePass = encoder.beginRenderPass( {
						label: "visual-style-composite",
						timestampWrites: timing?.pass( "visual-style-composite" ),
						colorAttachments: [ { view: output, loadOp: "clear", storeOp: "store" } ]
					} );
					compositePass.setPipeline( activePipeline );
					compositePass.setBindGroup( 0, compositeBinding );
					compositePass.draw( 3 );
					compositePass.end();
				}
			};
		},

		dispose() {
			if ( disposed ) return;
			disposed = true;
			clearAll();
			mucMaiPipeline = null;
			animePipeline = null;
		}
	};
}
