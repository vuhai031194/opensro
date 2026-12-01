/*
===========================================================================

ink-wash-shader.ts - WGSL sources for the "Muc Mai v6" visual style

Port-only, not native. Pure shader-text builders (zero WebGPU API calls, so
Default compiles none of these modules). Owned by device/device.ts alongside
pipelines.ts and consumed lazily only when Visual is set to "muc-mai":
  - INK_WASH_IMAGE_MRT_SOURCE: MRT-compatible fullscreen image sibling
  - inkWashSkyShaderSource: Xuan Paper Sky + 2-layer sepia Vien Son distant
    mountains synchronized across Day / Sunset / Night / Dungeon
  - inkWashGeometrySource: clean 1-tap textureSample on UV-space stylized
    textures (zero v4/v4.1 high-pass/relief or multi-tap hacks), 3-Band Soft
    Watercolor Ramp + Warm Rim #F4E6C9 + Satin Specular <= 0.32, World-Space
    Watercolor Brushwork on Terrain (12 deg XZ + triplanar slope blend, 0
    shimmer), and clean MRT normalMat (octViewNormal.rg, matId 0..6, detailHint).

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

// Shared WGSL helpers for Muc Mai v5 material IDs (0..6), synchronized
// Day/Sunset/Night/Dungeon palettes (Art Direction v5 section 3.2), and
// Xuan Paper Sky + 2-layer sepia Vien Son distant mountains.
const INK_WASH_COMMON_WGSL = `
const MAT_SKY: f32 = 0.0 / 6.0;
const MAT_TERRAIN: f32 = 1.0 / 6.0;
const MAT_BUILDING: f32 = 2.0 / 6.0;
const MAT_FOLIAGE: f32 = 3.0 / 6.0;
const MAT_CHARACTER: f32 = 4.0 / 6.0;
const MAT_WATER: f32 = 5.0 / 6.0;
const MAT_VFX: f32 = 6.0 / 6.0;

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
	return smoothstep(0.05, 0.17, bright);
}

fn iwDuskFactor(dayF: f32) -> f32 {
	let warmth = clamp((env.horizon.r - env.horizon.b) * 1.6, 0.0, 1.0);
	let horL = iwLuma(env.horizon.rgb);
	return warmth * smoothstep(0.12, 0.34, horL) * (1.0 - smoothstep(0.46, 0.72, horL)) * dayF * 0.55;
}

fn iwDungeonFactor() -> f32 {
	return 1.0 - smoothstep(0.005, 0.04, iwLuma(env.diffuse.rgb));
}

// Section 3.2 Tam Vien mist color synchronized across Day / Sunset / Night / Dungeon.
fn iwMistColor(dayF: f32, duskF: f32, dungeonF: f32) -> vec3f {
	let dayMist = vec3f(0.949, 0.925, 0.878);     // #F2ECE0
	let sunsetMist = vec3f(0.902, 0.796, 0.659);  // #E6CBA8
	let nightMist = vec3f(0.176, 0.208, 0.259);   // #2D3542
	let dungeonMist = vec3f(0.180, 0.157, 0.137); // #2E2823
	let outdoor = mix(nightMist, mix(dayMist, sunsetMist, duskF), dayF);
	return mix(outdoor, dungeonMist, dungeonF);
}

// Section 3.2 Xuan Paper Sky + subtle ink clouds + 2-layer sepia Vien Son mountains.
fn iwSkyColor(rayIn: vec3f) -> vec3f {
	let ray = normalize(rayIn);
	let dayF = iwDayFactor();
	let duskF = iwDuskFactor(dayF);
	let dungeonF = iwDungeonFactor();

	let dayZen = vec3f(0.918, 0.890, 0.824);      // #EAE3D2
	let dayHor = vec3f(0.957, 0.937, 0.890);      // #F4EFE3
	let dayFar = vec3f(0.843, 0.808, 0.737);      // #D7CEBC
	let dayNear = vec3f(0.749, 0.706, 0.624);     // #BFB49F

	let sunZen = vec3f(0.847, 0.722, 0.600);      // #D8B899
	let sunHor = vec3f(0.933, 0.831, 0.690);      // #EED4B0
	let sunFar = vec3f(0.780, 0.620, 0.482);      // #C79E7B
	let sunNear = vec3f(0.651, 0.486, 0.369);     // #A67C5E

	let nhtZen = vec3f(0.125, 0.153, 0.200);      // #202733
	let nhtHor = vec3f(0.208, 0.239, 0.286);      // #353D49
	let nhtFar = vec3f(0.169, 0.200, 0.247);      // #2B333F
	let nhtNear = vec3f(0.122, 0.145, 0.188);     // #1F2530

	let dngZen = vec3f(0.137, 0.122, 0.110);      // #231F1C
	let dngHor = vec3f(0.212, 0.184, 0.161);      // #362F29
	let dngFar = vec3f(0.173, 0.149, 0.129);      // #2C2621
	let dngNear = vec3f(0.125, 0.106, 0.094);     // #201B18

	let zenCol = mix(mix(nhtZen, mix(dayZen, sunZen, duskF), dayF), dngZen, dungeonF);
	let horCol = mix(mix(nhtHor, mix(dayHor, sunHor, duskF), dayF), dngHor, dungeonF);
	let farInk = mix(mix(nhtFar, mix(dayFar, sunFar, duskF), dayF), dngFar, dungeonF);
	let nearInk = mix(mix(nhtNear, mix(dayNear, sunNear, duskF), dayF), dngNear, dungeonF);

	let elev = clamp(ray.y * 1.65, 0.0, 1.0);
	var col = mix(horCol, zenCol, smoothstep(0.0, 1.0, elev));

	// Subtle horizontal drifting ink-wash cloud wisps in upper sky.
	if (ray.y > 0.04) {
		let proj = ray.xz / max(ray.y + 0.18, 0.18);
		let drift = vec2f(env.skyTime.y * 0.010, 0.0);
		let c1 = iwNoise2(proj * vec2f(1.15, 2.6) + drift);
		let c2 = iwNoise2(proj * vec2f(2.4, 5.0) + drift * 1.35 + vec2f(11.3, 4.7));
		let cloud = c1 * 0.62 + c2 * 0.38;
		let band = smoothstep(0.56, 0.80, cloud) * smoothstep(0.05, 0.18, ray.y) * smoothstep(0.70, 0.24, ray.y);
		let cloudWash = mix(horCol, farInk, 0.65);
		col = mix(col, cloudWash, band * 0.22);
	}

	// 2-layer seamless procedural Vien Son (distant sepia mountain silhouettes).
	let az = atan2(ray.z, ray.x);
	let farRidge = 0.068
		+ 0.060 * (0.5 + 0.5 * sin(az * 3.0 + 0.85))
		+ 0.028 * (0.5 + 0.5 * sin(az * 7.0 - 1.35))
		+ 0.014 * (0.5 + 0.5 * sin(az * 13.0 + 2.15));
	let farMask = smoothstep(farRidge + 0.015, farRidge - 0.007, ray.y) * smoothstep(-0.04, 0.010, ray.y);
	let farBaseFade = smoothstep(-0.005, farRidge * 0.80, ray.y);
	col = mix(col, mix(horCol, farInk, 0.35 + farBaseFade * 0.65), farMask * 0.86);

	let nearRidge = 0.030
		+ 0.042 * (0.5 + 0.5 * sin(az * 4.0 + 2.55))
		+ 0.020 * (0.5 + 0.5 * sin(az * 9.0 + 0.45))
		+ 0.010 * (0.5 + 0.5 * sin(az * 17.0 - 0.90));
	let nearMask = smoothstep(nearRidge + 0.010, nearRidge - 0.004, ray.y) * smoothstep(-0.03, 0.006, ray.y);
	let nearBaseFade = smoothstep(-0.005, nearRidge * 0.80, ray.y);
	col = mix(col, mix(horCol, nearInk, 0.30 + nearBaseFade * 0.70), nearMask * 0.82);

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

Direct warm Xuan Paper Sky with drifting pale ink clouds and 2-layer sepia
Vien Son distant mountains. Outputs MRT target 1 (MAT_SKY) when mrt is true.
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

Clean Muc Mai v5 geometry shader. Exact 1-tap textureSample on UV-space
stylized albedo textures, Soft Painterly Lighting (wrap diffuse + warm
shadow lift + satin specular <= 0.35), Xuan Paper Sky dome replacement, and
clean MRT normalMat output. Keeps exact bind-group layout compatibility with
pipelines.ts geometrySource (bindings 0..15, plus 16 when rowStates is true).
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

// Soft highlight shoulder prevents clipping bright ivory stone/silk while preserving midtone lacquer richness.
fn iwSoftShoulder(c: vec3f) -> vec3f {
	let over = max(c - vec3f(0.92), vec3f(0.0));
	return min(c, vec3f(0.92)) + (over / (vec3f(1.0) + over * 4.5)) * 0.45;
}

// Section 2.4.C: 3-Band Soft Watercolor Ramp (Lit Paper Wash >0.62, Midtone 0.26..0.62, Warm Shadow <0.26).
// Smoothstep transitions (+/-0.11 char/bld, +/-0.16 terrain/foliage) prevent hard cel-shading banding.
fn iwWatercolorRamp(ndotlSoft: f32, edgeWidth: f32) -> vec4f {
	let tMid = smoothstep(0.26 - edgeWidth, 0.26 + edgeWidth, ndotlSoft);
	let tLit = smoothstep(0.62 - edgeWidth, 0.62 + edgeWidth, ndotlSoft);
	let val = mix(mix(0.71, 0.91, tMid), 1.06, tLit);
	let tint = mix(
		mix(vec3f(0.99, 0.97, 0.94), vec3f(1.0, 1.0, 1.0), tMid),
		vec3f(1.02, 1.00, 0.96),
		tLit
	);
	let bandCurve = mix(mix(0.08, 0.52, tMid), 1.00, tLit);
	return vec4f(tint * val, bandCurve);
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
 if(dot(lightingNormal,lightingNormal)>1e-8){o.normal=lightingNormal;}
 // Per-actor point lights (dungeons, night torches, hit lights).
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

 // Uniform material flags.
 let isSkyMesh = material.skin.w > 0.0;
 let isTerrain = material.options.z > 0.5;
 let isTerrainLightmap = material.skin.y > 0.5;
 let isWater = material.skin.z > 0.5;
 let isCharacter = material.skin.x > 0.0;
 let isSwayingWorld = material.skin.x < 0.0;
 let isAlphaCutout = !isSkyMesh && !isTerrain && !isTerrainLightmap && !isWater && !isCharacter && material.stagePolicy.z < 0.5 && (material.options.x > 0.0 || (isSwayingWorld && material.stagePolicy.y < 0.5));

 let zMeters = max(input.viewZ * 0.1, 0.1);
 let layer = select(u32(env.settings.z), u32(env.lunar.x), material.skin.w == 4.0);
 let layerIdx = i32(layer % textureNumLayers(albedo));
 let dayF = iwDayFactor();
 let duskF = iwDuskFactor(dayF);
 let dungeonF = iwDungeonFactor();
 let dayScale = dayF * (1.0 - dungeonF * 0.72);
 let mistCol = iwMistColor(dayF, duskF, dungeonF);
 let shadowLift = vec3f(0.055, 0.048, 0.038) * dayScale;

 // Sky meshes (sky:1..6) -> direct Xuan Paper Sky + 2-layer Vien Son.
 if(isSkyMesh){
  let k = material.skin.w;
  if(k == 1){
   return ShadeResult(vec4f(iwSkyColor(input.normal), 1.0), skyNm);
  }
  if(k == 2){
   return ShadeResult(vec4f(input.color.rgb, input.color.a * (1.0 - dayF * 0.95)), skyNm);
  }
  if(k == 3 || k == 4 || k == 5){
   let skyTex = textureSample(albedo, textureSampler, input.uv, layerIdx);
   if(k == 3){
    let disc = select(mix(vec3f(0.95, 0.78, 0.54), clamp(env.sun.rgb, vec3f(0.0), vec3f(1.0)), 0.35), env.sun.rgb * ${SUN_HDR_GAIN}, env.stages2.x > 0.5);
    let a = skyTex.a * select(0.0, 1.0, env.skyTime.x >= 0.25 && env.skyTime.x <= 0.875) * 0.32;
    return ShadeResult(vec4f(disc, a), skyNm);
   }
   if(k == 4){
    let a = skyTex.a * select(0.0, 1.0, (env.skyTime.x > 0.75 || env.skyTime.x < 0.5) && env.lunar.x < 29.0);
    return ShadeResult(vec4f(mix(skyTex.rgb, vec3f(0.92, 0.90, 0.84), 0.35), a), skyNm);
   }
   let cloudTint = mix(vec3f(0.24, 0.28, 0.34), vec3f(0.88, 0.85, 0.78), dayF);
   return ShadeResult(vec4f(cloudTint, skyTex.a * clamp(env.skyTime.z, 0.0, 1.0) * 0.22), skyNm);
  }
  return ShadeResult(vec4f(mistCol, input.color.a * 0.45), skyNm);
 }

 // Terrain lightmap multiply pass (MRT writeMask is 0 in pipelines.ts).
 if(isTerrainLightmap){
  let light = textureSampleBias(albedo, textureSampler, input.uv, 0, -0.5);
  let cellDelta = floor(input.worldXZ / 320.0) - env.terrainBand.xy;
  if(env.terrainBand.w > 0.5 && dot(cellDelta, cellDelta) > env.terrainBand.z){discard;}
  let nLen = length(input.normal);
  let worldN = select(vec3f(0.0, 1.0, 0.0), input.normal / nLen, nLen > 1e-5);
  let octN = iwOctEncode(iwViewNormal(worldN));
  var sunShade = 1.0;
  if(env.stages2.y > 0.5 && material.reflection.z > 0.5){
   sunShade = mix(1.0, sunShadowFactor(vec3f(input.worldXZ.x, input.worldY, input.worldXZ.y)), ${SUN_SHADOW_STRENGTH});
  }
  var occlusion = 1.0;
  if(env.stages2.w > 0.5 && material.reflection.z > 0.5 && waterPass.plane.w < 0.5){
   occlusion = ambientOcclusionFactor(input.position.xy);
  }
  let rawLm = clamp(light.rgb + env.shadow.rgb, vec3f(0.0), vec3f(1.0)) * sunShade * occlusion;
  let sepiaShadowTint = mix(vec3f(0.93, 0.87, 0.79), vec3f(1.0), sunShade * occlusion);
  // Softly lift deep 2005 lightmap shadows with warm Xuan tone so grass hills stay clean luminous watercolor
  // and dark-armored characters separate clearly in grayscale (P4 & G4).
  let warmFloor = vec3f(0.84, 0.82, 0.76) * dayScale;
  var softLm = mix(rawLm, max(rawLm, warmFloor), 0.72 * dayScale) * sepiaShadowTint + shadowLift * 0.65;
  softLm = clamp(softLm, vec3f(0.10), vec3f(1.0));
  let farRelax = smoothstep(70.0, 145.0, zMeters);
  softLm = mix(softLm, vec3f(1.0), farRelax * 0.70);
  return ShadeResult(vec4f(softLm, 1.0), vec4f(octN, MAT_TERRAIN, 0.0));
 }

 // Terrain base & splat layers: exact 1-tap sample on UV-space stylized terrain texture
 // + Section 2.4.C 3-Band Watercolor Ramp + Section 2.5 World-Space Watercolor Brushwork.
 if(isTerrain){
  let baseTex = textureSample(albedo, textureSampler, input.uv, layerIdx);
  let cellDelta = floor(input.worldXZ / 320.0) - env.terrainBand.xy;
  let distant = env.terrainBand.w > 0.5 && dot(cellDelta, cellDelta) > env.terrainBand.z;
  var terrainRes = ShadeResult(vec4f(mistCol, 1.0), vec4f(0.5, 0.5, MAT_TERRAIN, 0.0));
  if(!distant){
   let mask = mix(mix(input.color.x, input.color.y, input.maskUV.x), mix(input.color.z, input.color.w, input.maskUV.x), input.maskUV.y);
   let alpha = select(mask * material.color.a, 1.0, material.stagePolicy.y > 0.5);
   if(alpha < 0.004){discard;}

   let nLen = length(input.normal);
   let worldN = select(vec3f(0.0, 1.0, 0.0), input.normal / nLen, nLen > 1e-5);
   let octN = iwOctEncode(iwViewNormal(worldN));
   // 3-Band Soft Watercolor Ramp (Terrain edgeWidth = +/-0.16, warm paper lift, zero pre-mist double-wash).
   let ndotlSoft = clamp((dot(worldN, lightDirection()) + 0.22) / 1.22, 0.0, 1.0);
   let ramp = iwWatercolorRamp(ndotlSoft, 0.16);
   var terrainRgb = baseTex.rgb * material.color.rgb * mix(vec3f(1.0), ramp.rgb * 1.05, 0.72);
   terrainRgb += shadowLift * (1.0 - ndotlSoft * 0.65) * 0.72;
   // Luminous watercolor Xuan lift on sunlit grass meadows so figure-ground separation stays >= 18%.
   let grassAiry = smoothstep(0.04, 0.18, baseTex.g - baseTex.b) * dayScale * (1.0 - smoothstep(0.60, 0.84, iwLuma(terrainRgb)));
   terrainRgb = mix(terrainRgb, terrainRgb * vec3f(1.08, 1.10, 1.05) + vec3f(0.075, 0.082, 0.064), grassAiry * 0.58);

   // Section 2.5: World-Space Watercolor Brushwork (100% world meters -> 0 camera shimmer).
   let wMetersXZ = input.worldXZ * 0.1;
   let wMetersY = input.worldY * 0.1;
   // Rotate XZ by 12 degrees to break axis-aligned grid feel.
   let rotXZ = vec2f(
    wMetersXZ.x * 0.978148 - wMetersXZ.y * 0.207912,
    wMetersXZ.x * 0.207912 + wMetersXZ.y * 0.978148
   );
   // Gentle triplanar blend on steep slopes (worldN.y < 0.65).
   let slopeT = 1.0 - smoothstep(0.35, 0.65, worldN.y);
   let sideProj = vec2f(rotXZ.x * 0.7071 + rotXZ.y * 0.7071, wMetersY * 1.35);
   let brushCoord = mix(rotXZ, sideProj, slopeT * 0.55);

   let b1 = iwNoise2(brushCoord * vec2f(0.055, 0.24));
   let b2 = iwNoise2(brushCoord * vec2f(0.16, 0.58) + vec2f(7.3, 3.1));
   let brush = smoothstep(0.18, 0.82, b1 * 0.65 + b2 * 0.35) - 0.5;

   let brushDistFade = 1.0 - smoothstep(55.0, 125.0, zMeters);
   let tMax = max(baseTex.r, max(baseTex.g, baseTex.b));
   let tMin = min(baseTex.r, min(baseTex.g, baseTex.b));
   let tSat = select(0.0, (tMax - tMin) / tMax, tMax > 1e-4);
   let stoneGuard = mix(0.35, 1.0, smoothstep(0.10, 0.18, tSat));
   let bEff = brush * brushDistFade * stoneGuard;

   // Value modulation +/-8.5% (hard cap <= +/-9.5%) + warm Xuan / cool sage wash (<= 4%).
   let valMul = clamp(1.0 + bEff * 0.19, 0.905, 1.095);
   let warmTint = vec3f(1.04, 1.03, 0.96);
   let coolTint = vec3f(0.96, 1.00, 0.97);
   let tempTint = mix(
    mix(vec3f(1.0), coolTint, clamp(-bEff * 2.0, 0.0, 1.0)),
    warmTint,
    clamp(bEff * 2.0, 0.0, 1.0)
   );
   terrainRgb *= valMul * tempTint;

   terrainRgb = iwSoftShoulder(terrainRgb);
   if(waterPass.plane.w > 0.5){
    let waterMist = clamp(smoothstep(26.0, 90.0, zMeters) * 0.19 + smoothstep(90.0, 290.0, zMeters) * 0.46, 0.0, 0.65);
    terrainRgb = mix(terrainRgb, mistCol, waterMist);
   }
   terrainRes = ShadeResult(vec4f(clamp(terrainRgb, vec3f(0.0), vec3f(1.0)), alpha), vec4f(octN, MAT_TERRAIN, 0.0));
  }
  return terrainRes;
 }

 // Uniform-control-flow texture samples (exact 1-tap albedo on UV-space stylized texture).
 var reflected = vec3f(0.0);
 var equipment = vec3f(0.0);
 if(material.equipmentColor.w > 0.0){equipment = textureSample(sphereMap, textureSampler, input.equipmentUV, 0).rgb;}
 if(material.reflection.x > 0.5 && env.reflection.w > 0.5){reflected = textureSample(sphereMap, textureSampler, input.sphereUV, 0).rgb;}
 var objectLightmap = vec3f(1.0);
 if(material.stagePolicy.z > 0.5){objectLightmap = textureSample(sphereMap, waterBumpSampler, input.maskUV, 0).rgb;}
 var waterColor = vec3f(0.0);
 if(isWater && waterPass.plane.z > 0.5 && waterPass.plane.w < 0.5){
  let projected = input.mirrorPosition.xy / input.mirrorPosition.w;
  let offset = waterBumpOffset(input.uv);
  waterColor = textureSampleLevel(waterMirror, waterMirrorSampler, projected * waterPass.projection.xy + waterPass.projection.zw + offset, 0).rgb;
 }
 let baseTex = textureSample(albedo, textureSampler, input.uv, layerIdx);
 var extraTex = vec4f(0.0);
 if(material.multiTex.x > 0.5){extraTex = textureSample(sphereMap, textureSampler, input.multiUV, 0);}
 let tex = select(baseTex, extraTex, material.multiTex.x > 1.5);

 // World normal (flip back faces on double-sided meshes).
 let nLen = length(input.normal);
 var worldN = select(vec3f(0.0, 1.0, 0.0), input.normal / nLen, nLen > 1e-5);
 if(!frontFacing){worldN = -worldN;}
 let viewN = iwViewNormal(worldN);
 let octN = iwOctEncode(viewN);

 // Classify foliage vs architectural cutout (e.g., "Ma" signboard & stone railing lattice) & VFX.
 let isVfx = !isSwayingWorld && (material.equipmentColor.w > 0.0 || material.stage.x > 0.0);
 var isFoliage = false;
 var isSignOrCutoutBld = false;
 if(isAlphaCutout && !isVfx){
  let c = clamp(tex.rgb * input.color.rgb * material.color.rgb, vec3f(0.0), vec3f(1.0));
  let cMax = max(c.r, max(c.g, c.b));
  let cMin = min(c.r, min(c.g, c.b));
  let sat = select(0.0, (cMax - cMin) / cMax, cMax > 1e-4);
  let isSwayLeaf = isSwayingWorld && c.g > c.b * 1.04 && c.r <= c.g * 1.80 && sat > 0.08 && iwLuma(c) > 0.10;
  let isGreenLeaf = !isSwayingWorld && c.g > c.r * 1.01 && c.g > c.b * 1.10 && c.g > 0.12 && sat > 0.14;
  let isAutumnLeaf = !isSwayingWorld && c.r > c.b * 1.32 && c.g > c.b * 1.18 &&
   c.r >= c.g * 0.82 && c.r <= c.g * 1.55 && c.r > 0.28 && c.g > 0.20 && sat > 0.22;
  isFoliage = isSwayLeaf || isGreenLeaf || isAutumnLeaf;
  isSignOrCutoutBld = !isFoliage && !isSwayingWorld;
 }

 // Sun shadow & AO (when experimental stages are active).
 var sunShade = 1.0;
 if(env.stages2.y > 0.5 && material.reflection.z > 0.5 && !isWater){
  sunShade = mix(1.0, sunShadowFactor(vec3f(input.worldXZ.x, input.worldY, input.worldXZ.y)), ${SUN_SHADOW_STRENGTH});
 }
 var occlusion = 1.0;
 if(env.stages2.w > 0.5 && material.reflection.z > 0.5 && !isWater && waterPass.plane.w < 0.5){
  occlusion = ambientOcclusionFactor(input.position.xy);
 }

 // Section 2.4.C: 3-Band Soft Watercolor Ramp + warm shadow lift + sepia shadow tint.
 let wrap = select(0.28, 0.35, isFoliage);
 let L = lightDirection();
 let ndotlSoft = clamp((dot(worldN, L) + wrap) / (1.0 + wrap), 0.0, 1.0);
 let ramp = iwWatercolorRamp(ndotlSoft, select(0.11, 0.16, isFoliage));
 let bandDiffuse = mix(ndotlSoft, ramp.w, 0.74);
 let diffuseFactor = select(material.color.rgb, input.materialTint, material.policy.w > 0.5);
 let ambientFactor = select(material.ambient.rgb, input.materialTint, material.policy.w > 0.5);
 let invStage = 1.0 / max(material.options.w, 1.0);
 let hemiFill = (worldN.y * 0.5 + 0.5) * 0.055 * dayScale * invStage;
 let liftTerm = shadowLift * (1.0 - bandDiffuse * 0.58) * invStage;
 let sepiaShadowTint = mix(vec3f(0.93, 0.87, 0.79), vec3f(1.0), sunShade * occlusion);
 let directTerm = diffuseFactor * env.diffuse.rgb * bandDiffuse * sunShade;
 let ambientTerm = env.ambient.rgb * ambientFactor * material.lighting.x * occlusion;
 let bandTint = ramp.rgb / max(mix(0.71, 1.06, bandDiffuse), 0.5);
 let surfaceLight = clamp((directTerm + ambientTerm) * sepiaShadowTint * mix(vec3f(1.0), bandTint, 0.65 * dayScale) + liftTerm + vec3f(hemiFill) + input.objectLighting, vec3f(0.0), vec3f(1.25));

 // Native alpha-test & fade discard (exact parity with pipelines.ts).
 var color = vec4f(tex.rgb, select(tex.a, 1.0, material.policy.z > 0.5)) * material.color * input.color;
 if(material.stage.x > 0.0){
  let unlitDiffuse = select(material.color * input.color, input.color, material.lighting.y > 0.5);
  let fixedDiffuse = select(vec4f(input.color.rgb * surfaceLight, unlitDiffuse.a), unlitDiffuse, material.options.y > 0.5);
  let shaderDiffuse = select(vec4f(surfaceLight, 1.0), vec4f(1.0), material.options.y > 0.5);
  let diffuse = select(fixedDiffuse, shaderDiffuse, material.stagePolicy.x > 0.5);
  color = stageColor(material.stage, StageInputs(tex, diffuse, vec4f(0.0), material.textureFactor));
 }
 let fading = material.lighting.z > 0.5 && input.opacity < 1.0;
 let fadeAlpha = select(select(tex.a, 1.0, material.lighting.w > 0.5), color.a, material.stage.x > 0.0) * input.opacity;
 let cutoff = select(material.options.x, floor(material.options.x * 255.0 * round(input.opacity * 255.0) / 256.0) / 255.0, fading);
 let alphaFixed = floor(clamp(select(color.a, fadeAlpha, fading), 0.0, 1.0) * 4096.0);
 let alphaByte = ceil(alphaFixed * (255.0 / 4096.0) - 0.5);
 let reference = round(cutoff * 255.0);
 var accepted = true;
 switch(u32(material.reflection.y)){
  case 1u:{accepted = false;} case 2u:{accepted = alphaByte < reference;}
  case 3u:{accepted = alphaByte == reference;} case 4u:{accepted = alphaByte <= reference;}
  case 5u:{accepted = alphaByte > reference;} case 6u:{accepted = alphaByte != reference;}
  case 8u:{} default:{accepted = alphaByte >= reference;}
 }
 if(material.equipmentColor.w > 0.0){accepted = material.equipmentUV.z < 0.5 || ceil(floor(clamp(tex.a, 0.0, 1.0) * 4096.0) * (255.0 / 4096.0) - 0.5) >= 1.0;}
 let environmentAdd = material.reflection.x > 1.5 && env.reflection.w > 0.5 && input.opacity == 1.0;
 if(!accepted || (environmentAdd && !frontFacing)){discard;}

 // Determine MRT matId (0..6) and clean detailHint (1.0 building/character, 0.0 sky/water/vfx/foliage/signboard).
 var matId = select(
  select(select(select(MAT_BUILDING, MAT_CHARACTER, isCharacter), MAT_FOLIAGE, isFoliage), MAT_WATER, isWater),
  MAT_VFX,
  isVfx
 );
 var detailHint = select(0.0, 1.0, (matId == MAT_BUILDING || matId == MAT_CHARACTER) && !isSignOrCutoutBld);

 // Surface shading: 1-tap stylized albedo * Soft Painterly Lighting.
 let unlitColor = select(color.rgb, tex.rgb * input.color.rgb, material.lighting.y > 0.5);
 var lit = select(
  iwSoftShoulder(select(tex.rgb * input.color.rgb * surfaceLight, unlitColor, material.options.y > 0.5) * material.options.w),
  color.rgb,
  material.stage.x > 0.0
 );

 if(isWater){
  let waterShading = clamp(env.water.rgb, vec3f(0.0), vec3f(1.0));
  lit = select(tex.rgb * input.color.rgb * waterShading, waterColor, waterPass.plane.z > 0.5 && waterPass.plane.w < 0.5);
 } else if(!isVfx){
  // Object lightmap (buildings/railings/gates): preserve architectural lighting while lifting dark 2005 mud pockets
  // and applying subtle 3-band watercolor tonal separation.
  if(material.stagePolicy.z > 0.5){
   let baseCol = select(clamp(tex.rgb, vec3f(0.0), vec3f(1.0)), color.rgb, material.stage.x > 0.0);
   let rawOl = objectLightmap * 2.0;
   let warmOlFloor = vec3f(0.68, 0.66, 0.60) * dayScale;
   let softOl = (mix(rawOl, max(rawOl, warmOlFloor), 0.62 * dayScale) * sepiaShadowTint + shadowLift * 0.65)
    * mix(vec3f(1.0), ramp.rgb * 1.06, 0.36 * dayScale);
   lit = iwSoftShoulder(baseCol * softOl);
  }
  if(material.multiTex.x > 0.5){
   let second = select(extraTex, baseTex, material.multiTex.x > 1.5);
   let weight = select(second.a, material.multiTex.z, u32(material.multiTex.y) == 14u);
   lit = second.rgb * weight + lit * (1.0 - weight);
  }
  // Soft lacquer satin specular (<= 0.32 of native specular to avoid 2005 plastic hotspots).
  if(environmentAdd){
   lit = clamp(lit + reflected * 0.30, vec3f(0.0), vec3f(1.0));
  } else if(material.reflection.x > 0.5 && env.reflection.w > 0.5 && input.opacity == 1.0){
   let stage0 = clamp(reflected * env.reflection.rgb, vec3f(0.0), vec3f(1.0));
   lit = clamp(lit + tex.a * stage0 * 0.32, vec3f(0.0), vec3f(1.0));
  }
  // Section 2.4.C: Warm Rim Light (#F4E6C9) separating character/building silhouettes cleanly.
  let rimFresnel = pow(1.0 - clamp(viewN.z, 0.0, 1.0), 3.0);
  let rimGate = smoothstep(0.12, 0.72, ndotlSoft) * dayScale;
  let rimStrength = select(select(0.10, 0.04, isFoliage), 0.19, isCharacter);
  let warmRim = vec3f(0.957, 0.902, 0.788) * (rimFresnel * rimGate * rimStrength);
  lit = clamp(lit + warmRim, vec3f(0.0), vec3f(1.0));
  // Keep truly emissive unlit spell/glow cores on MAT_VFX so they never get dark ink outlines.
  if(material.options.y > 0.5 && !isFoliage && !isSignOrCutoutBld){
   let cMax = max(lit.r, max(lit.g, lit.b));
   let cMin = min(lit.r, min(lit.g, lit.b));
   let sat = select(0.0, (cMax - cMin) / cMax, cMax > 1e-4);
   if(sat > 0.58 && cMax > 0.92 && iwLuma(lit) > 0.68){
    matId = MAT_VFX;
    detailHint = 0.0;
   }
  }
 } else if(material.equipmentColor.w > 0.0){
  lit = clamp(tex.rgb + clamp(equipment * ${
			rowStates ? "input.equipmentColor" : "material.equipmentColor.rgb"
		} * material.equipmentColor.w, vec3f(0.0), vec3f(1.0)), vec3f(0.0), vec3f(1.0));
 }

 // Dungeon height fog & water-reflection capture mist (main outdoor mist runs in 1-pass composite at 26m+).
 let fogApplies = (env.settings.y > 0.5 || material.policy.y > 0.5) && material.policy.x < 0.5;
 let shaderFog = material.policy.y > 1.5;
 var fog = 0.0;
 if(shaderFog && fogApplies){
  let depth = input.viewZ * material.localFogSettings.y;
  let height = 1.0 - (abs(input.worldY - material.localFogSettings.z) - material.localFogSettings.w) * material.stagePolicy.w;
  fog = 1.0 - clamp(min(exp2(-depth * depth), height), 0.0, 1.0);
 } else if(fogApplies && waterPass.plane.w > 0.5){
  fog = clamp(smoothstep(26.0, 90.0, zMeters) * 0.19 + smoothstep(90.0, 290.0, zMeters) * 0.46, 0.0, 0.65);
 }
 let outRgb = mix(clamp(lit, vec3f(0.0), vec3f(1.0)), mistCol, fog);
 let surfaceAlpha = select(select(color.a, clamp(input.color.a, 0.0, 1.0), isWater), select(select(1.0, color.a, material.ambient.w > 0.5), fadeAlpha, fading), material.lighting.z > 0.5);
 let outAlpha = select(surfaceAlpha, 1.0, material.stagePolicy.y > 0.5);
 return ShadeResult(vec4f(outRgb, outAlpha), vec4f(octN, matId, detailHint));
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
