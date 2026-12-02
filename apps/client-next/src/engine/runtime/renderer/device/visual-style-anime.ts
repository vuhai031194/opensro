/*
===========================================================================

visual-style-anime.ts - Anime v1 1-pass composite WGSL, defaults & uniform packer

Port-only, not native. Owned by device/device.ts alongside visual-style.ts.
Implements Docs/Art/anime-look-v1.md sections 2.1, 2.2 & 3.4:
  - Strictly 1 fullscreen pass (zero screen-space bilateral/cleanse).
  - Selective Anime Saturation (smooth HSV smoothstep transitions, 0 banding).
  - Cool Contact Shadow (#445078 Day, 4-state synced, <40m).
  - Height-Aware Atmospheric Mist (28/100/280m, 0.62 max, canopy <= 45%).
  - Material-tinted 3x3 Subpixel AA Cel Outline (foliage <= 0.06, 0 sticker).
  - Clean Anime Tone Control (world minL >= 18/255, whiteCeiling 0.985, 0 grain).

===========================================================================
*/
import type { WorldCamera } from "@/engine/contracts/scene";
import { cameraBasis, projectionTangents } from "@/engine/foundation/rendering/world-math";
import type { MucMaiConfig } from "./visual-style";

const WORLD_UNITS_PER_METER = 10.0;
const FOLLOW_CAMERA_LIFT_UNITS = 14.2;
const DEFAULT_SKY_TINT: readonly [number, number, number] = [ 0.78, 0.82, 0.86 ];
const DEFAULT_DIFFUSE_TINT: readonly [number, number, number] = [ 0.58, 0.56, 0.52 ];

// Art Direction Anime v1 defaults (Docs/Art/anime-look-v1.md sections 2.1, 2.2, 3.4).
export const ANIME_DEFAULTS: MucMaiConfig = Object.freeze( {
	inkColor: [ 0.1686, 0.1451, 0.2275 ] as const, // Indigo-brown #2B253A (Day base)
	blackFloor: 0.042,
	whiteCeiling: 0.985,
	saturationScale: 0.88, // Clean stone/wall/plaza baseline (0.82-0.94, S_out <= 0.26)
	lacquerRedSat: 1.15, // Vermilion red (1.10-1.20, S_out <= 0.88)
	lacquerGoldSat: 1.13, // Gold dragon & trims (1.08-1.18, S_out <= 0.86)
	lacquerBlueSat: 1.13, // Glazed blue roof & water (1.08-1.18, S_out <= 0.82)
	lacquerSkinWoodSat: 1.02, // Character skin & warm wood (0.96-1.06, S_out <= 0.65)
	lacquerGreenSat: 1.18, // Fresh Ghibli/Genshin grass & foliage (1.12-1.24, S_out <= 0.78)
	depthEdgeLow: 0.022,
	depthEdgeHigh: 0.105,
	normalEdgeLow: 0.14,
	normalEdgeHigh: 0.38,
	normalEdgeWeight: 0.82,
	characterInkWeight: 1.0,
	buildingInkWeight: 0.80, // 0.75-0.85
	terrainInkWeight: 0.30, // 0.25-0.35
	foliageInkWeight: 0.04, // <= 0.06
	maxInkAlpha: 0.84,
	edgeFadeStart: 50.0,
	edgeFadeEnd: 105.0,
	brushPressureMin: 0.94, // +/-6% clean anime stroke
	brushPressureMax: 1.06,
	mistStart: 28.0,
	mistMid: 100.0,
	mistEnd: 280.0,
	mistMax: 0.62,
	foliageMistFloor: 0.34, // 0.30-0.38 (canopyToBaseRatio <= 45%)
	highMistFloor: 0.39, // 0.36-0.42 elevated mist attenuation
	charContactShadow: 0.36, // 0.32-0.40 character foot cool contact shadow
	pillarContactShadow: 0.21, // 0.18-0.24 pillar base cool contact shadow
	paperGrainAmp: 0.0 // 0.000: strictly zero Xuan paper grain in Anime mode
} );

export const ANIME_COMPOSITE_WGSL = `
struct AnimeUniforms {
	cameraParams: vec4f,         // nearM, farM, invW, invH
	inkAndFloor: vec4f,          // baseOutlineRgb (4-state synced, Day #2B253A), blackFloor (0.042)
	toneParams: vec4f,           // whiteCeiling (0.985), stoneSatScale (0.88), paperGrainAmp (0.0), maxInkAlpha
	edgeThresholds: vec4f,       // depthEdgeLow, depthEdgeHigh, normalEdgeLow, normalEdgeHigh
	matWeights: vec4f,           // charW (1.0), bldW (0.80), terrW (0.30), folW (0.04)
	fadeAndNormal: vec4f,        // edgeFadeStart (50m), edgeFadeEnd (105m), normalEdgeWeight (0.82), charContact (0.36)
	brushParams: vec4f,          // pressureMin (0.94), pressureMax (1.06), dayFactor, duskFactor
	mistParams: vec4f,           // mistStart (28m), mistMid (100m), mistEnd (280m), mistMax (0.62)
	mistColorAndPad: vec4f,      // mistColor.rgb (Day #DCEEFF), dungeonFactor
	camForwardAndPosY: vec4f,    // camForward.xyz (unit), camPosYMeters
	camRightAndGroundY: vec4f,   // (camRight * tanX).xyz, groundRefYMeters
	camUpAndPillar: vec4f,       // (camUp * tanY).xyz, pillarContact (0.21)
	animeSat1: vec4f,            // redSat (1.15), goldSat (1.13), blueSat (1.13), skinWoodSat (1.02)
	animeSat2: vec4f,            // greenSat (1.18), foliageMistFloor (0.34), highMistFloor (0.39), camUpUnitY
};

@group(0) @binding(0) var sourceColor: texture_2d<f32>;
@group(0) @binding(1) var sourceDepth: texture_depth_2d;
@group(0) @binding(2) var normalMatTex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> u: AnimeUniforms;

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

// Section 2.2: Selective Anime Saturation (smoothstep +/-10 deg Hue, +/-0.08 Sat, zero hard branches -> zero banding).
fn applySelectiveAnimeSaturation(rgbIn: vec3f, matClass: i32) -> vec3f {
	let c = clamp(rgbIn, vec3f(0.0), vec3f(1.0));
	let hsv = rgbToHsv(c);
	let h = hsv.x;
	let s = hsv.y;
	let v = hsv.z;

	let stoneBase = u.toneParams.y;
	let isStoneClass = matClass == 1 || matClass == 2;
	let neutralStoneW = select(0.0, 1.0 - smoothstep(0.18, 0.30, s), isStoneClass);

	// Smooth HSV material bands matching Docs/Art/anime-look-v1.md section 2.2.
	let redW = hueRangeWeight(h, 6.0, 16.0, 10.0) * smoothstep(0.17, 0.33, s);
	let goldW = hueRangeWeight(h, 45.0, 13.0, 10.0) * smoothstep(0.16, 0.32, s);
	// Confine glazed blue boost strictly to cerulean/teal-azure roof & water (H ~180-212 deg) so lavender stone shadows (~228-255 deg) stay unboosted.
	let blueW = hueRangeWeight(h, 196.0, 16.0, 10.0) * smoothstep(0.10, 0.24, s);
	let greenGate = select(0.55, 1.0, matClass == 1 || matClass == 3);
	let greenW = hueRangeWeight(h, 112.0, 46.0, 10.0) * smoothstep(0.08, 0.22, s) * greenGate;
	let skinWoodW = hueRangeWeight(h, 26.0, 12.0, 10.0)
		* smoothstep(0.08, 0.20, s)
		* (1.0 - smoothstep(0.46, 0.58, s))
		* select(0.65, 1.0, matClass == 4);

	var targetScale = 1.0;
	var satCap = 0.88;
	targetScale = mix(targetScale, u.animeSat2.x, greenW);
	satCap = mix(satCap, 0.78, greenW);
	targetScale = mix(targetScale, u.animeSat1.w, skinWoodW);
	satCap = mix(satCap, 0.65, skinWoodW);
	targetScale = mix(targetScale, u.animeSat1.z, blueW);
	satCap = mix(satCap, 0.82, blueW);
	targetScale = mix(targetScale, u.animeSat1.y, goldW);
	satCap = mix(satCap, 0.86, goldW);
	targetScale = mix(targetScale, u.animeSat1.x, redW);
	satCap = mix(satCap, 0.88, redW);

	// Keep bright neutral plaza stone / walls calm (S_out <= 0.26) while preserving subtle cool lavender shadows (H ~222-264).
	let coolShadowKeep = hueRangeWeight(h, 242.0, 22.0, 10.0) * (1.0 - smoothstep(0.52, 0.74, v));
	let stoneCalmW = neutralStoneW * (1.0 - max(max(redW, blueW), coolShadowKeep * 0.90));
	targetScale = mix(targetScale, stoneBase, stoneCalmW);
	satCap = mix(satCap, 0.24, stoneCalmW);

	// Smooth chroma lift strictly for glazed blue roof tiles / water (excludes cool stone shadows via 1.0 - coolShadowKeep).
	let blueTileBoost = select(
		0.0,
		0.28 * blueW * (1.0 - coolShadowKeep) * smoothstep(0.12, 0.24, s),
		matClass == 2 || matClass == 5
	);
	let redLanternBoost = select(0.0, 0.06 * redW * smoothstep(0.24, 0.42, s), matClass == 2 || matClass == 4);
	let newS = min(clamp(s * targetScale + blueTileBoost + redLanternBoost, 0.0, 1.0), satCap);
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
	return vn.y * u.animeSat2.w - vn.z * u.camForwardAndPosY.y;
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

fn coolContactColor() -> vec3f {
	let dayF = u.brushParams.z;
	let duskF = u.brushParams.w;
	let dungeonF = u.mistColorAndPad.w;
	let dayC = vec3f(0.2667, 0.3137, 0.4706);     // #445078
	let sunsetC = vec3f(0.3216, 0.2314, 0.3765);  // #523B60
	let nightC = vec3f(0.0863, 0.1255, 0.2353);   // #16203C
	let dungeonC = vec3f(0.1020, 0.0941, 0.1882); // #1A1830
	return mix(mix(nightC, mix(dayC, sunsetC, duskF), dayF), dungeonC, dungeonF);
}

// Section 3.4.5: Clean Anime Tone Control (blackFloor = 0.042 indigo lift, world minL >= 18/255, whiteCeiling = 0.985, paperGrainAmp = 0.000).
fn applyAnimeTone(colIn: vec3f) -> vec3f {
	let blackFloor = u.inkAndFloor.w;
	let whiteCeil = u.toneParams.x;
	let floorTint = max(
		vec3f(blackFloor * 0.92, blackFloor * 0.96, blackFloor * 1.14),
		vec3f(0.068, 0.072, 0.114)
	);
	let ceilTint = vec3f(whiteCeil, whiteCeil, whiteCeil);
	let mapped = floorTint + clamp(colIn, vec3f(0.0), vec3f(1.0)) * (ceilTint - floorTint);
	return clamp(mapped, floorTint, ceilTint);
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

	// Fast early-out for Sky (matClass == 0): preserve exact Shinkai sky palette, 0 outline/mist/grain.
	if (matClass == 0) {
		return vec4f(applyAnimeTone(baseColor), 1.0);
	}

	let zMeters = select(exp2(dMC), u.cameraParams.y, dMC > 11.5);
	let isTerrain = matClass == 1;
	let isBuilding = matClass == 2;
	let isFoliage = matClass == 3;
	let isCharacter = matClass == 4;
	let isWater = matClass == 5;
	let isVfx = matClass == 6;

	// --- Section 3.4.3: Height-Aware Atmospheric Mist (28/100/280m, <28m = 0%, canopy <= 45%) ---
	let ndc = vec2f(v.uv.x * 2.0 - 1.0, 1.0 - v.uv.y * 2.0);
	let rayVec = u.camForwardAndPosY.xyz + ndc.x * u.camRightAndGroundY.xyz + ndc.y * u.camUpAndPillar.xyz;
	let relY = (u.camForwardAndPosY.w + rayVec.y * zMeters) - u.camRightAndGroundY.w;

	let mistStart = u.mistParams.x;
	let mistMid = u.mistParams.y;
	let mistEnd = u.mistParams.z;
	let mistMax = u.mistParams.w;
	let outdoorDay = u.brushParams.z * (1.0 - u.mistColorAndPad.w);
	let nearStrength = mix(0.10, 0.17, outdoorDay);
	let tNear = smoothstep(mistStart, mistMid, zMeters) * nearStrength;
	let tFar = smoothstep(mistMid, mistEnd, zMeters) * (mistMax - nearStrength);

	// Hug valley/hill bases (relY <= 2.5m), attenuate elevated canopies to <= 45% (foliage 0.34, high 0.39), open 100-220m.
	let heightRise = select(smoothstep(2.5, 12.0, relY), smoothstep(1.5, 6.0, relY), isFoliage);
	let midFloor = select(u.animeSat2.z, u.animeSat2.y, isFoliage);
	let midHeightAtten = mix(1.0, midFloor, heightRise);
	let farOpen = smoothstep(100.0, 220.0, zMeters);
	let heightAttenNear = mix(midHeightAtten, 0.96, farOpen);
	let heightAttenFar = mix(midHeightAtten, 0.96, 0.25 + 0.75 * farOpen);
	let horizonBand = mix(0.92, 1.00, smoothstep(0.75, 0.34, v.uv.y) * smoothstep(0.05, 0.26, v.uv.y));
	let mistFactor = clamp((tNear * heightAttenNear + tFar * heightAttenFar) * horizonBand, 0.0, mistMax);

	// --- Section 3.4.2 & 3.4.4: 3x3 Subpixel AA Cel Outline + Cool Contact Shadow ---
	var inkAlpha = 0.0;
	var contactShadow = 0.0;
	let distFade = 1.0 - smoothstep(u.fadeAndNormal.x, u.fadeAndNormal.y, zMeters);

	// Foliage (3), Water (5), VFX (6) skip neighbor outline loops (foliage outline <= 0.06 -> 0.0, zero sticker border).
	if (!isWater && !isVfx && !isFoliage && (distFade > 0.001 || ((isTerrain || isBuilding) && zMeters < 40.0))) {
		let nC = octDecode(nmMC.rg);
		let worldNY = viewNormalWorldY(nC);
		let isGroundFloor = (isTerrain || (isBuilding && worldNY > 0.72)) && zMeters < 40.0;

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
				if (nearJump > 0.038) {
					let nL = octDecode(nmML.rg);
					let nR = octDecode(nmMR.rg);
					let nU = octDecode(nmTC.rg);
					let nD = octDecode(nmBC.rg);
					let contSlope = smoothstep(0.92, 0.985, min(min(dot(nC, nL), dot(nC, nR)), min(dot(nC, nU), dot(nC, nD))));
					let cardGrad = length(vec2f(dMR - dML, dBC - dTC)) * 0.5;
					let smallJump = 1.0 - smoothstep(0.065, 0.14, cardGrad);
					let flatGuard = mix(1.0, 0.20, contSlope * smallJump);
					depthEdge = smoothstep(0.042, 0.17, nearJump) * flatGuard;
				}
			} else {
				let dTL = loadLogDepth(coord + vec2i(-1, -1), depthScale, depthDims);
				let dTR = loadLogDepth(coord + vec2i(1, -1), depthScale, depthDims);
				let dBL = loadLogDepth(coord + vec2i(-1, 1), depthScale, depthDims);
				let dBR = loadLogDepth(coord + vec2i(1, 1), depthScale, depthDims);
				let gxD = (-dTL - 2.0 * dML - dBL + dTR + 2.0 * dMR + dBR) * 0.25;
				let gyD = (-dTL - 2.0 * dTC - dTR + dBL + 2.0 * dBC + dBR) * 0.25;
				let gradDepth = length(vec2f(gxD, gyD));

				let nearTighten = mix(0.88, 1.0, smoothstep(6.0, 12.0, zMeters));
				let midThin = mix(1.0, 1.22, smoothstep(12.0, 50.0, zMeters));
				let dScale = nearTighten * midThin;
				depthEdge = smoothstep(u.edgeThresholds.x * dScale, u.edgeThresholds.y * dScale, gradDepth);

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
						ndL *= select(1.0, 0.16, flatL);
						ndR *= select(1.0, 0.16, flatR);
						ndU *= select(1.0, 0.52, flatU);
						ndD *= select(1.0, 0.16, flatD);
					}
					let normalDiff = max(max(ndL, ndR), max(ndU, ndD));
					let grazingGuard = 1.0 - smoothstep(0.68, 0.94, 1.0 - abs(nC.z)) * 0.52;
					normalCrease = smoothstep(u.edgeThresholds.z, u.edgeThresholds.w, normalDiff * grazingGuard);
				}

				// 3x3 Subpixel AA Coverage on Character silhouette (4 cardinal 1.0 + 4 diagonal 0.65).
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

			// 2-sided foliage occlusion suppression (zero sticker halo on buildings/ground behind leaves).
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
				// Clean anime taper: 1.00-1.25px near (<12m) -> 0.75-0.95px mid -> fades 50-105m; +/-6% pressure.
				let strokeTaper = mix(1.06, 0.84, smoothstep(12.0, 50.0, zMeters));
				let brushNoise = valueNoise(px / 52.0);
				let brushPressure = mix(u.brushParams.x, u.brushParams.y, brushNoise);

				let cMax = max(baseColor.r, max(baseColor.g, baseColor.b));
				let cMin = min(baseColor.r, min(baseColor.g, baseColor.b));
				let sat = select(0.0, (cMax - cMin) / cMax, cMax > 1e-4);
				let vfxBright = smoothstep(0.88, 0.98, cMax) * smoothstep(0.50, 0.72, sat) * smoothstep(0.50, 0.70, calcLuma(baseColor));
				let emissiveGuard = 1.0 - vfxBright;

				let maxAlpha = select(u.toneParams.w, max(u.toneParams.w, 0.86), isCharacter);
				inkAlpha = clamp(
					rawEdge * matWeight * distFade * strokeTaper * brushPressure * emissiveGuard * (1.0 - mistFactor) * maxAlpha,
					0.0,
					maxAlpha
				);
			}
		}

		// --- Section 3.4.2: Cool Contact Shadow (#445078 Day, synced 4 states, <40m) ---
		if (isGroundFloor) {
			let zScale = clamp(12.0 / max(zMeters, 2.5), 0.48, 1.38);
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
			let nearBld =
				(mU == 2 && abs(viewNormalWorldY(octDecode(nmTC.rg))) < 0.55) ||
				(mpC == 2 && abs(viewNormalWorldY(octDecode(pC.rg))) < 0.55) ||
				(mL == 2 && abs(viewNormalWorldY(octDecode(nmML.rg))) < 0.55) ||
				(mR == 2 && abs(viewNormalWorldY(octDecode(nmMR.rg))) < 0.55) ||
				(mpL == 2 && abs(viewNormalWorldY(octDecode(pL.rg))) < 0.55) ||
				(mpR == 2 && abs(viewNormalWorldY(octDecode(pR.rg))) < 0.55);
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
				let cFade = (1.0 - smoothstep(26.0, 40.0, zMeters)) * (1.0 - mistFactor);
				contactShadow = clamp(max(charCov, pilCov) * cFade, 0.0, 0.40);
			}
		}
	}

	// Selective Anime Saturation BEFORE mist & cel outline (Sky/Mist/Outline exempt).
	var worldColor = applySelectiveAnimeSaturation(baseColor, matClass);

	// Apply Cool Contact Shadow on ground/floor under feet & pillar bases.
	if (contactShadow > 0.001) {
		worldColor = mix(worldColor, coolContactColor(), contactShadow);
	}

	// Composite Height-Aware Atmospheric Mist, then material-tinted AA Cel Outline.
	var shaded = mix(worldColor, u.mistColorAndPad.rgb, mistFactor);
	if (inkAlpha > 0.001) {
		let outlineRgb = mix(shaded * 0.28, u.inkAndFloor.rgb, 0.72);
		shaded = mix(shaded, outlineRgb, inkAlpha);
	}

	return vec4f(applyAnimeTone(shaded), 1.0);
}
`;

function clamp01( v: number ): number {
	return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstepJs( e0: number, e1: number, x: number ): number {
	const t = clamp01( (x - e0) / (e1 - e0) );
	return t * t * (3 - 2 * t);
}

export function packAnimeUniforms(
	out: Float32Array,
	width: number,
	height: number,
	camera: WorldCamera | undefined,
	skyTint: readonly [number, number, number] | undefined,
	diffuseTint: readonly [number, number, number] | undefined,
	cfg: MucMaiConfig,
	skyTimeOfDay?: number
) {
	const nearM = Math.max( 0.01, (camera?.near ?? 1) / WORLD_UNITS_PER_METER );
	const farM = Math.max( nearM + 1, (camera?.far ?? 3500) / WORLD_UNITS_PER_METER );
	const sky = skyTint ?? DEFAULT_SKY_TINT;
	const diff = diffuseTint ?? DEFAULT_DIFFUSE_TINT;
	const skyL = 0.299 * sky[0] + 0.587 * sky[1] + 0.114 * sky[2];
	const diffL = 0.299 * diff[0] + 0.587 * diff[1] + 0.114 * diff[2];
	let dayFactor: number;
	let duskFactor: number;
	if ( skyTimeOfDay !== undefined && Number.isFinite( skyTimeOfDay ) ) {
		const sunElev = Math.sin( (skyTimeOfDay - 0.25) * Math.PI * 2 );
		dayFactor = smoothstepJs( -0.22, 0.08, sunElev );
		const twilightBand = (1 - smoothstepJs( 0.06, 0.34, Math.abs( sunElev ) )) *
			smoothstepJs( -0.26, -0.04, sunElev );
		duskFactor = clamp01( twilightBand * Math.max( dayFactor, 0.35 ) );
	} else {
		dayFactor = smoothstepJs( 0.05, 0.17, Math.max( skyL, diffL * 1.45 ) );
		duskFactor = clamp01(
			clamp01( (sky[0] - sky[2] + 0.02) * 3.8 ) *
				smoothstepJs( 0.07, 0.24, skyL ) *
				(1 - smoothstepJs( 0.50, 0.76, skyL )) *
				dayFactor * 1.25
		);
	}
	const dungeonFactor = 1 - smoothstepJs( 0.005, 0.04, diffL );

	// Section 2.1 synchronized Anime mist (#DCEEFF / #F6B896 / #24355C / #23213B)
	// and base outline (#2B253A / #3A2436 / #171B2E / #1B192E).
	const mix1 = ( a: number, b: number, t: number ) => a + (b - a) * t;
	const mR = mix1( mix1( 0.1412, mix1( 0.8627, 0.9647, duskFactor ), dayFactor ), 0.1373, dungeonFactor );
	const mG = mix1( mix1( 0.2078, mix1( 0.9333, 0.7216, duskFactor ), dayFactor ), 0.1294, dungeonFactor );
	const mB = mix1( mix1( 0.3608, mix1( 1.0000, 0.5882, duskFactor ), dayFactor ), 0.2314, dungeonFactor );

	const iR = mix1( mix1( 0.0902, mix1( cfg.inkColor[0], 0.2275, duskFactor ), dayFactor ), 0.1059, dungeonFactor );
	const iG = mix1( mix1( 0.1059, mix1( cfg.inkColor[1], 0.1412, duskFactor ), dayFactor ), 0.0980, dungeonFactor );
	const iB = mix1( mix1( 0.1804, mix1( cfg.inkColor[2], 0.2118, duskFactor ), dayFactor ), 0.1804, dungeonFactor );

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
	put4( iR, iG, iB, cfg.blackFloor );
	put4( cfg.whiteCeiling, cfg.saturationScale, 0.0, cfg.maxInkAlpha );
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
