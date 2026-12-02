/*
===========================================================================

texture-stylizer-shaders.ts - WGSL builders for multi-style UV-space pre-filter
("Muc Mai v6" & "Anime v1")

Port-only, not native. Pure shader-text builders (zero WebGPU API calls,
so Default compiles nothing). Owned by device/device.ts alongside
texture-stylizer.ts:
  - STRUCTURE_TENSOR_WGSL: Pass A (3x3 Sobel on Rec.601 luma + 0.35 chroma,
    3x3 Gaussian smoothed tensor -> tangent, anisotropy, edgeStrength)
  - buildKuwaharaWgsl: Pass B1 (2x directional sharp upscale + 8-sector
    Anisotropic Kuwahara + style-specific pigment alignment across 5 presets:
    Muc Mai Lacquer Alignment or Anime Pigment Cleanse)
  - buildInteriorInkWgsl: Pass B2 (Selective Interior Linework strictly on the
    already-clean Pass B1 image: sepia #2E241C for Muc Mai; indigo-brown
    #2B253A blended with base pigment for Anime with coherence aniso > 0.28,
    0 lines on terrain/foliage, skin <= 0.04, signage preserved)

===========================================================================
*/

export type StylizePreset = "terrain" | "architecture" | "character" | "foliage" | "signage";
export type StylizedMode = "muc-mai" | "anime";

interface PresetShaderConfig {
	readonly radiusLow: number;
	readonly radiusHigh: number;
	readonly q: number;
	readonly maxAspect: number;
	readonly inkMaxAlpha: number;
	readonly inkEdgeLow: number;
	readonly inkEdgeHigh: number;
	readonly modeCode: number; // 0 terrain, 1 arch, 2 char, 3 foliage, 4 signage
}

const PRESET_CONFIG: Record<StylizePreset, PresetShaderConfig> = {
	terrain: {
		radiusLow: 3.0,
		radiusHigh: 4.0,
		q: 7.5,
		maxAspect: 2.8,
		inkMaxAlpha: 0.06,
		inkEdgeLow: 0.24,
		inkEdgeHigh: 0.48,
		modeCode: 0
	},
	architecture: {
		radiusLow: 3.0,
		radiusHigh: 4.0,
		q: 8.5,
		maxAspect: 2.8,
		inkMaxAlpha: 0.54,
		inkEdgeLow: 0.11,
		inkEdgeHigh: 0.28,
		modeCode: 1
	},
	character: {
		radiusLow: 2.0,
		radiusHigh: 3.0,
		q: 9.0,
		maxAspect: 2.6,
		inkMaxAlpha: 0.36,
		inkEdgeLow: 0.15,
		inkEdgeHigh: 0.36,
		modeCode: 2
	},
	foliage: {
		radiusLow: 2.0,
		radiusHigh: 2.0,
		q: 6.0,
		maxAspect: 2.4,
		inkMaxAlpha: 0.0,
		inkEdgeLow: 1.0,
		inkEdgeHigh: 1.0,
		modeCode: 3
	},
	signage: {
		radiusLow: 1.25,
		radiusHigh: 2.0,
		q: 10.0,
		maxAspect: 2.2,
		inkMaxAlpha: 0.22,
		inkEdgeLow: 0.20,
		inkEdgeHigh: 0.40,
		modeCode: 4
	}
};

// Anime v1 UV-space preset parameters (Docs/Art/anime-look-v1.md section 3.2).
const ANIME_PRESET_CONFIG: Record<StylizePreset, PresetShaderConfig> = {
	terrain: {
		radiusLow: 3.0,
		radiusHigh: 4.0,
		q: 8.0,
		maxAspect: 2.8,
		inkMaxAlpha: 0.0,
		inkEdgeLow: 1.0,
		inkEdgeHigh: 1.0,
		modeCode: 0
	},
	architecture: {
		radiusLow: 3.0,
		radiusHigh: 4.0,
		q: 9.0,
		maxAspect: 2.8,
		inkMaxAlpha: 0.36,
		inkEdgeLow: 0.15,
		inkEdgeHigh: 0.34,
		modeCode: 1
	},
	character: {
		radiusLow: 2.0,
		radiusHigh: 3.0,
		q: 9.5,
		maxAspect: 2.6,
		inkMaxAlpha: 0.30,
		inkEdgeLow: 0.16,
		inkEdgeHigh: 0.36,
		modeCode: 2
	},
	foliage: {
		radiusLow: 2.0,
		radiusHigh: 2.0,
		q: 6.5,
		maxAspect: 2.4,
		inkMaxAlpha: 0.0,
		inkEdgeLow: 1.0,
		inkEdgeHigh: 1.0,
		modeCode: 3
	},
	signage: {
		radiusLow: 1.0,
		radiusHigh: 1.75,
		q: 10.5,
		maxAspect: 2.2,
		inkMaxAlpha: 0.18,
		inkEdgeLow: 0.22,
		inkEdgeHigh: 0.42,
		modeCode: 4
	}
};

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

const HSV_HELPERS_WGSL = `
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
`;

export const STRUCTURE_TENSOR_WGSL = `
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

	let gradVec = select(
		vec2f(jxy, lambda1 - jxx),
		vec2f(lambda1 - jyy, jxy),
		jxx >= jyy
	);
	let tangentRaw = vec2f(-gradVec.y, gradVec.x);
	let tLen2 = dot(tangentRaw, tangentRaw);
	let tangent = select(vec2f(1.0, 0.0), tangentRaw * inverseSqrt(tLen2), tLen2 > 1e-10);

	let rawAniso = clamp((lambda1 - lambda2) / (lambda1 + lambda2 + 1e-4), 0.0, 1.0);
	let aniso = rawAniso * smoothstep(0.015, 0.08, edgeStrength);

	return vec4f(tangent.x, tangent.y, aniso, edgeStrength);
}
`;

/*
================
buildKuwaharaWgsl

Pass B1: 2x directional sharp upscale + 8-sector Anisotropic Kuwahara +
style-specific pigment alignment (Muc Mai Lacquer or Anime Pigment Cleanse).
================
*/
export function buildKuwaharaWgsl(
	preset: StylizePreset,
	alphaWeighted: boolean,
	style: StylizedMode = "muc-mai"
): string {
	const cfg = style === "anime" ? ANIME_PRESET_CONFIG[preset] : PRESET_CONFIG[preset];
	const pigmentFn = style === "anime" ?
		`
fn harmonizePigment(rgbIn: vec3f) -> vec3f {
	let c = clamp(rgbIn, vec3f(0.0), vec3f(1.0));
	let luma = dot(c, vec3f(0.299, 0.587, 0.114));
	let hsv = rgbToHsv(c);
	var h = hsv.x;
	var s = hsv.y;
	var v = hsv.z;

	// Anime Pigment Cleanse (Docs/Art/anime-look-v1.md section 3.2):
	// Clean out muddy 2005 olive/brown DXT grime with bounded chroma <= 1.12
	// so surfaces enter 3D cel-shading luminous and clean without clipping highlights.
	let greenW = hueRangeWeight(h, 110.0, 42.0, 12.0) * smoothstep(0.10, 0.22, s);
	if (PRESET_MODE == 0) {
		// Terrain meadow grass: lift dark muddy 2005 olive cleanly into natural Ghibli/Genshin green (matching M06 target, non-neon).
		h = pullHueDeg(h, 98.0, greenW * 0.40);
		let darkGrassW = greenW * (1.0 - smoothstep(0.56, 0.80, v));
		s *= mix(1.0, 0.80, greenW);
		v = mix(v, mix(0.58, 0.80, pow(max(v, 0.001), 0.64)), darkGrassW * 0.80);

		// Clean dark muddy grassland dirt patches toward soft warm golden-sand anime earth (zero harsh orange).
		let dirtW = hueRangeWeight(h, 38.0, 20.0, 10.0) * smoothstep(0.16, 0.30, s) * (1.0 - smoothstep(0.52, 0.74, v));
		s *= mix(1.0, 0.66, dirtW);
		v = mix(v, mix(0.48, 0.70, pow(max(v, 0.001), 0.70)), dirtW * 0.56);
	} else if (PRESET_MODE == 3) {
		// Tree foliage: crisp fresh green/sunlit canopy without bleaching value.
		h = pullHueDeg(h, 98.0, greenW * 0.16);
		s *= mix(1.0, 1.10, greenW);
		let deepFolW = greenW * (1.0 - smoothstep(0.30, 0.54, v));
		v = mix(v, mix(0.36, 0.60, pow(max(v, 0.001), 0.78)), deepFolW * 0.34);
	}

	let redW = hueRangeWeight(h, 6.0, 16.0, 8.0) * smoothstep(0.24, 0.36, s);
	h = pullHueDeg(h, 6.0, redW * 0.14);
	s *= mix(1.0, 1.11, redW);

	let goldW = hueRangeWeight(h, 44.0, 13.0, 8.0) * smoothstep(0.24, 0.36, s);
	s *= mix(1.0, 1.10, goldW);
	v = min(0.94, v * mix(1.0, 1.07, goldW));

	let blueW = hueRangeWeight(h, 206.0, 28.0, 12.0) * smoothstep(0.10, 0.22, s);
	h = pullHueDeg(h, 202.0, blueW * 0.22);
	s = min(0.84, s * mix(1.0, 1.12, blueW) + 0.07 * blueW);
	v = mix(v, min(0.84, v * 1.14 + 0.04), blueW * 0.55);

	// Architecture limestone / plaza stone: neutralize muddy 2005 warm-brown cast into crisp anime limestone
	// calibrated for G1 plaza meanL ~180-192 (protects rich crimson, gold, blue roof, and dark wood).
	if (PRESET_MODE == 1) {
		let paleStoneW = (1.0 - smoothstep(0.24, 0.38, s)) * smoothstep(0.22, 0.38, luma) * (1.0 - max(max(redW, goldW), blueW));
		s *= mix(1.0, 0.64, paleStoneW);
		v = mix(v, mix(0.55, 0.78, pow(max(v, 0.001), 0.72)), paleStoneW * 0.46);
	}

	// Clean muddy greenish/gray 2005 moss tint off neutral stone while keeping bright stone unclipped.
	let muddyStoneW = hueRangeWeight(h, 80.0, 34.0, 12.0)
		* (1.0 - smoothstep(0.18, 0.30, s))
		* smoothstep(0.10, 0.22, luma)
		* (1.0 - smoothstep(0.56, 0.74, luma));
	s *= mix(1.0, 0.60, muddyStoneW);

	// Gentle lift on very dark muddy 2005 shadows (never clip bright stone >0.65).
	let deepShadowW = (1.0 - smoothstep(0.16, 0.36, v)) * smoothstep(0.02, 0.08, v);
	v = mix(v, v + 0.065, deepShadowW * 0.68);

	var outRgb = hsvToRgb(vec3f(h, clamp(s, 0.0, 0.94), clamp(v, 0.0, 0.95)));
	return clamp(outRgb, vec3f(0.0), vec3f(1.0));
}` :
		`
fn harmonizePigment(rgbIn: vec3f) -> vec3f {
	let c = clamp(rgbIn, vec3f(0.0), vec3f(1.0));
	let luma = dot(c, vec3f(0.299, 0.587, 0.114));
	let hsv = rgbToHsv(c);
	var h = hsv.x;
	var s = hsv.y;
	var v = hsv.z;

	let redW = hueRangeWeight(h, 8.0, 14.0, 8.0) * smoothstep(0.20, 0.30, s);
	h = pullHueDeg(h, 8.0, redW * 0.16);
	s *= mix(1.0, 1.08, redW);

	let goldW = hueRangeWeight(h, 47.0, 11.0, 8.0) * smoothstep(0.24, 0.36, s);
	s *= mix(1.0, 1.03, goldW);
	v = min(1.0, v * mix(1.0, 1.04, goldW));

	let greenW = hueRangeWeight(h, 116.0, 38.0, 12.0) * smoothstep(0.10, 0.20, s);
	let mintExtra = hueRangeWeight(h, 150.0, 22.0, 10.0) * smoothstep(0.10, 0.22, s);
	h = pullHueDeg(h, 102.0, clamp(greenW * 0.20 + mintExtra * 0.30, 0.0, 0.52));
	if (PRESET_MODE == 0) {
		// Terrain meadow grass: lift dark muddy 2005 olive into airy luminous sage-parchment watercolor (M06 target).
		let darkGrassW = greenW * (1.0 - smoothstep(0.62, 0.86, v));
		s *= mix(1.0, 0.88, greenW) * mix(1.0, 0.68, darkGrassW * smoothstep(0.22, 0.52, s));
		v = mix(v, mix(0.60, 0.86, pow(max(v, 0.001), 0.60)), darkGrassW * 0.84);
	} else {
		// Tree foliage & accents: keep rich natural sage/autumn value (zero canopy bleaching).
		let deepFolW = greenW * (1.0 - smoothstep(0.32, 0.54, v));
		s *= mix(1.0, 0.96, greenW);
		v = mix(v, mix(0.34, 0.58, pow(max(v, 0.001), 0.78)), deepFolW * 0.30);
	}

	let blueW = hueRangeWeight(h, 212.0, 18.0, 10.0) * smoothstep(0.14, 0.22, s);
	s *= mix(1.0, 1.02, blueW);
	v *= mix(1.0, 0.99, blueW);

	let woodW = hueRangeWeight(h, 29.0, 9.0, 6.0)
		* smoothstep(0.18, 0.30, s)
		* smoothstep(0.08, 0.16, luma)
		* (1.0 - smoothstep(0.48, 0.62, luma));
	s *= mix(1.0, 1.04, woodW);

	let ivoryW = (1.0 - smoothstep(0.18, 0.32, s)) * smoothstep(0.28, 0.44, luma);
	let lowSatClean = (1.0 - smoothstep(0.16, 0.28, s)) * smoothstep(0.24, 0.42, luma);
	s *= mix(1.0, 0.58, lowSatClean);
	v = mix(v, mix(0.57, 0.91, pow(max(v, 0.001), 0.66)), ivoryW * 0.48);

	let muddyStoneW = hueRangeWeight(h, 80.0, 34.0, 12.0)
		* (1.0 - smoothstep(0.20, 0.34, s))
		* smoothstep(0.12, 0.24, luma)
		* (1.0 - smoothstep(0.48, 0.64, luma));
	s *= mix(1.0, 0.58, muddyStoneW);

	var outRgb = hsvToRgb(vec3f(h, clamp(s, 0.0, 1.0), clamp(v, 0.0, 1.0)));
	let xuanTinted = outRgb * vec3f(1.015, 1.00, 0.97);
	outRgb = mix(outRgb, xuanTinted, ivoryW * 0.28);
	let localLift = 0.03 * ivoryW * (1.0 - smoothstep(0.45, 0.78, luma));
	outRgb += vec3f(localLift * 1.02, localLift, localLift * 0.94);

	return clamp(outRgb, vec3f(0.0), vec3f(1.0));
}`;
	return `
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSampler: sampler;
@group(0) @binding(2) var tensorTex: texture_2d<f32>;
@group(0) @binding(3) var tensorSampler: sampler;

const ALPHA_WEIGHTED: bool = ${alphaWeighted ? "true" : "false"};
const PRESET_MODE: i32 = ${cfg.modeCode};
const RADIUS_LOW: f32 = ${cfg.radiusLow.toFixed( 2 )};
const RADIUS_HIGH: f32 = ${cfg.radiusHigh.toFixed( 2 )};
const BASE_Q: f32 = ${cfg.q.toFixed( 2 )};
const MAX_ASPECT: f32 = ${cfg.maxAspect.toFixed( 2 )};

${FULLSCREEN_VERTEX_WGSL}
${HSV_HELPERS_WGSL}

fn sampleSharpSrc(uv: vec2f, invSrc: vec2f, tangent: vec2f, aniso: f32, isUpscaled: bool) -> vec4f {
	let c = textureSampleLevel(srcTex, srcSampler, uv, 0.0);
	if (!isUpscaled || ALPHA_WEIGHTED) {
		return c;
	}
	let nDir = vec2f(-tangent.y, tangent.x);
	let p1 = textureSampleLevel(srcTex, srcSampler, uv + nDir * invSrc * 0.75, 0.0).rgb;
	let n1 = textureSampleLevel(srcTex, srcSampler, uv - nDir * invSrc * 0.75, 0.0).rgb;
	let avg = 0.5 * (p1 + n1);
	let detail = c.rgb - avg;
	let sharpAmt = mix(0.18, 0.42, aniso);
	let lo = min(c.rgb, min(p1, n1));
	let hi = max(c.rgb, max(p1, n1));
	let sharpened = clamp(c.rgb + detail * sharpAmt, lo, hi);
	return vec4f(sharpened, c.a);
}
${pigmentFn}

@fragment fn fs(v: V) -> @location(0) vec4f {
	let srcDims = vec2f(textureDimensions(srcTex));
	let invSrc = 1.0 / srcDims;
	let uv = v.uv;

	let st = textureSampleLevel(tensorTex, tensorSampler, uv, 0.0);
	let tLen2 = dot(st.xy, st.xy);
	let tangent = select(vec2f(1.0, 0.0), st.xy * inverseSqrt(tLen2), tLen2 > 1e-8);
	let aniso = clamp(st.z, 0.0, 1.0);
	let edgeStrength = max(st.w, 0.0);

	let dstW = clamp(round(1.0 / max(abs(dpdx(uv.x)), 1e-6)), 16.0, 2048.0);
	let dstH = clamp(round(1.0 / max(abs(dpdy(uv.y)), 1e-6)), 16.0, 2048.0);
	let dstMaxDim = max(dstW, dstH);
	let srcMaxDim = max(srcDims.x, srcDims.y);
	let isUpscaled = dstW > srcDims.x * 1.4 || dstH > srcDims.y * 1.4;
	let stepInv = vec2f(1.0 / dstW, 1.0 / dstH);

	let center = sampleSharpSrc(uv, invSrc, tangent, aniso, isUpscaled);
	var radius = select(RADIUS_LOW, RADIUS_HIGH, dstMaxDim >= 384.0);
	var q = BASE_Q;

	if (srcMaxDim <= 256.0 && PRESET_MODE != 3) {
		let edgeLock = smoothstep(0.24, 0.44, edgeStrength);
		radius = mix(radius, max(1.25, radius - 1.25), edgeLock);
		q = mix(q, 10.0, edgeLock);
	} else if (PRESET_MODE != 3) {
		let edgeLock = smoothstep(0.32, 0.55, edgeStrength);
		q = mix(q, 9.5, edgeLock);
	}

	let b = max(1.0, radius / (1.0 + aniso));
	let a = min(radius * (1.0 + aniso), b * MAX_ASPECT);

	var gridN: i32 = 2;
	if (radius > 3.25) {
		gridN = 4;
	} else if (radius > 2.25) {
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
			let samp = textureSampleLevel(srcTex, srcSampler, uv + offset * stepInv, 0.0);
			let alphaW = select(1.0, smoothstep(0.05, 0.50, samp.a), ALPHA_WEIGHTED);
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
			let sectorW = pow(1.0 + scalarVar * 100.0, -0.5 * q);
			accRgb += mean * sectorW;
			accW += sectorW;
		}
	}

	let kuwaharaRgb = select(center.rgb, accRgb / accW, accW > 1e-5);
	let sharpBlend = select(0.0, smoothstep(0.28, 0.52, edgeStrength) * 0.25, isUpscaled && PRESET_MODE == 4);
	let cleanRgb = mix(kuwaharaRgb, center.rgb, sharpBlend);
	let finalRgb = harmonizePigment(cleanRgb);
	return vec4f(finalRgb, center.a);
}
`;
}

/*
================
buildInteriorInkWgsl

Pass B2: Selective Interior Linework strictly on the already-clean Pass B1 image
(zero raw DXT sampling).
  - Muc Mai: sepia #2E241C, coherence aniso > 0.25, 1.0-1.5 texels.
  - Anime: indigo-brown #2B253A blended with clean base pigment
    (mix(cleanRgb * 0.30, #2B253A, 0.70)), coherence aniso > 0.28,
    0.85-1.25 texels, 0 lines on terrain/foliage, skin <= 0.04.
================
*/
export function buildInteriorInkWgsl(
	preset: StylizePreset,
	alphaWeighted: boolean,
	style: StylizedMode = "muc-mai"
): string {
	const isAnime = style === "anime";
	const cfg = isAnime ? ANIME_PRESET_CONFIG[preset] : PRESET_CONFIG[preset];
	const inkRgbLiteral = isAnime ?
		"vec3f(0.1686, 0.1451, 0.2275); // #2B253A" :
		"vec3f(0.1804, 0.1412, 0.1098); // #2E241C";
	const nStep1 = isAnime ? "0.95" : "1.15";
	const nStep2 = isAnime ? "1.85" : "2.15";
	const cohLow = isAnime ? "0.28" : "0.24";
	const cohHigh = isAnime ? "0.46" : "0.42";
	const skinMax = isAnime ? "0.02" : "0.08";
	const inkMixExpr = isAnime ?
		"let inkRgb = mix(c0.rgb * 0.30, BASE_INK, 0.70);\n\tlet outRgb = mix(c0.rgb, inkRgb, inkAlpha);" :
		"let outRgb = mix(c0.rgb, BASE_INK, inkAlpha);";
	return `
@group(0) @binding(0) var cleanTex: texture_2d<f32>;
@group(0) @binding(1) var cleanSampler: sampler;
@group(0) @binding(2) var tensorTex: texture_2d<f32>;
@group(0) @binding(3) var tensorSampler: sampler;

const ALPHA_WEIGHTED: bool = ${alphaWeighted ? "true" : "false"};
const PRESET_MODE: i32 = ${cfg.modeCode};
const INK_MAX_ALPHA: f32 = ${cfg.inkMaxAlpha.toFixed( 3 )};
const INK_EDGE_LOW: f32 = ${cfg.inkEdgeLow.toFixed( 3 )};
const INK_EDGE_HIGH: f32 = ${cfg.inkEdgeHigh.toFixed( 3 )};
const BASE_INK: vec3f = ${inkRgbLiteral}

${FULLSCREEN_VERTEX_WGSL}
${HSV_HELPERS_WGSL}

fn luma(c: vec3f) -> f32 {
	return dot(c, vec3f(0.299, 0.587, 0.114));
}

@fragment fn fs(v: V) -> @location(0) vec4f {
	let dstDims = vec2f(textureDimensions(cleanTex));
	let invDst = 1.0 / dstDims;
	let uv = v.uv;

	let c0 = textureSampleLevel(cleanTex, cleanSampler, uv, 0.0);
	let st = textureSampleLevel(tensorTex, tensorSampler, uv, 0.0);
	let tLen2 = dot(st.xy, st.xy);
	let tangent = select(vec2f(1.0, 0.0), st.xy * inverseSqrt(tLen2), tLen2 > 1e-8);
	let aniso = clamp(st.z, 0.0, 1.0);
	let nDir = vec2f(-tangent.y, tangent.x);

	let sP1 = textureSampleLevel(cleanTex, cleanSampler, uv + nDir * invDst * ${nStep1}, 0.0);
	let sN1 = textureSampleLevel(cleanTex, cleanSampler, uv - nDir * invDst * ${nStep1}, 0.0);
	let sP2 = textureSampleLevel(cleanTex, cleanSampler, uv + nDir * invDst * ${nStep2}, 0.0);
	let sN2 = textureSampleLevel(cleanTex, cleanSampler, uv - nDir * invDst * ${nStep2}, 0.0);
	let sL = textureSampleLevel(cleanTex, cleanSampler, uv + vec2f(-invDst.x, 0.0), 0.0);
	let sR = textureSampleLevel(cleanTex, cleanSampler, uv + vec2f(invDst.x, 0.0), 0.0);
	let sU = textureSampleLevel(cleanTex, cleanSampler, uv + vec2f(0.0, -invDst.y), 0.0);
	let sD = textureSampleLevel(cleanTex, cleanSampler, uv + vec2f(0.0, invDst.y), 0.0);

	let l0 = luma(c0.rgb);
	let lP1 = luma(sP1.rgb);
	let lN1 = luma(sN1.rgb);
	let lP2 = luma(sP2.rgb);
	let lN2 = luma(sN2.rgb);

	let dirSurr = max(0.5 * (lP1 + lN1), 0.5 * (lP2 + lN2));
	let dirValley = max(0.0, dirSurr - l0) * 1.60;
	let isoMean = 0.25 * (luma(sL.rgb) + luma(sR.rgb) + luma(sU.rgb) + luma(sD.rgb));
	let isoValley = max(0.0, isoMean - l0) * 1.35;

	let dCol = sP1.rgb - sN1.rgb;
	let dLum = abs(lP1 - lN1);
	let dChr = length(dCol - vec3f(lP1 - lN1));
	let darkSide = smoothstep(-0.015, 0.055, max(lP1, lN1) - l0);
	let stepSignal = (dLum + 0.42 * dChr) * 0.72 * darkSide;

	let structSignal = max(max(dirValley, isoValley * 0.88), stepSignal);
	let coherence = smoothstep(${cohLow}, ${cohHigh}, aniso);
	let rawInk = smoothstep(INK_EDGE_LOW, INK_EDGE_HIGH, structSignal) * coherence;

	var presetMax = INK_MAX_ALPHA;
	let hsv = rgbToHsv(c0.rgb);

	if (PRESET_MODE == 0) {
		let grassMask = hueRangeWeight(hsv.x, 114.0, 44.0, 12.0) * smoothstep(0.08, 0.18, hsv.y);
		presetMax *= (1.0 - grassMask);
	}
	if (PRESET_MODE == 2) {
		let skinMask = hueRangeWeight(hsv.x, 24.0, 14.0, 8.0)
			* smoothstep(0.12, 0.20, hsv.y)
			* (1.0 - smoothstep(0.46, 0.56, hsv.y))
			* smoothstep(0.38, 0.48, l0);
		presetMax = mix(presetMax, ${skinMax}, skinMask);
	}
	if (PRESET_MODE == 4) {
		let darkStroke = 1.0 - smoothstep(0.26, 0.44, l0);
		presetMax *= darkStroke;
	}

	var alphaGuard = 1.0;
	if (ALPHA_WEIGHTED) {
		let minA = min(min(c0.a, min(sL.a, sR.a)), min(min(sU.a, sD.a), min(sP1.a, sN1.a)));
		alphaGuard = smoothstep(0.84, 0.97, minA);
	}

	let darkFloorGuard = smoothstep(0.06, 0.18, l0);
	let inkAlpha = clamp(rawInk * presetMax * alphaGuard * darkFloorGuard, 0.0, presetMax);
	${inkMixExpr}
	return vec4f(outRgb, c0.a);
}
`;
}
