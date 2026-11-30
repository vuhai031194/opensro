/*
===========================================================================

ink-wash-shader.ts - WGSL sources for the 4-layer "Muc Mai v2" visual style

Port-only, not native. Pure shader-text builders (zero WebGPU API calls, so
Default compiles none of these modules). Owned by device/device.ts alongside
pipelines.ts and consumed lazily only when Visual is set to "muc-mai":
  - inkWashImageMrtSource: MRT-compatible fullscreen image sibling
  - inkWashSkyShaderSource: direct warm Xuan paper sky + subtle ink clouds +
    2-layer procedural distant mountains (Vien Son), with day/dusk/night sync
  - inkWashGeometrySource: 4-layer 3D transformation (Mip LOD bias + 5-tap
    terrain UV smooth + worldXZ watercolor brush wash + clean stone mortar +
    High-Key 4-step soft ink-wash lighting + mineral pigment purification +
    unified Tam Vien fog + MRT normalMat output for Pass 1 & Pass 2)

===========================================================================
*/
import { NATIVE_CHARACTER_LIGHTING } from "@/engine/foundation/rendering/video-options";

// Shared Environment uniform struct (448 bytes, environment-block.ts).
export const ENVIRONMENT_STRUCT_WGSL =
	`struct Environment {zenith:vec4f,horizon:vec4f,diffuse:vec4f,ambient:vec4f,forward:vec4f,right:vec4f,up:vec4f,fog:vec4f,settings:vec4f,water:vec4f,shadow:vec4f,scatter:vec4f,skyTime:vec4f,sun:vec4f,lunar:vec4f,stars:array<vec4f,3>,terrainFog:vec4f,terrainBand:vec4f,reflection:vec4f,sunDirection:vec4f,stages:vec4f,stages2:vec4f,shadowMatrix:mat4x4f}`;

// Must stay aligned with pipelines.ts constants.
const SUN_HDR_GAIN = 4.0;
const SUN_SHADOW_STRENGTH = 1.0;
const SUN_SHADOW_TEXEL = 1.0 / 2048.0;
const SUN_SHADOW_FADE = 0.45;

// Shared WGSL helpers for day/dusk/night Xuan paper palette, procedural noise,
// and direct Xuan paper sky + Vien Son distant mountains (used identically by
// both inkWashSkyShader and sky-dome mesh k==1 inside inkWashGeometrySource).
const INK_WASH_COMMON_WGSL = `
const MAT_SKY: f32 = 0.00;
const MAT_TERRAIN: f32 = 0.15;
const MAT_BUILDING: f32 = 0.35;
const MAT_FOLIAGE: f32 = 0.55;
const MAT_CHARACTER: f32 = 0.75;
const MAT_WATER: f32 = 0.90;

fn iwLuma(c: vec3f) -> f32 {
	return dot(c, vec3f(0.299, 0.587, 0.114));
}

fn iwHash21(p: vec2f) -> f32 {
	var p3 = fract(vec3f(p.x, p.y, p.x) * 0.1031);
	p3 += vec3f(dot(p3, p3.yzx + vec3f(33.33)));
	return fract((p3.x + p3.y) * p3.z);
}

fn iwNoise2(p: vec2f) -> f32 {
	let i = floor(p);
	let f = fract(p);
	let s = f * f * (3.0 - 2.0 * f);
	return mix(
		mix(iwHash21(i), iwHash21(i + vec2f(1.0, 0.0)), s.x),
		mix(iwHash21(i + vec2f(0.0, 1.0)), iwHash21(i + vec2f(1.0, 1.0)), s.x),
		s.y
	);
}

fn iwDayFactor() -> f32 {
	let horL = iwLuma(env.horizon.rgb);
	let diffL = iwLuma(env.diffuse.rgb);
	let ambL = iwLuma(env.ambient.rgb);
	let bright = max(horL, diffL * 1.45 + ambL * 0.55);
	// Keep full High-Key Xuan paper through daytime & golden-hour; transition smoothly into indigo night only at real dusk/night.
	return smoothstep(0.10, 0.34, bright);
}

fn iwDuskFactor(dayF: f32) -> f32 {
	let warmth = clamp((env.horizon.r - env.horizon.b) * 1.6, 0.0, 1.0);
	let horL = iwLuma(env.horizon.rgb);
	return warmth * smoothstep(0.12, 0.34, horL) * (1.0 - smoothstep(0.46, 0.72, horL)) * dayF * 0.45;
}

fn iwDungeonFactor() -> f32 {
	return 1.0 - smoothstep(0.005, 0.04, iwLuma(env.diffuse.rgb));
}

fn iwPaperBase(dayF: f32, duskF: f32, dungeonF: f32) -> vec3f {
	let dayPaper = vec3f(0.949, 0.906, 0.812);
	let duskPaper = vec3f(0.948, 0.892, 0.790);
	let nightPaper = vec3f(0.320, 0.368, 0.425);
	let skyPaper = mix(nightPaper, mix(dayPaper, duskPaper, duskF), dayF);
	return mix(skyPaper, vec3f(0.420, 0.435, 0.455), dungeonF * 0.65);
}

fn iwMistColor(dayF: f32, duskF: f32, dungeonF: f32) -> vec3f {
	let dayMist = vec3f(0.945, 0.902, 0.812);
	let duskMist = vec3f(0.942, 0.884, 0.782);
	let nightMist = vec3f(0.295, 0.345, 0.405);
	let outdoor = mix(nightMist, mix(dayMist, duskMist, duskF), dayF);
	return mix(outdoor, vec3f(0.320, 0.340, 0.365), dungeonF * 0.72);
}

// Direct warm Xuan paper sky (R - G >= +10, R - B >= +32 in day) + subtle
// drifting pale ink-wash clouds + 2-layer seamless Vien Son distant mountains.
fn iwSkyColor(rayIn: vec3f) -> vec3f {
	let ray = normalize(rayIn);
	let dayF = iwDayFactor();
	let duskF = iwDuskFactor(dayF);

	let dayHorizon = vec3f(0.953, 0.910, 0.824);
	let dayZenith = vec3f(0.929, 0.878, 0.776);
	let duskHorizon = vec3f(0.948, 0.890, 0.786);
	let duskZenith = vec3f(0.912, 0.848, 0.742);
	let nightHorizon = vec3f(0.320, 0.372, 0.435);
	let nightZenith = vec3f(0.205, 0.252, 0.315);

	let horCol = mix(nightHorizon, mix(dayHorizon, duskHorizon, duskF), dayF);
	let zenCol = mix(nightZenith, mix(dayZenith, duskZenith, duskF), dayF);
	let elev = clamp(ray.y * 1.65, 0.0, 1.0);
	var col = mix(horCol, zenCol, smoothstep(0.0, 1.0, elev));

	// Subtle horizontal drifting ink-wash cloud wisps (low contrast, keeps sky warm & bright).
	if (ray.y > 0.03) {
		let proj = ray.xz / max(ray.y + 0.16, 0.16);
		let drift = vec2f(env.skyTime.y * 0.012, 0.0);
		let c1 = iwNoise2(proj * vec2f(1.2, 2.8) + drift);
		let c2 = iwNoise2(proj * vec2f(2.6, 5.4) + drift * 1.4 + vec2f(11.3, 4.7));
		let cloud = c1 * 0.62 + c2 * 0.38;
		let band = smoothstep(0.56, 0.80, cloud) * smoothstep(0.04, 0.16, ray.y) * smoothstep(0.70, 0.22, ray.y);
		let cloudWash = mix(vec3f(0.255, 0.305, 0.365), vec3f(0.862, 0.822, 0.742), dayF);
		col = mix(col, cloudWash, band * 0.22);
	}

	// 2-layer seamless procedural Vien Son (distant ink mountains) along horizon.
	let az = atan2(ray.z, ray.x);
	let farRidge = 0.042
		+ 0.048 * (0.5 + 0.5 * sin(az * 3.0 + 0.85))
		+ 0.024 * (0.5 + 0.5 * sin(az * 7.0 - 1.35))
		+ 0.012 * (0.5 + 0.5 * sin(az * 13.0 + 2.15));
	let farMask = smoothstep(farRidge + 0.016, farRidge - 0.008, ray.y) * smoothstep(-0.04, 0.012, ray.y);
	let farBaseFade = smoothstep(-0.01, farRidge * 0.85, ray.y);
	let farInk = mix(vec3f(0.250, 0.298, 0.355), vec3f(0.872, 0.836, 0.760), dayF);
	col = mix(col, mix(horCol, farInk, 0.35 + farBaseFade * 0.65), farMask * 0.62);

	let nearRidge = 0.018
		+ 0.032 * (0.5 + 0.5 * sin(az * 4.0 + 2.55))
		+ 0.017 * (0.5 + 0.5 * sin(az * 9.0 + 0.45))
		+ 0.009 * (0.5 + 0.5 * sin(az * 17.0 - 0.90));
	let nearMask = smoothstep(nearRidge + 0.011, nearRidge - 0.005, ray.y) * smoothstep(-0.03, 0.008, ray.y);
	let nearBaseFade = smoothstep(-0.01, nearRidge * 0.85, ray.y);
	let nearInk = mix(vec3f(0.215, 0.262, 0.318), vec3f(0.822, 0.785, 0.712), dayF);
	col = mix(col, mix(horCol, nearInk, 0.28 + nearBaseFade * 0.72), nearMask * 0.58);

	return col;
}
`;

export const INK_WASH_IMAGE_MRT_SOURCE = `
@group(0) @binding(0) var imageSampler:sampler;
@group(0) @binding(1) var imageTexture:texture_2d<f32>;
struct Out {@builtin(position) position:vec4f,@location(0) uv:vec2f}
struct FragOut {@location(0) color:vec4f,@location(1) normalMat:vec4f}
@vertex fn vs(@builtin(vertex_index) i:u32)->Out {
 let positions=array<vec2f,6>(vec2f(-1,1),vec2f(-1,-1),vec2f(1,-1),vec2f(-1,1),vec2f(1,-1),vec2f(1,1));
 var out:Out;let p=positions[i];out.position=vec4f(p,0,1);out.uv=vec2f((p.x+1)*0.5,(1-p.y)*0.5);return out;
}
@fragment fn fs(input:Out)->FragOut {
 return FragOut(textureSample(imageTexture,imageSampler,input.uv),vec4f(0.5,0.5,0.0,0.0));
}`;

/*
================
inkWashSkyShaderSource

Direct warm Xuan paper sky with drifting pale ink clouds and 2-layer Vien Son
distant mountains. Outputs MRT target 1 (MAT_SKY) when mrt is true.
================
*/
export function inkWashSkyShaderSource( mrt: boolean ): string {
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
${INK_WASH_COMMON_WGSL}
@fragment fn fs(o:SkyOut)->${mrt ? "SkyFragOut" : "@location(0) vec4f"} {
 let col=iwSkyColor(o.ray);
 ${mrt ? "return SkyFragOut(vec4f(col,1.0),vec4f(0.5,0.5,MAT_SKY,0.0));" : "return vec4f(col,1.0);"}
}`
	);
}

/*
================
inkWashGeometrySource

Complete 4-layer Muc Mai v2 geometry shader. Keeps exact bind-group layout
compatibility with pipelines.ts geometrySource (bindings 0..15, plus 16 when
rowStates is true) so geometry.ts swaps pipelines cleanly in one pass.
================
*/
export function inkWashGeometrySource( rowStates: boolean, mrt: boolean ): string {
	return (
		ENVIRONMENT_STRUCT_WGSL +
		`
const nativeCharacterLighting:bool=${NATIVE_CHARACTER_LIGHTING};
@group(0) @binding(0) var<uniform> transform:mat4x4f;
struct Instance {matrix:mat4x4f,opacity:vec4f,color:vec4f,window:vec4f,pointPosition:vec4f,pointAmbient:vec4f,pointDiffuse:vec4f}
@group(0) @binding(1) var<storage,read> instances:array<Instance>;
struct Material {color:vec4f,options:vec4f,skin:vec4f,window:vec4f,lighting:vec4f,policy:vec4f,localFog:vec4f,localFogSettings:vec4f,ambient:vec4f,uvU:vec4f,uvV:vec4f,reflection:vec4f,equipmentColor:vec4f,equipmentUV:vec4f,stage:vec4f,stagePolicy:vec4f,textureFactor:vec4f,multiTex:vec4f}
@group(0) @binding(2) var<uniform> material:Material;
${rowStates ? "@group(0) @binding(16) var<storage,read> rowStates:array<vec4f>;\n" : ""}
struct StageInputs {texture:vec4f,diffuse:vec4f,specular:vec4f,factor:vec4f}
fn stageArgument(arg:u32,i:StageInputs)->vec4f {
 let selector=arg&15u;var value=i.diffuse;
 if(selector==2u){value=i.texture;}else if(selector==3u){value=i.factor;}else if(selector==4u){value=i.specular;}else if(selector==5u){value=vec4f(0);}
 if((arg&32u)!=0u){value=vec4f(value.a);}
 if((arg&16u)!=0u){value=vec4f(1)-value;}
 return value;
}
fn stageEvaluate(op:u32,a:vec4f,b:vec4f,a0:vec4f,i:StageInputs)->vec4f {
 switch(op){
  case 2u:{return a;} case 3u:{return b;} case 4u:{return a*b;} case 5u:{return a*b*2.0;} case 6u:{return a*b*4.0;}
  case 7u:{return a+b;} case 8u:{return a+b-0.5;} case 9u:{return (a+b-0.5)*2.0;} case 10u:{return a-b;}
  case 11u:{return a+b-a*b;} case 12u,16u:{return a*i.diffuse.a+b*(1.0-i.diffuse.a);}
  case 13u:{return a*i.texture.a+b*(1.0-i.texture.a);} case 14u:{return a*i.factor.a+b*(1.0-i.factor.a);}
  case 15u:{return a+b*(1.0-i.texture.a);}
  case 18u:{return a+a.a*b;} case 19u:{return a*b+a.a;} case 20u:{return (1.0-a.a)*b+a;} case 21u:{return (1.0-a)*b+a.a;}
  case 24u:{return vec4f(4.0*dot(a.rgb-0.5,b.rgb-0.5));}
  case 25u:{return a0+a*b;} case 26u:{return a0*a+(1.0-a0)*b;}
  default:{return a*b;}
 }
}
fn stageColor(stage:vec4f,i:StageInputs)->vec4f {
 let colorOp=u32(stage.x);let colorArgs=u32(stage.y);let alphaOp=u32(stage.z);let alphaArgs=u32(stage.w);
 if(colorOp==1u){return i.diffuse;}
 let rgb=clamp(stageEvaluate(colorOp,stageArgument(colorArgs/64u,i),stageArgument(colorArgs%64u,i),i.diffuse,i),vec4f(0),vec4f(1)).rgb;
 if(colorOp==24u){return vec4f(rgb,rgb.r);}
 if(alphaOp==1u){return vec4f(rgb,i.diffuse.a);}
 let alpha=clamp(stageEvaluate(alphaOp,stageArgument(alphaArgs/64u,i),stageArgument(alphaArgs%64u,i),i.diffuse,i),vec4f(0),vec4f(1)).a;
 return vec4f(rgb,alpha);
}
@group(0) @binding(3) var textureSampler:sampler;
@group(0) @binding(4) var albedo:texture_2d_array<f32>;
@group(0) @binding(5) var<uniform> env:Environment;
@group(0) @binding(13) var sunShadowMap:texture_depth_2d;
@group(0) @binding(14) var sunShadowSampler:sampler_comparison;
@group(0) @binding(15) var ambientOcclusionMap:texture_2d<f32>;
fn ambientOcclusionFactor(fragCoord:vec2f)->f32{
 let size=vec2i(textureDimensions(ambientOcclusionMap));
 let px=clamp(vec2i(fragCoord*0.5),vec2i(0),size-vec2i(1));
 return textureLoad(ambientOcclusionMap,px,0).r;
}
fn lightDirection()->vec3f{
 let sun=env.sunDirection.xyz;
 if(dot(sun,sun)>0.01){
  return normalize(vec3f(sun.x,max(sun.y,0.48),sun.z));
 }
 return normalize(vec3f(0.55,0.78,0.32));
}
fn sunShadowFactor(world:vec3f)->f32{
 let clip=env.shadowMatrix*vec4f(world,1.0);
 let uv=vec2f(clip.x*0.5+0.5,0.5-clip.y*0.5);
 if(uv.x<0.0||uv.x>1.0||uv.y<0.0||uv.y>1.0||clip.z>1.0||clip.z<0.0){return 1.0;}
 var sum=0.0;
 for(var y:i32=-1;y<=1;y++){
  for(var x:i32=-1;x<=1;x++){
   sum+=textureSampleCompareLevel(sunShadowMap,sunShadowSampler,uv+vec2f(f32(x),f32(y))*${SUN_SHADOW_TEXEL},clip.z);
  }
 }
 let border=1.0-smoothstep(${SUN_SHADOW_FADE},0.5,max(abs(uv.x-0.5),abs(uv.y-0.5)));
 return mix(1.0,sum/9.0,border);
}
struct SkinVertex {joints:vec4u,weights:vec4f}
@group(0) @binding(6) var<storage,read> skinVertices:array<SkinVertex>;
@group(0) @binding(7) var<storage,read> bones:array<mat4x4f>;
@group(0) @binding(8) var sphereMap:texture_2d_array<f32>;
@group(0) @binding(9) var waterMirror:texture_2d<f32>;
struct WaterPass {matrix:mat4x4f,plane:vec4f,bump:vec4f,projection:vec4f}
@group(0) @binding(10) var<uniform> waterPass:WaterPass;
@group(0) @binding(11) var waterBumpSampler:sampler;
@group(0) @binding(12) var waterMirrorSampler:sampler;
fn waterBumpOffset(uv:vec2f)->vec2f{
 if(material.reflection.w<0.5){return vec2f(0);}
 let dudv=(textureSampleLevel(sphereMap,waterBumpSampler,uv*vec2f(.25,-.25)+vec2f(0,1),0,0).rg*255.0-128.0)/127.0;
 return vec2f(dot(waterPass.bump.xy,dudv),dot(waterPass.bump.zw,dudv));
}
${INK_WASH_COMMON_WGSL}

fn iwOctEncode(nIn: vec3f) -> vec2f {
	let denom = max(abs(nIn.x) + abs(nIn.y) + abs(nIn.z), 1e-5);
	let n = nIn / denom;
	var p = n.xy;
	if (n.z < 0.0) {
		let sx = select(-1.0, 1.0, p.x >= 0.0);
		let sy = select(-1.0, 1.0, p.y >= 0.0);
		p = (vec2f(1.0) - abs(p.yx)) * vec2f(sx, sy);
	}
	return p * 0.5 + vec2f(0.5);
}

fn iwViewNormal(worldN: vec3f) -> vec3f {
	let camR = normalize(env.right.xyz);
	let camU = normalize(env.up.xyz);
	let camF = normalize(env.forward.xyz);
	let nv = vec3f(dot(worldN, camR), dot(worldN, camU), -dot(worldN, camF));
	let len = length(nv);
	return select(vec3f(0.0, 0.0, 1.0), nv / len, len > 1e-5);
}

// High-Key 4-step soft ink-wash shading ramp + sky hemisphere fill (AD v2 4.2).
// Branchless & noise-free in the hot fragment path for Pascal GTX 1050 Ti speed.
fn iwInkLighting(
	worldN: vec3f,
	sunShade: f32,
	occlusion: f32,
	dayF: f32,
	duskF: f32,
	dungeonF: f32,
	isCharacter: bool,
	pointBonus: vec3f
) -> vec3f {
	let L = lightDirection();
	let ndotl = dot(worldN, L);
	var wrap = clamp(ndotl * 0.55 + 0.45, 0.0, 1.0);
	wrap = clamp(wrap * mix(0.64, 1.0, sunShade) * mix(0.76, 1.0, occlusion), 0.0, 1.0);

	let s1 = smoothstep(0.14, 0.24, wrap);
	let s2 = smoothstep(0.36, 0.48, wrap);
	let s3 = smoothstep(0.66, 0.78, wrap);
	// Lift architectural stone/sculpture shadow floor to clear Dam Mac (#9B9587-#B6B0A2)
	// across all daytime sun angles while keeping characters deep Nung Mac (0.34).
	let floorVal = select(0.61, 0.34, isCharacter);
	let ceilVal = select(1.06, 1.05, isCharacter);
	let banded = floorVal + (s1 * 0.24 + s2 * 0.38 + s3 * 0.38) * (ceilVal - floorVal);
	let continuous = mix(floorVal, ceilVal, wrap);
	let shadeLevel = mix(continuous, banded, select(0.46, 0.54, isCharacter));

	// Sky hemisphere fill keeps horizontal ledges, balusters, and roofs bright Xuan.
	let hemiFill = (worldN.y * 0.5 + 0.5) * select(0.14, 0.08, isCharacter);

	let coolShadowDay = vec3f(0.79, 0.80, 0.80);
	let coolShadowDusk = vec3f(0.72, 0.70, 0.76);
	let coolShadowNight = vec3f(0.38, 0.44, 0.54);
	let shadowTint = mix(coolShadowNight, mix(coolShadowDay, coolShadowDusk, duskF), dayF);

	let warmLitDay = vec3f(1.03, 1.00, 0.94);
	let warmLitDusk = vec3f(1.05, 0.94, 0.80);
	let warmLitNight = vec3f(0.64, 0.70, 0.80);
	let litTint = mix(warmLitNight, mix(warmLitDay, warmLitDusk, duskF), dayF);

	let tint = mix(shadowTint, litTint, smoothstep(floorVal, ceilVal * 0.92, shadeLevel));
	let outdoor = tint * (shadeLevel + hemiFill);
	let dungeonLit = vec3f(0.54, 0.57, 0.62) * (shadeLevel + 0.10) + pointBonus * 0.75;
	return mix(outdoor + pointBonus * 0.30, dungeonLit, dungeonF);
}

// Fast branchless RGB mineral pigment wash for buildings, statues, roofs, characters (AD v2 4.1 & 4.4).
// Strictly gates focal mineral colors (Vermilion, Ochre-Gold, Glazed Indigo) and warm wood
// so stone balustrades stay clean Dam Mac, gold dragons shine luminous Kim Sa, and dark ink
// calligraphy ("馬") stays razor-sharp black-on-parchment.
fn iwMineralBuildingWash(rawRgb: vec3f, paperCol: vec3f, isCharacter: bool, preserveDark: bool) -> vec4f {
	let cMax = max(rawRgb.r, max(rawRgb.g, rawRgb.b));
	let cMin = min(rawRgb.r, min(rawRgb.g, rawRgb.b));
	let chroma = cMax - cMin;
	let sat = select(0.0, chroma / cMax, cMax > 1e-4);
	let luma = iwLuma(rawRgb);

	// True Vermilion requires clear red dominance over green & bright pigment energy, so
	// dark wooden chests and orange-gold dragon scale seams never get misclassified as red!
	let isRedHue = smoothstep(0.10, 0.24, rawRgb.r - max(rawRgb.g, rawRgb.b))
		* smoothstep(1.42, 1.72, rawRgb.r / max(rawRgb.g, 0.01))
		* smoothstep(0.36, 0.52, cMax)
		* smoothstep(0.36, 0.54, sat);
	// Luminous Kim Sa / Ochre-Gold captures full golden dragon scales, mane, and brass chest plates.
	let isGoldHue = smoothstep(0.06, 0.18, min(rawRgb.r, rawRgb.g * 1.32) - rawRgb.b)
		* (1.0 - smoothstep(0.24, 0.42, abs(rawRgb.r - rawRgb.g * 1.32)))
		* smoothstep(0.38, 0.56, sat)
		* smoothstep(0.18, 0.34, cMax)
		* (1.0 - isRedHue);
	let isBlueHue = smoothstep(0.02, 0.11, rawRgb.b - rawRgb.r)
		* smoothstep(0.14, 0.30, sat) * (1.0 - isRedHue);
	// Clean warm walnut-ochre watercolor wash for dark wooden chests & beams (strips dark 2005 grit).
	let isWoodHue = smoothstep(1.12, 1.45, rawRgb.r / max(rawRgb.g, 0.01))
		* smoothstep(1.15, 1.55, rawRgb.g / max(rawRgb.b, 0.01))
		* smoothstep(0.26, 0.46, sat)
		* (1.0 - smoothstep(0.32, 0.48, luma))
		* smoothstep(0.02, 0.10, cMax)
		* (1.0 - isRedHue) * (1.0 - isGoldHue);

	// Target traditional mineral colors (AD v2 section 5.1) for focal accents:
	// Vermilion (#B64632), luminous Kim Sa (#C99F3D-#E0BA58) with sepia-ink scale creases keyed
	// on green-to-red warmth & luma valleys (dragon scale seams have R high, G lower),
	// Deep Glazed Indigo (#24435A), and clean compressed warm watercolor wood.
	let cMaxClamped = clamp(cMax, 0.0, 1.0);
	let vermilion = vec3f(0.72, 0.26, 0.18) * mix(0.45, 1.25, cMaxClamped);
	var ochreGold = vec3f(0.88, 0.69, 0.27) * mix(0.50, 1.12, mix(cMaxClamped, sqrt(cMaxClamped), 0.55));
	let goldGrRatio = rawRgb.g / max(rawRgb.r, 0.01);
	let scaleGroove = smoothstep(0.70, 0.52, goldGrRatio) * smoothstep(0.68, 0.36, luma);
	ochreGold = mix(ochreGold, vec3f(0.20, 0.15, 0.09), scaleGroove * 0.85);
	let glazedIndigo = vec3f(0.20, 0.36, 0.49) * mix(0.45, 1.18, cMaxClamped);
	let woodWash = vec3f(0.50, 0.38, 0.26) * mix(0.78, 1.04, smoothstep(0.06, 0.36, luma));

	// Neutral stone / plaster / balustrades -> airy High-Key Xuan stone; preserveDark is enabled
	// strictly on alpha-test architectural cutouts ("馬" signboard) so black calligraphy pops cleanly
	// without dragging Five Gate eaves & roofs below Luma P10 >= 55!
	var neutralRgb: vec3f;
	if (isCharacter) {
		let charL = mix(clamp(luma, 0.0, 1.0), clamp(luma * 1.04 + 0.04, 0.0, 0.94), smoothstep(0.38, 0.76, luma));
		let charPaper = paperCol * charL;
		neutralRgb = mix(charPaper, rawRgb * (charL / max(luma, 1e-4)), 0.62);
	} else {
		let lumaClamped = clamp(luma, 0.0, 1.0);
		let midLift = mix(lumaClamped, sqrt(lumaClamped), 0.76);
		let airyStoneL = mix(0.26, 0.96, midLift);
		let darkPreserve = smoothstep(0.14, 0.35, lumaClamped);
		let signStoneL = mix(max(lumaClamped * 0.85, 0.08), airyStoneL, darkPreserve);
		let stoneL = select(airyStoneL, signStoneL, preserveDark);
		let xuanStone = paperCol * stoneL;
		let isGreenStone = rawRgb.g > rawRgb.r + 0.012 && rawRgb.g > rawRgb.b;
		let calmKeep = select(select(0.22, 0.38, rawRgb.r > rawRgb.b + 0.05 && sat > 0.20), 0.06, isGreenStone);
		neutralRgb = mix(xuanStone, rawRgb * (stoneL / max(luma, 1e-4)), calmKeep);
	}

	// Blend mutually exclusive mineral focal accents cleanly over calm Xuan base.
	var outRgb = neutralRgb;
	outRgb = mix(outRgb, woodWash, isWoodHue * select(0.78, 0.0, isCharacter));
	outRgb = mix(outRgb, mix(rawRgb, vermilion, 0.55), isRedHue * select(0.92, 0.70, isCharacter));
	outRgb = mix(outRgb, mix(rawRgb * vec3f(1.06, 1.00, 0.86), ochreGold, 0.76), isGoldHue * select(0.94, 0.65, isCharacter));
	outRgb = mix(outRgb, mix(rawRgb, glazedIndigo, 0.66), isBlueHue * select(0.92, 0.65, isCharacter));
	return vec4f(clamp(outRgb, vec3f(0.04), vec3f(0.96)), isGoldHue);
}

struct Out {@location(11) worldY:f32,@location(12) mirrorPosition:vec4f,@builtin(position) position:vec4f,@location(0) uv:vec2f,@location(1) normal:vec3f,@location(2) color:vec4f,@location(3) maskUV:vec2f,@location(4) viewZ:f32,@location(5) objectLighting:vec3f,@location(6) @interpolate(flat) opacity:f32,@location(7) worldXZ:vec2f,@location(8) @interpolate(flat) materialTint:vec3f,@location(9) sphereUV:vec2f,@location(10) equipmentUV:vec2f,@location(14) multiUV:vec2f${
			rowStates ? ",@location(13) @interpolate(flat) equipmentColor:vec3f" : ""
		}}
${mrt ? "struct FragOut {@location(0) color:vec4f,@location(1) normalMat:vec4f}" : ""}
struct ShadeResult {color:vec4f,normalMat:vec4f}

@vertex fn vs(@location(0) position:vec3f,@location(1) normal:vec3f,@location(2) uv:vec2f,@location(3) color:vec4f,@location(4) maskUV:vec2f,@builtin(instance_index) i:u32,@builtin(vertex_index) vertex:u32)->Out {
 var o:Out;let instance=instances[i].matrix;o.opacity=instances[i].opacity.x;var p=vec4f(position,1);var n=vec4f(normal,0);
 let cloth=u32(instances[i].opacity.w);
 if(material.skin.x!=0){let v=skinVertices[vertex];let base=select(select(i*u32(abs(material.skin.x)),0u,material.skin.x<0),u32(instances[i].opacity.y),instances[i].opacity.z>0);let skin=bones[base+v.joints.x]*v.weights.x+bones[base+v.joints.y]*v.weights.y+bones[base+v.joints.z]*v.weights.z+bones[base+v.joints.w]*v.weights.w;p=skin*p;n=skin*n;
  if(cloth>0u){let slot=skinVertices[cloth+vertex].joints.x;if(slot!=0xffffffffu){let c=skinVertices[2u*cloth+slot];if((c.joints.w&1u)!=0u){p=vec4f(bitcast<vec3f>(c.joints.xyz),1);}if((c.joints.w&2u)!=0u){n=vec4f(c.weights.xyz,0);}}}}
 o.worldY=(instance*p).y;
 o.worldXZ=(instance*p).xz;o.position=transform*instance*p;o.normal=(instance*n).xyz;let movingUV=vec2f(dot(vec3f(uv,1),material.uvU.xyz),dot(vec3f(uv,1),material.uvV.xyz));let movedUV=(movingUV*material.window.xy+material.window.zw)*instances[i].window.xy+instances[i].window.zw;let uvRoute=u32(material.multiTex.w);o.uv=select((uv*material.window.xy+material.window.zw)*instances[i].window.xy+instances[i].window.zw,movedUV,(uvRoute&4u)!=0u);o.multiUV=select(vec2f(0),movedUV,(uvRoute&3u)==1u);o.materialTint=select(vec3f(1),instances[i].color.rgb,material.policy.w>0.5);o.color=color*select(instances[i].color,vec4f(1,1,1,instances[i].color.a),material.policy.w>0.5);o.maskUV=maskUV;o.viewZ=o.position.w;
 let projectionScale=vec2f(length(vec3f(transform[0].x,transform[1].x,transform[2].x)),length(vec3f(transform[0].y,transform[1].y,transform[2].y)));
 o.mirrorPosition=vec4f(o.position.xy/projectionScale,0,o.position.w);
 var lightingNormal=n.xyz;
 if(material.skin.x!=0&&cloth==0u){lightingNormal=normalize(lightingNormal);}
${
			rowStates ?
				" o.equipmentUV=uv+rowStates[2u*i+1u].xy;o.equipmentColor=rowStates[2u*i].rgb;\n" :
				" o.equipmentUV=uv+material.equipmentUV.xy;\n"
		} o.sphereUV=vec2f(0);
 if((material.reflection.x>0.5&&env.reflection.w>0.5)||(uvRoute&3u)==2u){
  let reflectionNormal=(instance*vec4f(lightingNormal,0)).xyz;
  let cameraRight=normalize(vec3f(transform[0].x,transform[1].x,transform[2].x));
  let cameraUp=normalize(vec3f(transform[0].y,transform[1].y,transform[2].y));
  o.sphereUV=vec2f(dot(reflectionNormal,cameraRight),dot(reflectionNormal,cameraUp))*0.8+vec2f(0.5);
 }
 if((uvRoute&3u)==2u){o.multiUV=o.sphereUV;}
 let a=instance[0].xyz;let b=instance[1].xyz;let c=instance[2].xyz;
 let cofactors=mat3x3f(cross(b,c),cross(c,a),cross(a,b));let determinant=dot(a,cross(b,c));
 lightingNormal=cofactors*lightingNormal/select(1.0,determinant,determinant!=0.0);
 // Always pass accurate inverse-transpose world normal for Muc Mai per-pixel lighting & MRT normalMat.
 if(dot(lightingNormal,lightingNormal)>1e-8){o.normal=lightingNormal;}
 // Preserve per-actor point-light contribution for dungeons and night torches.
 let diffuseFactor=select(material.color.rgb,o.materialTint,material.policy.w>0.5);
 var pointTerm=vec3f(0.0);
 let light=instances[i];
 if(any(light.pointAmbient.rgb!=vec3f(0))||any(light.pointDiffuse.rgb!=vec3f(0))){
  let localLight=transpose(cofactors)*(light.pointPosition.xyz-instance[3].xyz)/select(1.0,determinant,determinant!=0.0);
  let delta=localLight-p.xyz;let distance=length(delta);let normalObject=select(n.xyz,normalize(n.xyz),material.skin.x!=0&&cloth==0u);
  let falloff=1.0/max(light.pointPosition.w+light.pointAmbient.w*distance+light.pointDiffuse.w*distance*distance,0.000001);
  let lambert=select(0.0,max(0.0,dot(normalObject,delta/max(distance,0.000001)))*falloff,distance>0.0);
  pointTerm=light.pointAmbient.rgb+diffuseFactor*light.pointDiffuse.rgb*lambert;
 }
 o.objectLighting=clamp(pointTerm,vec3f(0),vec3f(1));
 if(waterPass.plane.w>0.5){o.position=waterPass.matrix*instance*p;o.viewZ=o.position.w;}
 if(material.skin.w>0){
  let k=material.skin.w;var skyPosition=position;let angle=(env.skyTime.x-0.25)*6.28318530718;let sunPosition=vec3f(cos(angle),sin(angle),0)*20000.0;
  if(k==3||k==4){var a2=angle;if(k==4){let w=fract(env.skyTime.x+0.25);a2=(0.25+(w-0.25)*1.2)*6.28318530718;}
   let center=vec3f(cos(a2),sin(a2),0)*20000.0;skyPosition=center+vec3f(-position.y*sin(a2),position.y*cos(a2),position.z)*select(666.666687,1000.0,k==4);
  }
  if(waterPass.plane.w>0.5&&waterPass.plane.y>0){skyPosition.y=-skyPosition.y;}
  let z=dot(skyPosition,env.forward.xyz);o.position=vec4f(dot(skyPosition,env.right.xyz)/dot(env.right.xyz,env.right.xyz),dot(skyPosition,env.up.xyz)/dot(env.up.xyz,env.up.xyz),z,z);o.viewZ=z;
  o.normal=normalize(skyPosition);
  if(k==1){let base=mix(env.horizon.rgb,env.zenith.rgb,clamp(position.y/5000.0*env.sun.w,0,1));o.color=vec4f(mix(env.scatter.rgb,base,min(1.0,distance(position,sunPosition)/env.scatter.w)),1);}
  if(k==2){let batch=u32(maskUV.x);let alpha=env.stars[batch/4u][batch%4u];o.color.a*=f32(u32(max(0.0,alpha*env.skyTime.w))&255u)/255.0;o.position=vec4f(o.position.xy+uv*maskUV.y*env.lunar.yz*z,o.position.zw);}
  if(k==5){o.uv=uv+vec2f(env.skyTime.y);}
  if(waterPass.plane.w>0.5&&waterPass.plane.y>0){o.position.y=-o.position.y;}
 }
 return o;
}

fn shadeGeometry(input:Out,frontFacing:bool)->ShadeResult {
 if(waterPass.plane.w>0.5&&material.skin.w==0&&(input.worldY-waterPass.plane.x)*waterPass.plane.y<0){discard;}
 let skyNm=vec4f(0.5,0.5,MAT_SKY,0.0);

 // Uniform material classification flags (all depend strictly on uniform material.*).
 let isSkyMesh = material.skin.w > 0.0;
 let isTerrain = material.options.z > 0.5;
 let isTerrainLightmap = material.skin.y > 0.5;
 let isWater = material.skin.z > 0.5;
 // Only positive skin.x are characters/monsters/NPCs; negative skin.x is sharedPose
 // animated world scenery (swaying Jangan trees & banners) so trees route to foliage!
 let isCharacter = material.skin.x > 0.0;
 let isSwayingWorld = material.skin.x < 0.0;
 // Non-lightmapped alpha-test meshes (static & swaying trees + architectural cutouts like "馬")
 // plus alpha-blended swaying tree canopies (sharedPose skin.x < 0 with blend):
 let isFoliage = !isSkyMesh && !isTerrain && !isTerrainLightmap && !isWater && !isCharacter && material.stagePolicy.z < 0.5 && (material.options.x > 0.0 || (isSwayingWorld && material.stagePolicy.y < 0.5));

 // Keep all implicit-derivative calls in uniform control flow ahead of non-uniform returns.
 let uvDx = dpdx(input.uv);
 let uvDy = dpdy(input.uv);
 var reflected=vec3f(0);var equipment=vec3f(0);
 if(material.equipmentColor.w>0.0){equipment=textureSample(sphereMap,textureSampler,input.equipmentUV,0).rgb;}
 if(material.reflection.x>0.5&&env.reflection.w>0.5){reflected=textureSample(sphereMap,textureSampler,input.sphereUV,0).rgb;}
 var objectLightmap=vec3f(1);
 if(material.stagePolicy.z>0.5){objectLightmap=textureSample(sphereMap,waterBumpSampler,input.maskUV,0).rgb;}
 var waterColor=vec3f(0);
 if(isWater&&waterPass.plane.z>0.5&&waterPass.plane.w<0.5){
  let projected=input.mirrorPosition.xy/input.mirrorPosition.w;
  let offset=waterBumpOffset(input.uv);
  waterColor=textureSampleLevel(waterMirror,waterMirrorSampler,projected*waterPass.projection.xy+waterPass.projection.zw+offset,0).rgb;
 }

 let zMeters = max(input.viewZ * 0.1, 0.1);
 let layer=select(u32(env.settings.z),u32(env.lunar.x),material.skin.w==4.0);
 let layerIdx=i32(layer%textureNumLayers(albedo));
 // Layer 1: close-up mip bias strips 2005 grit on wood chests/walls while mid-ground Five Gate
 // carvings stay crisp; foliage uses soft watercolor bias (+1.35..+0.75) while saving bias-0
 // sharpTex so alpha-test architectural signs ("馬") keep razor-sharp calligraphy at zero cost.
 let flatUp = input.normal.y > 0.82 * max(length(input.normal), 1e-4);
 // Keep close-up dragon scales & carved balustrade reliefs crisp (+0.68), keep mid-ground Five Gate crisp,
 // and softly flatten distant city walls (> 22m) for clean Tam Vien hf_med <= 2.35 ("馬" uses bias-0 sharpTex).
 let bldNearFar = mix(0.68, 0.18, smoothstep(6.0, 18.0, zMeters)) + smoothstep(22.0, 44.0, zMeters) * 1.15;
 let bldBias = select(bldNearFar, 0.0, flatUp);
 let folBias = mix(1.45, 0.85, smoothstep(10.0, 34.0, zMeters));
 let lodBias = select(
  select(
   select(select(bldBias, 0.45, isCharacter), folBias, isFoliage),
   0.0,
   isSkyMesh || isTerrain || isTerrainLightmap || isWater
  ),
  0.0,
  material.equipmentColor.w > 0.0 || material.stage.x > 0.0
 );
 var baseTex = textureSampleBias(albedo, textureSampler, input.uv, layerIdx, lodBias);
 var sharpTex = baseTex;
 if (isFoliage) {
  sharpTex = textureSample(albedo, textureSampler, input.uv, layerIdx);
  baseTex = vec4f(baseTex.rgb, sharpTex.a);
 }
 // Horizontal stone plaza floors: extract crisp thin mortar from relative anisotropic mip pair
 // (+0.60 detail vs +2.25 smooth) so cracks stay clean up close AND continuous 0-24m to the stairs!
 var bldDetailRgb = baseTex.rgb;
 var bldSmoothRgb = baseTex.rgb;
 let isBuildingStatic = !isSkyMesh && !isTerrain && !isTerrainLightmap && !isWater && !isCharacter && !isFoliage;
 if (isBuildingStatic && flatUp) {
  let maxMip = f32(max(textureNumLevels(albedo), 1u) - 1u);
  let texDims = vec2f(textureDimensions(albedo));
  let dxPx = length(uvDx * texDims);
  let dyPx = length(uvDy * texDims);
  let anisoFoot = mix(min(dxPx, dyPx), max(dxPx, dyPx), 0.22);
  let baseLod = clamp(log2(max(anisoFoot, 1.0)), 0.0, maxMip);
  let detailLod = min(baseLod + 0.60, maxMip);
  let smoothLod = min(baseLod + 2.25, maxMip);
  bldDetailRgb = textureSampleLevel(albedo, textureSampler, input.uv, layerIdx, detailLod).rgb;
  bldSmoothRgb = textureSampleLevel(albedo, textureSampler, input.uv, layerIdx, smoothLod).rgb;
 }

 // Single-level terrain textures lack mipmaps: symmetric 3-tap UV smooth wipes 2005 grit at low cost.
 var terrainSmoothRgb = baseTex.rgb;
 var terrainRawLuma = iwLuma(baseTex.rgb);
 if (isTerrain) {
  let duv = max(abs(uvDx) + abs(uvDy), vec2f(0.002));
  let uvRad = clamp(length(duv) * 2.1, 0.012, 0.044);
  let t1 = textureSample(albedo, textureSampler, input.uv + vec2f(0.866, 0.500) * uvRad, layerIdx).rgb;
  let t2 = textureSample(albedo, textureSampler, input.uv + vec2f(-0.866, 0.500) * uvRad, layerIdx).rgb;
  let t3 = textureSample(albedo, textureSampler, input.uv + vec2f(0.0, -1.000) * uvRad, layerIdx).rgb;
  terrainSmoothRgb = (baseTex.rgb + t1 + t2 + t3) * 0.25;
 }

 var extraTex=vec4f(0);
 if(material.multiTex.x>0.5){extraTex=textureSampleBias(sphereMap,textureSampler,input.multiUV,0,lodBias * 0.6);}
 let tex=select(baseTex,extraTex,material.multiTex.x>1.5);

 var light=vec4f(1);
 if(isTerrainLightmap){light=textureSampleBias(albedo,textureSampler,input.uv,0,-0.5);}

 let dayF = iwDayFactor();
 let duskF = iwDuskFactor(dayF);
 let dungeonF = iwDungeonFactor();
 let paperCol = iwPaperBase(dayF, duskF, dungeonF);
 let mistCol = iwMistColor(dayF, duskF, dungeonF);

 // Layer 4A: Sky meshes (sky:1..6) stay fully harmonized with warm Xuan paper sky & Vien Son.
 if(isSkyMesh){
  let k=material.skin.w;
  if(k==1){
   // Replace blue-green 2005 sky dome directly with warm Xuan sky + ink clouds + Vien Son.
   return ShadeResult(vec4f(iwSkyColor(input.normal),1.0),skyNm);
  }
  if(k==2){
   return ShadeResult(vec4f(input.color.rgb,input.color.a*(1.0-dayF*0.95)),skyNm);
  }
  if(k==3){
   let disc=select(mix(vec3f(0.95,0.74,0.48),clamp(env.sun.rgb,vec3f(0),vec3f(1)),0.35),env.sun.rgb*${SUN_HDR_GAIN},env.stages2.x>0.5);
   let a=tex.a*select(0.0,1.0,env.skyTime.x>=0.25&&env.skyTime.x<=0.875)*0.32;
   return ShadeResult(vec4f(disc,a),skyNm);
  }
  if(k==4){
   let a=tex.a*select(0.0,1.0,(env.skyTime.x>0.75||env.skyTime.x<0.5)&&env.lunar.x<29.0);
   return ShadeResult(vec4f(mix(tex.rgb,vec3f(0.92,0.90,0.84),0.4),a),skyNm);
  }
  if(k==5){
   let cloudTint=mix(vec3f(0.28,0.33,0.40),vec3f(0.865,0.828,0.752),dayF);
   return ShadeResult(vec4f(cloudTint,tex.a*clamp(env.skyTime.z,0,1)*0.26),skyNm);
  }
  return ShadeResult(vec4f(mistCol,input.color.a*0.45),skyNm);
 }

 // Distant untextured terrain band melts seamlessly into warm Xuan mist.
 let cellDelta=floor(input.worldXZ/320.0)-env.terrainBand.xy;
 let distant=env.terrainBand.w>0.5&&dot(cellDelta,cellDelta)>env.terrainBand.z;
 if(distant&&isTerrainLightmap){discard;}
 if(distant&&isTerrain){return ShadeResult(vec4f(mistCol,1.0),vec4f(0.5,0.5,MAT_TERRAIN,0.0));}

 // World normal (flip back faces on non-terrain double-sided meshes).
 let nLen=length(input.normal);
 var worldN=select(vec3f(0.0,1.0,0.0),input.normal/nLen,nLen>1e-5);
 if(!frontFacing&&!isTerrain){worldN=-worldN;}
 let viewN=iwViewNormal(worldN);
 let octN=iwOctEncode(viewN);

 // Sun shadow & AO (if experimental stages are enabled).
 var sunShade=1.0;
 if(env.stages2.y>0.5&&material.reflection.z>0.5&&!isWater&&!isSkyMesh){
  sunShade=mix(1.0,sunShadowFactor(vec3f(input.worldXZ.x,input.worldY,input.worldXZ.y)),${SUN_SHADOW_STRENGTH});
 }
 var occlusion=1.0;
 if(env.stages2.w>0.5&&material.reflection.z>0.5&&!isWater&&!isSkyMesh&&waterPass.plane.w<0.5){
  occlusion=ambientOcclusionFactor(input.position.xy);
 }

 // Layer 2: High-Key Terrain Lightmap (multiply ZERO/SRCCOLOR) - eliminates muddy dark shadows!
 if(isTerrainLightmap){
  let rawLm=clamp(light.rgb+env.shadow.rgb,vec3f(0),vec3f(1))*sunShade*occlusion;
  let lmLuma=iwLuma(rawLm);
  let lmT=smoothstep(0.16,0.88,lmLuma);
  // Stabilize daytime Terrain Lightmap within 0.78..1.00 so Grassland stays ~165-178 Luma across
  // both high-noon sun and afternoon hillside shadows (PaperKey 32-44%, P10 125-138).
  let shadowWash=mix(vec3f(0.42,0.46,0.52),vec3f(0.78,0.79,0.77),dayF);
  let litWash=mix(vec3f(0.68,0.72,0.78),vec3f(1.00,0.99,0.94),dayF);
  var inkLight=mix(shadowWash,litWash,lmT);
  // At distant Tam Vien mist, relax multiply toward neutral 1.0 so mist stays bright.
  let farRelax=smoothstep(65.0,145.0,zMeters);
  inkLight=mix(inkLight,vec3f(1.0),farRelax*0.75);
  return ShadeResult(vec4f(inkLight,1.0),vec4f(octN,MAT_TERRAIN,0.0));
 }

 // Layer 1 + 2: Terrain Base & Overlay Layers (Jangan stone plaza vs Grassland watercolor grass & ochre dirt).
 let mask=mix(mix(input.color.x,input.color.y,input.maskUV.x),mix(input.color.z,input.color.w,input.maskUV.x),input.maskUV.y);
 if(isTerrain){
  let smoothLuma=iwLuma(terrainSmoothRgb);
  let tMax=max(terrainSmoothRgb.r,max(terrainSmoothRgb.g,terrainSmoothRgb.b));
  let tMin=min(terrainSmoothRgb.r,min(terrainSmoothRgb.g,terrainSmoothRgb.b));
  let tSat=select(0.0,(tMax-tMin)/tMax,tMax>1e-4);
  // Fast branchless RGB classification: keep olive/yellow-green dry grass blades in grassW
  // (kills orange speckles on foreground meadow) while genuine ochre dirt roads (R > G*1.12) stay dirtW.
  let grassW=smoothstep(-0.020,0.048,terrainSmoothRgb.g-terrainSmoothRgb.r*0.90)*smoothstep(0.035,0.13,terrainSmoothRgb.g-terrainSmoothRgb.b);
  let stoneW=(1.0-grassW)*(1.0-smoothstep(0.28,0.42,tSat))*smoothstep(0.16,0.34,tMax);
  let dirtW=max(0.0,1.0-grassW-stoneW);

  // World-space elongated horizontal watercolor brush sweeps (domain-warped 2-noise layered washes,
  // crisp painterly rhythm matching target-grassland while keeping 5x5 hf_med <= 1.85).
  let bUv1=vec2f(input.worldXZ.x*0.014+input.worldXZ.y*0.005,input.worldXZ.y*0.072-input.worldXZ.x*0.018);
  let n1=iwNoise2(bUv1);
  let bUv2=vec2f(input.worldXZ.x*0.028-input.worldXZ.y*0.010+n1*0.65,input.worldXZ.y*0.155+input.worldXZ.x*0.026);
  let n2=iwNoise2(bUv2);
  let washBroad=smoothstep(0.22,0.78,n1);
  let strokeLayer=smoothstep(0.32,0.68,n2);
  let brushWash=clamp(washBroad*0.50+strokeLayer*0.50,0.0,1.0);
  let paperBleed=smoothstep(0.56,0.84,washBroad*0.58+strokeLayer*0.42);

  // 1) Urban stone pavement (terrain): bright warm Xuan stone slabs + continuous 0-24m hand-drawn mortar.
  let slabTone=smoothstep(0.24,0.72,smoothLuma);
  var stoneCol=mix(paperCol*0.79,paperCol*0.93,slabTone);
  stoneCol=mix(stoneCol,paperCol*0.86,(brushWash-0.5)*0.12);
  let rawMortar=smoothstep(0.020,0.080,smoothLuma-terrainRawLuma)*smoothstep(0.16,0.32,smoothLuma);
  let mortarFade=1.0-smoothstep(24.0,42.0,zMeters);
  let mortarStrength=clamp(rawMortar*stoneW*mortarFade,0.0,1.0);
  let mortarInk=mix(vec3f(0.18,0.20,0.24),vec3f(0.25,0.24,0.22),dayF);
  stoneCol=mix(stoneCol,mortarInk,mortarStrength*0.46);

  // 2) Grassland grass: rich airy Song celadon-sage watercolor horizontal strokes + Xuan paper bleed
  // (balanced for both high-noon and afternoon lightmaps: Luma ~166-176, PaperKey ~34-44%, P90 Sat ~32%).
  let grassDark=vec3f(0.42,0.52,0.37);
  let grassMid=vec3f(0.635,0.715,0.515);
  let grassLight=vec3f(0.81,0.83,0.70);
  let gT=clamp(smoothstep(0.14,0.54,smoothLuma)*0.34+brushWash*0.70,0.0,1.0);
  var grassCol=mix(mix(grassDark,grassMid,smoothstep(0.0,0.52,gT)),grassLight,smoothstep(0.46,1.0,gT));
  grassCol=mix(grassCol,paperCol*0.92,paperBleed*0.27);

  // 3) Grassland dirt road: warm clean ochre watercolor wash (high-key Luma ~170-185).
  let dirtDark=vec3f(0.73,0.52,0.28);
  let dirtLight=vec3f(0.85,0.72,0.49);
  let dT=clamp(smoothstep(0.16,0.66,smoothLuma)*0.44+brushWash*0.56,0.0,1.0);
  var dirtCol=mix(dirtDark,dirtLight,dT);
  dirtCol=mix(dirtCol,paperCol*0.92,paperBleed*0.20);

  var terrainRgb=stoneCol*stoneW+grassCol*grassW+dirtCol*dirtW;
  // Gentle hill slope relief while keeping High-Key brightness.
  let slopeWrap=clamp(dot(worldN,lightDirection())*0.45+0.55,0.0,1.0);
  terrainRgb*=mix(0.86,1.05,slopeWrap);
  // Adapt terrain brightness cleanly to dusk/night/dungeon.
  let timeScale=mix(vec3f(0.40,0.45,0.54),mix(vec3f(1.0),vec3f(1.01,0.93,0.82),duskF),dayF);
  terrainRgb=mix(terrainRgb*timeScale,terrainRgb*vec3f(0.48,0.50,0.54),dungeonF*0.65);

  // Let Pass 2's unified Tam Vien mist handle mid/far haze; skip exp() outside water mirror capture.
  var terrainFog=smoothstep(160.0,280.0,zMeters)*0.40;
  if(waterPass.plane.w>0.5){terrainFog=clamp(1.0-exp(-max(0.0,zMeters-92.0)*0.0095),0.0,0.78);}
  terrainRgb=mix(terrainRgb,mistCol,terrainFog);
  let alpha=select(mask*material.color.a,1.0,material.stagePolicy.y>0.5);
  return ShadeResult(vec4f(clamp(terrainRgb,vec3f(0.05),vec3f(0.96)),alpha),vec4f(octN,MAT_TERRAIN,mortarStrength));
 }

 // Native alpha-test & fade logic (exact parity so foliage/cutouts never break).
 var color=vec4f(tex.rgb,select(tex.a,1.0,material.policy.z>0.5))*material.color*input.color;
 let needsSurfaceLight = (material.stage.x > 0.0 && material.options.y <= 0.5) || (!isWater && material.stagePolicy.z <= 0.5 && material.options.y <= 0.5) || isFoliage;
 var surfaceLight = vec3f(1.0);
 if (needsSurfaceLight) {
  surfaceLight = iwInkLighting(worldN,sunShade,occlusion,dayF,duskF,dungeonF,isCharacter,input.objectLighting);
 }

 if(material.stage.x>0.0){
  let unlitDiffuse=select(material.color*input.color,input.color,material.lighting.y>0.5);
  let fixedDiffuse=select(vec4f(input.color.rgb*surfaceLight,unlitDiffuse.a),unlitDiffuse,material.options.y>0.5);
  let shaderDiffuse=select(vec4f(surfaceLight,1),vec4f(1),material.options.y>0.5);
  let diffuse=select(fixedDiffuse,shaderDiffuse,material.stagePolicy.x>0.5);
  color=stageColor(material.stage,StageInputs(tex,diffuse,vec4f(0),material.textureFactor));
 }
 let fading=material.lighting.z>0.5&&input.opacity<1.0;
 let fadeAlpha=select(select(tex.a,1.0,material.lighting.w>0.5),color.a,material.stage.x>0.0)*input.opacity;
 let cutoff=select(material.options.x,floor(material.options.x*255.0*round(input.opacity*255.0)/256.0)/255.0,fading);
 let alphaFixed=floor(clamp(select(color.a,fadeAlpha,fading),0.0,1.0)*4096.0);
 let alphaByte=ceil(alphaFixed*(255.0/4096.0)-0.5);
 let reference=round(cutoff*255.0);var accepted=true;
 switch(u32(material.reflection.y)){
  case 1u:{accepted=false;} case 2u:{accepted=alphaByte<reference;}
  case 3u:{accepted=alphaByte==reference;} case 4u:{accepted=alphaByte<=reference;}
  case 5u:{accepted=alphaByte>reference;} case 6u:{accepted=alphaByte!=reference;}
  case 8u:{} default:{accepted=alphaByte>=reference;}
 }
 if(material.equipmentColor.w>0.0){accepted=material.equipmentUV.z<0.5||ceil(floor(clamp(tex.a,0.0,1.0)*4096.0)*(255.0/4096.0)-0.5)>=1.0;}
 let environmentAdd=material.reflection.x>1.5&&env.reflection.w>0.5&&input.opacity==1.0;
 if(!accepted||(environmentAdd&&!frontFacing)){discard;}

 // Determine material ID & ink edgeHint for MRT.
 // Animated world scenery (isSwayingWorld, sharedPose skin.x < 0) routes through foliage/building, not VFX.
 let isVfx = !isSwayingWorld && (material.equipmentColor.w > 0.0 || material.stage.x > 0.0);
 var matId = select(select(select(MAT_BUILDING, MAT_CHARACTER, isCharacter), MAT_FOLIAGE, isFoliage), MAT_WATER, isWater);
 var edgeHint = select(1.0, 0.0, isVfx);
 if (isFoliage) { edgeHint = 0.12; }
 else if (isWater) { edgeHint = 0.25; }

 // Layer 1 + 2 per-material surface shading.
 var lit = vec3f(0.0);
 if (isVfx) {
  // Preserve 75-90% energy & vivid hues on combat VFX, spells, and glowing weapons.
  let unlitCol = select(color.rgb, tex.rgb * input.color.rgb, material.lighting.y > 0.5);
  lit = select(clamp(select(tex.rgb * input.color.rgb * surfaceLight, unlitCol, material.options.y > 0.5) * material.options.w, vec3f(0.0), vec3f(1.0)), color.rgb, material.stage.x > 0.0);
  if (material.equipmentColor.w > 0.0) {
   lit = clamp(tex.rgb + clamp(equipment * ${
			rowStates ? "input.equipmentColor" : "material.equipmentColor.rgb"
		} * material.equipmentColor.w, vec3f(0.0), vec3f(1.0)), vec3f(0.0), vec3f(1.0));
  }
 } else if (isFoliage) {
  // Swaying animated trees (isSwayingWorld: sharedPose skin.x < 0, e.g. giant Jangan willow/ginkgo)
  // classify all green/olive/yellow-green/autumn foliage smoothly into MAT_FOLIAGE watercolor washes;
  // static alpha-test architectural cutouts ("馬" signboard) strictly reject dark calligraphy ink
  // (r <= 0.44 || g <= 0.32) and shade with bias-0 sharpTex so black text on cream board stays razor sharp!
  let rawLeaf = clamp(tex.rgb * input.color.rgb * material.color.rgb, vec3f(0.0), vec3f(1.0));
  let lMax = max(rawLeaf.r, max(rawLeaf.g, rawLeaf.b));
  let lMin = min(rawLeaf.r, min(rawLeaf.g, rawLeaf.b));
  let lSat = select(0.0, (lMax - lMin) / lMax, lMax > 1e-4);
  let isSwayLeaf = isSwayingWorld && rawLeaf.g > rawLeaf.b * 1.08 && rawLeaf.r <= rawLeaf.g * 1.48 && lSat > 0.12;
  let isGreenLeaf = !isSwayingWorld && rawLeaf.g > rawLeaf.r * 1.04 && rawLeaf.g > rawLeaf.b * 1.18 && rawLeaf.g > 0.24 && lSat > 0.22;
  let isAutumnLeaf = !isSwayingWorld && rawLeaf.r > rawLeaf.b * 1.55 && rawLeaf.g > rawLeaf.b * 1.40 &&
   rawLeaf.r >= rawLeaf.g * 0.88 && rawLeaf.r <= rawLeaf.g * 1.32 && rawLeaf.r > 0.44 && rawLeaf.g > 0.32 && lSat > 0.40;

  if (!isSwayLeaf && !isGreenLeaf && !isAutumnLeaf) {
   matId = MAT_BUILDING;
   edgeHint = 1.0;
   let sharpLeaf = clamp(sharpTex.rgb * input.color.rgb * material.color.rgb, vec3f(0.0), vec3f(1.0));
   let bldM = iwMineralBuildingWash(sharpLeaf, paperCol, false, true);
   let bldLight = mix(surfaceLight, max(surfaceLight, vec3f(0.76, 0.72, 0.62) * mix(0.50, 1.0, dayF)), bldM.a * 0.85);
   lit = clamp(bldM.rgb * bldLight, vec3f(0.06), vec3f(0.96));
  } else {
   let leafL = iwLuma(rawLeaf);
   let pineCol = vec3f(0.36, 0.47, 0.36);
   let sageCol = vec3f(0.58, 0.67, 0.51);
   let oliveDark = vec3f(0.56, 0.54, 0.34);
   let oliveLight = vec3f(0.74, 0.74, 0.50);
   let autumnDark = vec3f(0.64, 0.45, 0.19);
   let autumnLight = vec3f(0.85, 0.63, 0.25);
   let greenWash = mix(pineCol, sageCol, smoothstep(0.14, 0.58, leafL));
   let oliveWash = mix(oliveDark, oliveLight, smoothstep(0.16, 0.64, leafL));
   let autumnWash = mix(autumnDark, autumnLight, smoothstep(0.18, 0.64, leafL));
   let rgRatio = rawLeaf.r / max(rawLeaf.g, 0.01);
   let oliveMix = smoothstep(0.90, 1.04, rgRatio);
   let autumnMix = smoothstep(1.08, 1.24, rgRatio);
   let canopyBase = mix(mix(greenWash, oliveWash, oliveMix), autumnWash, autumnMix);
   let airyCanopy = mix(canopyBase, paperCol * 0.93, smoothstep(0.48, 0.86, leafL) * 0.18);
   let leafLight = mix(vec3f(0.84, 0.86, 0.83), vec3f(1.05, 1.02, 0.96), smoothstep(0.35, 1.05, iwLuma(surfaceLight)));
   lit = clamp(airyCanopy * leafLight * mix(vec3f(0.46, 0.50, 0.58), vec3f(1.0), dayF), vec3f(0.06), vec3f(0.95));
  }
 } else if (isWater) {
  let waterShading = clamp(env.water.rgb, vec3f(0.0), vec3f(1.0));
  let rawWater = select(tex.rgb * input.color.rgb * waterShading, waterColor, waterPass.plane.z > 0.5 && waterPass.plane.w < 0.5);
  let indigoWater = vec3f(0.44, 0.58, 0.65);
  lit = mix(rawWater, mix(indigoWater, paperCol * 0.88, smoothstep(0.30, 0.80, iwLuma(rawWater))), 0.42);
 } else {
  // Buildings, Jangan stone plaza pavement, stone railings, Five Gate, dragon statue, characters.
  var rawBase = tex.rgb * input.color.rgb;
  if (material.lighting.y < 0.5) { rawBase *= material.color.rgb; }
  rawBase = clamp(rawBase, vec3f(0.0), vec3f(1.0));

  if (material.multiTex.x > 0.5) {
   let second = select(extraTex, baseTex, material.multiTex.x > 1.5);
   let weight = select(second.a, material.multiTex.z, u32(material.multiTex.y) == 14u);
   rawBase = clamp(second.rgb * weight + rawBase * (1.0 - weight), vec3f(0.0), vec3f(1.0));
  }

  // Horizontal architectural stone pavement (Jangan plaza floor & stairs: upward normal, muted stone sat).
  if (isBuildingStatic && flatUp) {
   let matScale = input.color.rgb * select(material.color.rgb, vec3f(1.0), material.lighting.y >= 0.5);
   let smoothBase = clamp(bldSmoothRgb * matScale, vec3f(0.0), vec3f(1.0));
   let sMax = max(smoothBase.r, max(smoothBase.g, smoothBase.b));
   let sMin = min(smoothBase.r, min(smoothBase.g, smoothBase.b));
   let smoothSat = select(0.0, (sMax - sMin) / sMax, sMax > 1e-4);
   if (smoothSat < 0.36) {
    let detailBase = clamp(bldDetailRgb * matScale, vec3f(0.0), vec3f(1.0));
    let smLuma = iwLuma(smoothBase);
    let dtLuma = iwLuma(detailBase);
    // Bright warm Xuan stone slabs (Luma ~188-196) + crisp thin hand-drawn mortar 0-24m fading 24-42m.
    var slabCol = mix(paperCol * 0.80, paperCol * 0.93, smoothstep(0.20, 0.72, smLuma));
    let slabWash = iwNoise2(input.worldXZ * 0.028) - 0.5;
    slabCol *= (1.0 + slabWash * 0.05);
    let mortarDelta = smLuma - dtLuma;
    let midBoost = smoothstep(7.0, 18.0, zMeters);
    let mLo = mix(0.024, 0.014, midBoost);
    let mHi = mix(0.086, 0.054, midBoost);
    let rawMortar = smoothstep(mLo, mHi, mortarDelta) * smoothstep(0.16, 0.30, smLuma);
    let mortarFade = 1.0 - smoothstep(24.0, 42.0, zMeters);
    let mortarLine = clamp(rawMortar * mortarFade, 0.0, 1.0);
    let mortarInk = mix(vec3f(0.20, 0.22, 0.25), vec3f(0.28, 0.27, 0.25), dayF);
    slabCol = mix(slabCol, mortarInk, mortarLine * 0.40);

    var floorShade = vec3f(1.0);
    if (material.stagePolicy.z > 0.5) {
     let olL = iwLuma(objectLightmap * 1.45);
     floorShade = mix(vec3f(0.76, 0.78, 0.80), vec3f(1.03, 1.01, 0.96), smoothstep(0.12, 0.78, olL));
    } else if (material.options.y < 0.5) {
     floorShade = mix(vec3f(0.80, 0.82, 0.84), vec3f(1.03, 1.01, 0.96), smoothstep(0.42, 1.06, iwLuma(surfaceLight)));
    }
    let timeFloor = mix(vec3f(0.42, 0.46, 0.54), mix(vec3f(1.0), vec3f(1.01, 0.96, 0.89), duskF), dayF);
    lit = clamp(slabCol * floorShade * timeFloor, vec3f(0.06), vec3f(0.96));
    var outRgbPlaza = lit;
    if (waterPass.plane.w > 0.5) {
     outRgbPlaza = mix(lit, mistCol, clamp(1.0 - exp(-max(0.0, zMeters - 92.0) * 0.0095), 0.0, 0.78));
    }
    let outAlphaPlaza = select(select(select(color.a, 1.0, material.ambient.w > 0.5), fadeAlpha, fading), 1.0, material.stagePolicy.y > 0.5);
    return ShadeResult(vec4f(outRgbPlaza, outAlphaPlaza), vec4f(octN, MAT_TERRAIN, mortarLine));
   }
  }

  let mineralRes = iwMineralBuildingWash(rawBase, paperCol, isCharacter, false);
  let mineralBase = mineralRes.rgb;
  let goldMask = mineralRes.a;

  if (material.stagePolicy.z > 0.5) {
   // Object lightmap: lift shadow floor >= 0.77 with clean ink shadow tint (airy Five Gate & pillars).
   let olLuma = iwLuma(objectLightmap * 1.45);
   let olShade = mix(
    mix(vec3f(0.46, 0.50, 0.56), vec3f(0.77, 0.78, 0.79), dayF),
    mix(vec3f(0.74, 0.78, 0.84), vec3f(1.04, 1.01, 0.95), dayF),
    smoothstep(0.14, 0.80, olLuma)
   );
   lit = clamp(mineralBase * olShade, vec3f(0.05), vec3f(0.96));
  } else if (material.options.y > 0.5) {
   // Unlit world prop (e.g. bright lantern/sign): keep lively mineral color on Xuan paper.
   let unlitMax = max(rawBase.r, max(rawBase.g, rawBase.b));
   let unlitMin = min(rawBase.r, min(rawBase.g, rawBase.b));
   let unlitSat = select(0.0, (unlitMax - unlitMin) / unlitMax, unlitMax > 1e-4);
   let isBrightEmissive = unlitSat > 0.55 && unlitMax > 0.74;
   edgeHint = select(edgeHint, 0.0, isBrightEmissive);
   lit = select(clamp(mineralBase * mix(vec3f(0.58, 0.62, 0.68), vec3f(1.02, 0.99, 0.94), dayF), vec3f(0.06), vec3f(0.96)), rawBase, isBrightEmissive);
  } else {
   // Warm gold shadow floor keeps golden dragon scales luminous Kim Sa (#C99F3D-#E0BA58) instead of dark olive!
   let goldFloor = vec3f(0.78, 0.73, 0.62) * mix(0.48, 1.0, dayF);
   let effLight = mix(surfaceLight, max(surfaceLight, goldFloor), goldMask * select(0.88, 0.35, isCharacter));
   lit = clamp(mineralBase * effLight, vec3f(0.05), vec3f(0.96));
  }

  // Replace 2005 plastic sphere-map reflections with subtle matte mineral/gold sheen (<= 0.18x).
  if (environmentAdd) {
   let sheen = iwLuma(reflected) * 0.16;
   lit = clamp(lit + paperCol * sheen, vec3f(0.05), vec3f(0.96));
  } else if (material.reflection.x > 0.5 && env.reflection.w > 0.5 && input.opacity == 1.0) {
   let sheen = iwLuma(reflected * env.reflection.rgb) * tex.a * 0.20;
   lit = clamp(lit + mix(paperCol, vec3f(0.94, 0.80, 0.42), 0.55) * sheen, vec3f(0.05), vec3f(0.96));
  }
 }

 // Gentle far-horizon fog sync for local/dungeon fog volumes; outdoor Tam Vien mist runs in Pass 2 at 58m+.
 let fogApplies = (env.settings.y > 0.5 || material.policy.y > 0.5) && material.policy.x < 0.5;
 let shaderFog = material.policy.y > 1.5;
 var fog = 0.0;
 if (shaderFog && fogApplies) {
  let depth = input.viewZ * material.localFogSettings.y;
  let height = 1.0 - (abs(input.worldY - material.localFogSettings.z) - material.localFogSettings.w) * material.stagePolicy.w;
  fog = 1.0 - clamp(min(exp2(-depth * depth), height), 0.0, 1.0);
 } else if (fogApplies && waterPass.plane.w > 0.5) {
  // Water reflection capture (no Pass 2): apply subtle Tam Vien mist starting at 58m.
  fog = clamp(1.0 - exp(-max(0.0, zMeters - 58.0) * 0.0145), 0.0, 0.80);
 }
 let outRgb = mix(lit, mistCol, fog);
 let surfaceAlpha = select(select(color.a, clamp(input.color.a, 0.0, 1.0), isWater), select(select(1.0, color.a, material.ambient.w > 0.5), fadeAlpha, fading), material.lighting.z > 0.5);
 let outAlpha = select(surfaceAlpha, 1.0, material.stagePolicy.y > 0.5);
 return ShadeResult(vec4f(outRgb, outAlpha), vec4f(octN, matId, edgeHint));
}

@fragment fn fs(input:Out,@builtin(front_facing) frontFacing:bool)->${mrt ? "FragOut" : "@location(0) vec4f"} {
 let r=shadeGeometry(input,frontFacing);
 ${mrt ? "return FragOut(r.color,r.normalMat);" : "return r.color;"}
}
@fragment fn fsPreviewOpaque(input:Out,@builtin(front_facing) frontFacing:bool)->${
			mrt ? "FragOut" : "@location(0) vec4f"
		} {
 let r=shadeGeometry(input,frontFacing);
 ${mrt ? "return FragOut(vec4f(r.color.rgb,1.0),r.normalMat);" : "return vec4f(r.color.rgb,1.0);"}
}`
	);
}
