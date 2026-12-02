/*
===========================================================================

anime-sky-shader.ts - shared WGSL helpers and Shinkai sky builder for Anime v1

Port-only, not native. Pure shader-text builder (zero WebGPU API calls, so
Default and Muc Mai compile none of this module). Owned by device/device.ts
and shared by anime-shader.ts and pipelines.ts:
  - ANIME_COMMON_WGSL: material IDs (0..6), 4-state synchronized Day / Sunset /
    Night / Dungeon palettes, 4-octave smooth 3D FBM cumulus cloud generator,
    and anSkyColor (3-stop Shinkai gradient + 2-layer sculptural cumulus towers
    + 2-layer distant hills + night stars & crisp moon + clean dungeon sky).
  - animeSkyShaderSource: fullscreen sky shader outputting MRT target 1
    (MAT_SKY) when mrt is true.

===========================================================================
*/
import { ENVIRONMENT_STRUCT_WGSL } from "./ink-wash-shader";

export const ANIME_COMMON_WGSL = `
const MAT_SKY: f32 = 0.0 / 6.0;
const MAT_TERRAIN: f32 = 1.0 / 6.0;
const MAT_BUILDING: f32 = 2.0 / 6.0;
const MAT_FOLIAGE: f32 = 3.0 / 6.0;
const MAT_CHARACTER: f32 = 4.0 / 6.0;
const MAT_WATER: f32 = 5.0 / 6.0;
const MAT_VFX: f32 = 6.0 / 6.0;

fn anLuma(c: vec3f) -> f32 {
	return dot(c, vec3f(0.299, 0.587, 0.114));
}

fn anHash21(p: vec2f) -> f32 {
	var p3 = fract(vec3f(p.x, p.y, p.x) * 0.1031);
	p3 += vec3f(dot(p3, p3.yzx + vec3f(33.33)));
	return fract((p3.x + p3.y) * p3.z);
}

fn anNoise2(p: vec2f) -> f32 {
	let i = floor(p);
	let f = fract(p);
	let s = f * f * (3.0 - 2.0 * f);
	return mix(
		mix(anHash21(i), anHash21(i + vec2f(1.0, 0.0)), s.x),
		mix(anHash21(i + vec2f(0.0, 1.0)), anHash21(i + vec2f(1.0, 1.0)), s.x),
		s.y
	);
}

fn anFbm3(p: vec2f) -> f32 {
	var v = anNoise2(p) * 0.54;
	v += anNoise2(p * 2.08 + vec2f(13.7, 5.9)) * 0.30;
	v += anNoise2(p * 4.35 + vec2f(27.1, 19.3)) * 0.16;
	return v;
}

fn anHash31(p: vec3f) -> f32 {
	var q = fract(p * 0.1031);
	q += vec3f(dot(q, q.yzx + vec3f(33.33)));
	return fract((q.x + q.y) * q.z);
}

fn anNoise3(p: vec3f) -> f32 {
	let i = floor(p);
	let f = fract(p);
	let s = f * f * (3.0 - 2.0 * f);
	let n000 = anHash31(i);
	let n100 = anHash31(i + vec3f(1.0, 0.0, 0.0));
	let n010 = anHash31(i + vec3f(0.0, 1.0, 0.0));
	let n110 = anHash31(i + vec3f(1.0, 1.0, 0.0));
	let n001 = anHash31(i + vec3f(0.0, 0.0, 1.0));
	let n101 = anHash31(i + vec3f(1.0, 0.0, 1.0));
	let n011 = anHash31(i + vec3f(0.0, 1.0, 1.0));
	let n111 = anHash31(i + vec3f(1.0, 1.0, 1.0));
	let nx00 = mix(n000, n100, s.x);
	let nx10 = mix(n010, n110, s.x);
	let nx01 = mix(n001, n101, s.x);
	let nx11 = mix(n011, n111, s.x);
	return mix(mix(nx00, nx10, s.y), mix(nx01, nx11, s.y), s.z);
}

// Smooth union for crisp overlapping cotton-ball cumulus domes (tight k preserves rounded cauliflower silhouettes).
fn anSmax(a: f32, b: f32, k: f32) -> f32 {
	let h = max(k - abs(a - b), 0.0) / k;
	return max(a, b) + h * h * k * 0.25;
}

// Isotropic 3-octave cauliflower puff detail for crisp Shinkai cloud rims & internal pillow shading.
fn anCauliflowerRuffle(ray: vec3f) -> vec2f {
	let p = ray * 13.0 + vec3f(2.1, 0.8, 4.7);
	let b1 = 1.0 - abs(anNoise3(p) * 2.0 - 1.0);
	let b2 = 1.0 - abs(anNoise3(p * 2.20 + vec3f(11.7, 5.3, 9.1)) * 2.0 - 1.0);
	let b3 = 1.0 - abs(anNoise3(p * 4.55 + vec3f(23.3, 14.1, 18.7)) * 2.0 - 1.0);
	let broad = b1 * b1 * 0.62 + b2 * b2 * 0.38;
	let crisp = b1 * b1 * 0.50 + b2 * b2 * 0.32 + b3 * b3 * 0.18;
	return vec2f(crisp, broad);
}

// Analytic Shinkai Cumulus Tower SDF: 12 seamless 360-deg horizon slots with rounded stacked domes & wide blue sky gaps.
// Returns positive signed distance inside solid cloud (mathematically eliminates interior donut holes).
fn anCumulusSdf(azRad: f32, elRad: f32) -> f32 {
	if (elRad > 0.42) {
		return -1.0;
	}
	let twoPi = 6.28318530718;
	let slots = 12.0;
	let slotPos = fract(azRad / twoPi) * slots;
	let baseIdx = floor(slotPos);

	var field = -1.0;
	for (var di: i32 = -1; di <= 1; di++) {
		let idx = fract((baseIdx + f32(di)) / slots) * slots;
		let h0 = anHash21(vec2f(idx * 3.17 + 4.1, 7.41));
		if (h0 < 0.26) {
			continue;
		}
		let h1 = anHash21(vec2f(idx * 5.73 + 2.9, 13.17));
		let h2 = anHash21(vec2f(idx * 9.11 + 4.7, 21.83));
		let h3 = anHash21(vec2f(idx * 11.3 + 8.1, 31.4));
		let isHero = h0 > 0.54;

		let centerSlot = baseIdx + f32(di) + 0.5 + (h1 - 0.5) * 0.28;
		let dAz = (slotPos - centerSlot) * (twoPi / slots);
		let sc = select(mix(0.54, 0.76, h2), mix(0.88, 1.14, h2), isHero);
		let baseEl = mix(0.062, 0.088, h3);
		if (abs(dAz) > 0.22 * sc || elRad > baseEl + 0.26 * sc) {
			continue;
		}
		let tilt = (h1 - 0.5) * 0.060 * sc;
		let kSmooth = 0.006 * sc;

		var ox = array<f32, 7>(
			-0.112 * sc, -0.036 * sc, 0.044 * sc, 0.118 * sc,
			-0.050 * sc + tilt * 0.5, 0.036 * sc + tilt * 0.5,
			0.002 * sc + tilt
		);
		var oy = array<f32, 7>(
			baseEl + 0.018 * sc, baseEl + 0.034 * sc, baseEl + 0.034 * sc, baseEl + 0.016 * sc,
			baseEl + 0.094 * sc, baseEl + 0.098 * sc,
			baseEl + 0.166 * sc
		);
		var rx = array<f32, 7>(
			0.064 * sc, 0.078 * sc, 0.076 * sc, 0.060 * sc,
			0.066 * sc, 0.064 * sc,
			0.066 * sc
		);
		var ry = array<f32, 7>(
			0.050 * sc, 0.068 * sc, 0.066 * sc, 0.048 * sc,
			0.068 * sc, 0.066 * sc,
			0.070 * sc
		);

		var tower = -1.0;
		let pCount = select(5, 7, isHero);
		for (var p: i32 = 0; p < pCount; p++) {
			let l = vec2f((dAz - ox[p]) / rx[p], (elRad - oy[p]) / ry[p]);
			let inside = (1.0 - length(l)) * min(rx[p], ry[p]);
			tower = anSmax(tower, inside, kSmooth);
		}
		tower = min(tower, elRad - (baseEl - 0.014));
		field = max(field, tower);
	}
	return field;
}

fn anRgbToHsv(c: vec3f) -> vec3f {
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

fn anHueRangeWeight(h: f32, centerDeg: f32, halfWidth: f32, feather: f32) -> f32 {
	let rawD = abs(h - centerDeg);
	let d = min(rawD, 360.0 - rawD);
	return 1.0 - smoothstep(halfWidth, halfWidth + feather, d);
}

// Synchronized 1:1 with visual-style-anime.ts packAnimeUniforms via env.skyTime.x (timeOfDay in [0..1]).
// Matches OpenSRO world-clock/world-environment sun arc: 0.25=Sunrise(6:00), 0.50=Noon(12:00), 0.75=Sunset(18:00).
fn anDayFactor() -> f32 {
	let sunElev = sin((env.skyTime.x - 0.25) * 6.2831853);
	return smoothstep(-0.22, 0.08, sunElev);
}

fn anDuskFactor(dayF: f32) -> f32 {
	let sunElev = sin((env.skyTime.x - 0.25) * 6.2831853);
	let twilightBand = (1.0 - smoothstep(0.06, 0.34, abs(sunElev))) * smoothstep(-0.26, -0.04, sunElev);
	return clamp(twilightBand * max(dayF, 0.35), 0.0, 1.0);
}

fn anDungeonFactor() -> f32 {
	return 1.0 - smoothstep(0.005, 0.04, anLuma(env.diffuse.rgb));
}

// Section 2.1 synchronized Height Mist color across Day / Sunset / Night / Dungeon.
fn anMistColor(dayF: f32, duskF: f32, dungeonF: f32) -> vec3f {
	let dayMist = vec3f(0.8627, 0.9333, 1.0000);     // #DCEEFF
	let sunsetMist = vec3f(0.9647, 0.7216, 0.5882);  // #F6B896
	let nightMist = vec3f(0.1412, 0.2078, 0.3608);   // #24355C
	let dungeonMist = vec3f(0.1373, 0.1294, 0.2314); // #23213B
	let outdoor = mix(nightMist, mix(dayMist, sunsetMist, duskF), dayF);
	return mix(outdoor, dungeonMist, dungeonF);
}

// Section 2.1 synchronized Sun & Rim Light color.
fn anRimColor(dayF: f32, duskF: f32, dungeonF: f32) -> vec3f {
	let dayRim = vec3f(1.0000, 0.9647, 0.8627);     // #FFF6DC
	let sunsetRim = vec3f(1.0000, 0.8235, 0.5490);  // #FFD28C
	let nightRim = vec3f(0.5490, 0.7216, 1.0000);   // #8CB8FF
	let dungeonRim = vec3f(0.6196, 0.6588, 0.9098); // #9EA8E8
	let outdoor = mix(nightRim, mix(dayRim, sunsetRim, duskF), dayF);
	return mix(outdoor, dungeonRim, dungeonF);
}

// Section 2.1 synchronized Cool Shadow Shift tint (stone/cloth vs grass/foliage).
fn anCoolShadowTint(dayF: f32, duskF: f32, dungeonF: f32, isGrassOrFoliage: bool) -> vec3f {
	let dayStone = vec3f(0.3700, 0.3720, 0.6450);     // Refined lavender-periwinkle shadow (#5E5FA4, H ~240 deg, B > R without denim cast)
	let dayGrass = vec3f(0.2800, 0.5150, 0.4600);     // #478375
	let dayCool = select(dayStone, dayGrass, isGrassOrFoliage);
	let sunsetCool = vec3f(0.4078, 0.2902, 0.4784);   // #684A7A
	let nightCool = vec3f(0.1020, 0.1490, 0.2902);    // #1A264A
	let dungeonCool = vec3f(0.1098, 0.1020, 0.2118);  // #1C1A36
	let outdoor = mix(nightCool, mix(dayCool, sunsetCool, duskF), dayF);
	return mix(outdoor, dungeonCool, dungeonF);
}

// Section 2.1 & 3.3.4: Shinkai 3-stop sky gradient + 2-layer sculptural cumulus clouds
// + 2-layer soft distant hills + night stars & moon + clean dungeon sky.
fn anSkyColor(rayIn: vec3f) -> vec3f {
	let ray = normalize(rayIn);
	let dayF = anDayFactor();
	let duskF = anDuskFactor(dayF);
	let dungeonF = anDungeonFactor();
	let outdoorF = 1.0 - dungeonF;

	let dayZen = vec3f(0.1451, 0.4353, 0.8353);   // Deep Shinkai cobalt #256FD5
	let dayMid = vec3f(0.2745, 0.6000, 0.9333);   // Vibrant Shinkai mid #4699EE
	let dayHor = vec3f(0.7686, 0.9098, 1.0000);   // Luminous horizon #C4E8FF
	let dayCLit = vec3f(0.9550, 0.9490, 0.9330);  // Crisp sunlit cumulus crown (#F4F2EE, prevents >=245 sky clip)
	let dayCShd = vec3f(0.5686, 0.6784, 0.8627);  // Sculpted lavender-blue cloud shadow #91ADDC
	let dayHFar = vec3f(0.5216, 0.7059, 0.8863);  // #85B4E2
	let dayHNear = vec3f(0.3961, 0.5961, 0.7882); // #6598C9

	let sunZen = vec3f(0.3569, 0.2941, 0.5412);   // #5B4B8A
	let sunMid = vec3f(0.9098, 0.4353, 0.3176);   // #E86F51
	let sunHor = vec3f(1.0000, 0.8196, 0.6000);   // #FFD199
	let sunCLit = vec3f(1.0000, 0.9020, 0.7216);  // #FFE6B8
	let sunCShd = vec3f(0.7216, 0.4275, 0.5333);  // #B86D88
	let sunHFar = vec3f(0.7216, 0.4784, 0.5882);  // #B87A96
	let sunHNear = vec3f(0.5412, 0.3373, 0.4706); // #8A5678

	let nhtZen = vec3f(0.0706, 0.1098, 0.2196);   // #121C38
	let nhtMid = vec3f(0.1176, 0.1804, 0.3294);   // #1E2E54
	let nhtHor = vec3f(0.1686, 0.2471, 0.4196);   // #2B3F6B
	let nhtCLit = vec3f(0.3451, 0.4353, 0.6353);  // #586FA2 moonlit silver-blue crown
	let nhtCShd = vec3f(0.1804, 0.2549, 0.4235);  // #2E416C cohesive night cloud underside (distinct from zenith sky)
	let nhtHFar = vec3f(0.1294, 0.1961, 0.3412);  // #213257
	let nhtHNear = vec3f(0.0941, 0.1451, 0.2588); // #182542

	let dngZen = vec3f(0.0863, 0.0863, 0.1647);   // #16162A
	let dngMid = vec3f(0.1255, 0.1176, 0.2196);   // #201E38
	let dngHor = vec3f(0.1647, 0.1529, 0.2667);   // #2A2744
	let dngHill = vec3f(0.1176, 0.1137, 0.2000);  // #1E1D33

	let zenCol = mix(mix(nhtZen, mix(dayZen, sunZen, duskF), dayF), dngZen, dungeonF);
	let midCol = mix(mix(nhtMid, mix(dayMid, sunMid, duskF), dayF), dngMid, dungeonF);
	let horCol = mix(mix(nhtHor, mix(dayHor, sunHor, duskF), dayF), dngHor, dungeonF);
	let cLitCol = mix(nhtCLit, mix(dayCLit, sunCLit, duskF), dayF);
	let cShdCol = mix(nhtCShd, mix(dayCShd, sunCShd, duskF), dayF);
	let farHill = mix(mix(nhtHFar, mix(dayHFar, sunHFar, duskF), dayF), dngHill, dungeonF);
	let nearHill = mix(mix(nhtHNear, mix(dayHNear, sunHNear, duskF), dayF), dngHill, dungeonF);

	// 3-stop Shinkai gradient tuned so upper frame hits deep electric cobalt blue while horizon glows pale cyan.
	let elev = clamp(ray.y, 0.0, 1.0);
	var col = mix(horCol, midCol, smoothstep(0.0, 0.16, elev));
	col = mix(col, zenCol, smoothstep(0.11, 0.42, elev));

	let rawSun = env.sunDirection.xyz;
	let sunDir = select(normalize(vec3f(0.55, 0.62, 0.35)), normalize(vec3f(rawSun.x, max(rawSun.y, 0.22), rawSun.z)), dot(rawSun, rawSun) > 0.01);
	let sunDot = max(dot(ray, sunDir), 0.0);

	// Compact solar halo in Day & Sunset (disabled in Night & Dungeon).
	if (dayF * outdoorF > 0.02) {
		let sunTint = mix(vec3f(1.000, 0.965, 0.863), vec3f(1.000, 0.824, 0.549), duskF);
		let glow = pow(sunDot, 12.0) * mix(0.10, 0.28, duskF) + pow(sunDot, 96.0) * 0.32;
		col = clamp(col + sunTint * glow * dayF * outdoorF, vec3f(0.0), vec3f(0.985));
	}

	// Night stars (#EBF4FF) + crisp lunar disc (#FFF7E0) & early twilight zenith stars (0.15).
	let nightMask = (1.0 - dayF) * outdoorF;
	let starVis = max(nightMask, duskF * 0.15 * smoothstep(0.24, 0.52, ray.y) * outdoorF);
	if (starVis > 0.01 && ray.y > 0.04) {
		let starProj = ray.xz / max(ray.y + 0.32, 0.32) * 58.0;
		let cell = floor(starProj);
		let cellF = fract(starProj) - vec2f(0.5);
		let rnd = anHash21(cell);
		if (rnd > 0.968) {
			let jitter = (vec2f(anHash21(cell + vec2f(17.1, 3.7)), anHash21(cell + vec2f(5.3, 29.4))) - vec2f(0.5)) * 0.55;
			let d = length(cellF - jitter);
			let twinkle = 0.72 + 0.28 * sin(env.skyTime.y * 18.0 + rnd * 90.0);
			let starSpot = (1.0 - smoothstep(0.04, 0.16, d)) * smoothstep(0.04, 0.20, ray.y) * twinkle;
			col += vec3f(0.9216, 0.9569, 1.0000) * starSpot * starVis * 0.95;
		}
		if (nightMask > 0.05) {
			let moonDir = normalize(vec3f(-0.42, 0.36, 0.83));
			let moonDot = dot(ray, moonDir);
			let moonDisc = smoothstep(0.9986, 0.9993, moonDot);
			let moonHalo = pow(max(moonDot, 0.0), 42.0) * 0.26 + pow(max(moonDot, 0.0), 12.0) * 0.08;
			col = mix(col + vec3f(0.85, 0.92, 1.0) * moonHalo * nightMask, vec3f(1.0000, 0.9686, 0.8784), moonDisc * nightMask);
		}
	}

	// 2-layer crisp sculptural Makoto Shinkai cumulus towers & wind-swept cirrus ribbons (disabled in Dungeon).
	if (ray.y > 0.015 && outdoorF > 0.02) {
		let driftAng = env.skyTime.y * 0.06;
		let ca = cos(driftAng);
		let sa = sin(driftAng);
		let rotRay = vec3f(ray.x * ca - ray.z * sa, ray.y, ray.x * sa + ray.z * ca);
		let az = atan2(rotRay.z, rotRay.x);
		let el = asin(clamp(rotRay.y, -1.0, 1.0));
		let rotSun = vec3f(sunDir.x * ca - sunDir.z * sa, max(sunDir.y, 0.45), sunDir.x * sa + sunDir.z * ca);
		let sunAz = atan2(rotSun.z, rotSun.x);

		// Layer 2: delicate wind-swept high-altitude cirrus ribbons across open cobalt upper sky.
		let wispP = vec3f(rotRay.x * 3.8 + rotRay.y * 4.5, rotRay.y * 15.0, rotRay.z * 3.8 - rotRay.y * 2.5);
		let wispN = anNoise3(wispP + vec3f(5.1, 2.3, 8.7)) * 0.65
			+ anNoise3(wispP * 2.4 + vec3f(13.4, 7.1, 3.9)) * 0.35;
		let wispMask = smoothstep(0.65, 0.76, wispN) * smoothstep(0.24, 0.36, ray.y) * smoothstep(0.74, 0.42, ray.y) * 0.40 * outdoorF;
		col = mix(col, mix(midCol, cLitCol, 0.90), wispMask);

		// Layer 1: discrete sculptural cumulus towers separated by wide cobalt sky (>=55% blue sky, 0 interior holes).
		let baseSdf = anCumulusSdf(az, el);
		let ruffle = anCauliflowerRuffle(rotRay);
		let cloudSdf = baseSdf + (ruffle.x - 0.34) * 0.032;
		// Crisp anime cel cloud boundary (~0.0045 rad = ~2px AA, never blurry low-res fog).
		let cloudAlpha = smoothstep(0.000, 0.0045, cloudSdf) * smoothstep(0.025, 0.068, ray.y) * outdoorF;

		if (cloudAlpha > 0.004) {
			// Fast bullseye-free painter's self-shadowing (1 shifted SDF tap, tight saturation past rim):
			// sunlit upper domes glow pure warm-white (#FFFDF8) while flat undersides hold sculpted lavender-blue (#91ADDC).
			let sunAzStep = sin(sunAz - az) * 0.032;
			let sdfSun = anCumulusSdf(az + sunAzStep, el + 0.034);
			let puffRelief = clamp((ruffle.y - 0.36) * 0.42, -0.10, 0.22);

			let crownLit = 1.0 - smoothstep(-0.004, 0.017, sdfSun);
			let heightLit = smoothstep(0.058, 0.205, el);
			let litVal = clamp(crownLit * 0.62 + heightLit * 0.38 + puffRelief * 0.22 + 0.06, 0.0, 1.0);

			let cBand1 = smoothstep(0.18, 0.32, litVal);
			let cBand2 = smoothstep(0.36, 0.50, litVal);
			let cMidCol = mix(cShdCol, cLitCol, 0.64);
			var cloudCol = mix(mix(cShdCol, cMidCol, cBand1), cLitCol, cBand2);

			// Crisp silver/gold sun-lining rim along upper cloud silhouettes.
			let rimEdge = smoothstep(0.000, 0.0045, cloudSdf) * (1.0 - smoothstep(0.006, 0.018, cloudSdf)) * smoothstep(0.08, 0.16, el);
			let liningCol = mix(vec3f(1.000, 0.996, 0.985), vec3f(1.000, 0.953, 0.769), duskF);
			cloudCol = mix(cloudCol, liningCol, rimEdge * (0.48 + 0.45 * pow(sunDot, 3.0)) * dayF);

			let bottomHaze = 1.0 - smoothstep(0.042, 0.098, el);
			cloudCol = mix(cloudCol, mix(cShdCol, horCol, 0.72), bottomHaze * 0.44);
			col = mix(col, cloudCol, cloudAlpha * 0.98);
		}
	}

	// 2-layer soft distant anime hills / mountains melting smoothly into the horizon.
	let azH = atan2(ray.z, ray.x);
	let farRidge = 0.064
		+ 0.056 * (0.5 + 0.5 * sin(azH * 3.0 + 0.95))
		+ 0.026 * (0.5 + 0.5 * sin(azH * 7.0 - 1.25))
		+ 0.012 * (0.5 + 0.5 * sin(azH * 13.0 + 2.05));
	let farMask = smoothstep(farRidge + 0.014, farRidge - 0.006, ray.y) * smoothstep(-0.04, 0.010, ray.y);
	let farBaseFade = smoothstep(-0.004, farRidge * 0.85, ray.y);
	col = mix(col, mix(horCol, farHill, 0.34 + farBaseFade * 0.66), farMask * 0.86);

	let nearRidge = 0.028
		+ 0.038 * (0.5 + 0.5 * sin(azH * 4.0 + 2.45))
		+ 0.018 * (0.5 + 0.5 * sin(azH * 9.0 + 0.55))
		+ 0.009 * (0.5 + 0.5 * sin(azH * 17.0 - 0.80));
	let nearMask = smoothstep(nearRidge + 0.010, nearRidge - 0.004, ray.y) * smoothstep(-0.03, 0.006, ray.y);
	let nearBaseFade = smoothstep(-0.004, nearRidge * 0.85, ray.y);
	col = mix(col, mix(horCol, nearHill, 0.28 + nearBaseFade * 0.72), nearMask * 0.84);

	return clamp(col, vec3f(0.042), vec3f(0.985));
}
`;

/*
================
animeSkyShaderSource

Makoto Shinkai 3-stop sky with sculptural 2-layer procedural cumulus clouds,
2-layer distant hills, and night stars/moon across 4 lighting states. Outputs
MRT target 1 (MAT_SKY) when mrt is true.
================
*/
export function animeSkyShaderSource( mrt: boolean ): string {
	return (
		ENVIRONMENT_STRUCT_WGSL +
		`
@group(0) @binding(0) var<uniform> env:Environment;
struct SkyOut {@builtin(position) position:vec4f,@location(0) ray:vec3f}
${mrt ? "struct SkyFragOut {@location(0) color:vec4f,@location(1) normalMat:vec4f}" : ""}
@vertex fn vs(@builtin(vertex_index) i:u32)->SkyOut {
 let p=array<vec2f,6>(vec2f(-1,1),vec2f(-1,-1),vec2f(1,-1),vec2f(-1,1),vec2f(1,-1),vec2f(1,1))[i];
 var o:SkyOut;o.position=vec4f(p,1,1);o.ray=env.forward.xyz+p.x*env.right.xyz+p.y*env.up.xyz;return o;
}
${ANIME_COMMON_WGSL}
@fragment fn fs(o:SkyOut)->${mrt ? "SkyFragOut" : "@location(0) vec4f"} {
 let col=anSkyColor(o.ray);
 ${mrt ? "return SkyFragOut(vec4f(col,1.0),vec4f(0.5,0.5,MAT_SKY,0.0));" : "return vec4f(col,1.0);"}
}`
	);
}
