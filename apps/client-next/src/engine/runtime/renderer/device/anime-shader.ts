/*
===========================================================================

anime-shader.ts - WGSL sources for the "Anime v1" visual style
(Makoto Shinkai x Studio Ghibli / Genshin High-Craft Cel)

Port-only, not native. Pure shader-text builders (zero WebGPU API calls, so
Default and Muc Mai compile none of these modules). Owned by device/device.ts
alongside pipelines.ts and consumed lazily only when Visual is set to "anime":
  - animeSkyShaderSource: 3-stop Makoto Shinkai sky gradient + 2-layer
    procedural sculptural cumulus clouds with sunlit tops, lavender undersides
    and sun-rim lining + 2-layer distant hills + night stars & crisp moon +
    cloudless crisp violet-indigo dungeon sky, synchronized across 4 lighting
    states (Docs/Art/anime-look-v1.md sections 2.1 & 3.3.4).
  - animeGeometrySource: strict 1-tap textureSample on UV-space pre-filtered
    albedo textures (zero v4/v4.1 high-pass/relief or multi-tap hacks),
    2-3 band soft cel-shading + Cool Shadow Shift (#5A6996 stone/cloth,
    #4A8272 grass/foliage, 0 #000000), soft objectLightmap compression
    (>1.25 knee, <=1.48 ceiling), character face/signage guards, crisp anime
    specular + sunlit/moonlit rim light, world-space painterly grass variation
    (15 deg XZ, +/-5.5% value, 0 shimmer), water-reflection mist sync
    (28/100/280m, 0.62 max), and clean MRT normalMat (octViewNormal.rg,
    matId 0..6, detailHint).

===========================================================================
*/
import { NATIVE_CHARACTER_LIGHTING } from "@/engine/foundation/rendering/video-options";
import { ANIME_COMMON_WGSL, animeSkyShaderSource } from "./anime-sky-shader";
import { ENVIRONMENT_STRUCT_WGSL } from "./ink-wash-shader";

export { animeSkyShaderSource };

// Must stay aligned with pipelines.ts constants.
const SUN_HDR_GAIN = 4.0;
const SUN_SHADOW_STRENGTH = 1.0;
const SUN_SHADOW_TEXEL = 1.0 / 2048.0;
const SUN_SHADOW_FADE = 0.45;

/*
================
animeGeometrySource

Clean Anime v1 geometry shader (Docs/Art/anime-look-v1.md section 3.3).
Exact 1-tap textureSample on UV-space stylized albedo textures (zero v4/v4.1
high-pass/relief or multi-tap hacks), 2-3 band soft cel-shading + Cool Shadow
Shift, soft objectLightmap compression (>1.25 knee, <=1.48 cap), character
skin/signage protection, crisp anime specular + sunlit/moonlit rim light,
world-space painterly grass variation (+/-5.5%, 0 shimmer), water mist sync
(28/100/280m, 0.62 max), and clean MRT normalMat output. Keeps exact bind-group
layout compatibility with pipelines.ts geometrySource (bindings 0..15, plus 16
when rowStates is true).
================
*/
export function animeGeometrySource( rowStates: boolean, mrt: boolean ): string {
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
${ANIME_COMMON_WGSL}

fn anOctEncode(nIn: vec3f) -> vec2f {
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

fn anViewNormal(worldN: vec3f) -> vec3f {
	let camR = normalize(env.right.xyz);
	let camU = normalize(env.up.xyz);
	let camF = normalize(env.forward.xyz);
	let nv = vec3f(dot(worldN, camR), dot(worldN, camU), -dot(worldN, camF));
	let len = length(nv);
	return select(vec3f(0.0, 0.0, 1.0), nv / len, len > 1e-5);
}

// Soft highlight shoulder prevents plaza stone / stairs blowout (>=245) while keeping anime midtones luminous.
fn anSoftShoulder(c: vec3f) -> vec3f {
	let over = max(c - vec3f(0.88), vec3f(0.0));
	return min(c, vec3f(0.88)) + (over / (vec3f(1.0) + over * 4.8)) * 0.36;
}

// Section 3.3.1: 3-Band Soft Cel-Shading (Lit Sun >0.58, Midtone 0.22..0.58, Cool Shadow <0.22).
// Returns (celTintRgb, shadowMask in [0..1] where 1 = full Cool Shadow band).
struct CelBand {
	litRgb: vec3f,
	shadowMask: f32,
	litMask: f32
}

fn anCelShade(
	baseRgb: vec3f,
	ndotlRaw: f32,
	edgeWidth: f32,
	dayF: f32,
	duskF: f32,
	dungeonF: f32,
	isGrassOrFoliage: bool,
	skinMask: f32
) -> CelBand {
	let tMid = smoothstep(0.22 - edgeWidth, 0.22 + edgeWidth, ndotlRaw);
	let tLit = smoothstep(0.58 - edgeWidth, 0.58 + edgeWidth, ndotlRaw);

	let sunTint = mix(
		mix(vec3f(0.84, 0.91, 1.04), mix(vec3f(1.02, 1.00, 0.95), vec3f(1.08, 0.92, 0.78), duskF), dayF),
		vec3f(0.90, 0.92, 1.04),
		dungeonF
	);
	let litCol = baseRgb * sunTint * 1.06;
	let midCol = baseRgb * 0.93;

	let coolTint = anCoolShadowTint(dayF, duskF, dungeonF, isGrassOrFoliage);
	let coolScaled = mix(coolTint * 1.48, vec3f(0.84, 0.76, 0.86), skinMask);
	let shadowLift = mix(
		mix(vec3f(0.032, 0.042, 0.072), mix(vec3f(0.054, 0.054, 0.088), vec3f(0.068, 0.046, 0.082), duskF), dayF),
		vec3f(0.034, 0.032, 0.064),
		dungeonF
	);
	let coolShiftAmt = mix(0.58, 0.35, skinMask);
	let shadowCol = mix(baseRgb * 0.66, baseRgb * coolScaled + shadowLift, coolShiftAmt);

	let bandRgb = mix(mix(shadowCol, midCol, tMid), litCol, tLit);
	return CelBand(bandRgb, 1.0 - tMid, tLit);
}

// Section 3.3.1: Soft objectLightmap compression (knee 1.25, ceiling <= 1.48) to prevent stone floor clipping.
fn anCompressObjectLightmap(rawOl: vec3f) -> vec3f {
	let over = max(rawOl - vec3f(1.25), vec3f(0.0));
	let compressed = min(rawOl, vec3f(1.25)) + over * 0.35;
	return min(compressed, vec3f(1.48));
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
 let dayF = anDayFactor();
 let duskF = anDuskFactor(dayF);
 let dungeonF = anDungeonFactor();
 let outdoorDay = dayF * (1.0 - dungeonF);
 let dayScale = dayF * (1.0 - dungeonF * 0.72);
 let mistCol = anMistColor(dayF, duskF, dungeonF);
 let rimCol = anRimColor(dayF, duskF, dungeonF);
 let waterNearStr = mix(0.10, 0.17, outdoorDay);

 // Sky meshes (sky:1..6) -> direct Shinkai Sky + Dynamic Cumulus Clouds + Stars/Moon.
 if(isSkyMesh){
  let k = material.skin.w;
  if(k == 1){
   return ShadeResult(vec4f(anSkyColor(input.normal), 1.0), skyNm);
  }
  if(k == 2){
   let starCol = mix(input.color.rgb, vec3f(0.9216, 0.9569, 1.0000), 0.75);
   return ShadeResult(vec4f(starCol, input.color.a * (1.0 - dayF * 0.94) * (1.0 - dungeonF)), skyNm);
  }
  if(k == 3 || k == 4 || k == 5){
   let skyTex = textureSample(albedo, textureSampler, input.uv, layerIdx);
   if(k == 3){
    let sunDiscCol = mix(vec3f(1.000, 0.965, 0.863), vec3f(1.000, 0.824, 0.549), duskF);
    let disc = select(sunDiscCol, env.sun.rgb * ${SUN_HDR_GAIN}, env.stages2.x > 0.5);
    let a = skyTex.a * select(0.0, 1.0, env.skyTime.x >= 0.25 && env.skyTime.x <= 0.875) * 0.42 * (1.0 - dungeonF);
    return ShadeResult(vec4f(disc, a), skyNm);
   }
   if(k == 4){
    let a = skyTex.a * select(0.0, 1.0, (env.skyTime.x > 0.75 || env.skyTime.x < 0.5) && env.lunar.x < 29.0) * (1.0 - dungeonF);
    return ShadeResult(vec4f(mix(skyTex.rgb, vec3f(1.0000, 0.9686, 0.8784), 0.60), a), skyNm);
   }
   // k == 5 native 2005 flat clouds disabled so sculptural procedural Shinkai cumulus stay clean.
   return ShadeResult(vec4f(0.0, 0.0, 0.0, 0.0), skyNm);
  }
  return ShadeResult(vec4f(mistCol, input.color.a * 0.22), skyNm);
 }

 // Terrain lightmap multiply pass (MRT writeMask is 0 in pipelines.ts):
 // Applies Cool Shadow Shift (lavender-blue on stone, cool teal-green on grass) with 0 #000000 floor.
 if(isTerrainLightmap){
  let light = textureSampleBias(albedo, textureSampler, input.uv, 0, -0.5);
  let cellDelta = floor(input.worldXZ / 320.0) - env.terrainBand.xy;
  if(env.terrainBand.w > 0.5 && dot(cellDelta, cellDelta) > env.terrainBand.z){discard;}
  let nLen = length(input.normal);
  let worldN = select(vec3f(0.0, 1.0, 0.0), input.normal / nLen, nLen > 1e-5);
  let octN = anOctEncode(anViewNormal(worldN));
  var sunShade = 1.0;
  if(env.stages2.y > 0.5 && material.reflection.z > 0.5){
   sunShade = mix(1.0, sunShadowFactor(vec3f(input.worldXZ.x, input.worldY, input.worldXZ.y)), ${SUN_SHADOW_STRENGTH});
  }
  var occlusion = 1.0;
  if(env.stages2.w > 0.5 && material.reflection.z > 0.5 && waterPass.plane.w < 0.5){
   occlusion = ambientOcclusionFactor(input.position.xy);
  }
  let rawLm = clamp(light.rgb + env.shadow.rgb, vec3f(0.0), vec3f(1.0)) * sunShade * occlusion;
  let lmLuma = anLuma(rawLm);
  // Shadow weight where baked terrain lightmap or sun cascade casts shadow onto stone/grass.
  let castShadowW = 1.0 - smoothstep(0.42, 0.86, lmLuma);
  let coolMulDay = vec3f(0.74, 0.74, 1.06);
  let coolMulSunset = vec3f(0.84, 0.68, 1.08);
  let coolMulNight = vec3f(0.64, 0.76, 1.14);
  let coolMulDungeon = vec3f(0.72, 0.70, 1.12);
  let coolMul = mix(mix(coolMulNight, mix(coolMulDay, coolMulSunset, duskF), dayF), coolMulDungeon, dungeonF);

  let shadowFloor = mix(
   mix(vec3f(0.28, 0.34, 0.50), mix(vec3f(0.56, 0.56, 0.64), vec3f(0.62, 0.50, 0.74), duskF), dayF),
   vec3f(0.30, 0.29, 0.48),
   dungeonF
  );
  var softLm = mix(rawLm, max(rawLm, shadowFloor) * coolMul, castShadowW * 0.86);
  // Keep sunlit terrain luminous so plaza marble lands cleanly in meanL [165, 200] and grass in [138, 158].
  let sunlitMul = mix(vec3f(0.98, 0.98, 1.00), vec3f(1.00, 1.00, 1.01), dayScale);
  softLm = mix(softLm, softLm * sunlitMul, (1.0 - castShadowW) * dayScale);
  softLm = clamp(softLm, vec3f(0.22, 0.25, 0.36), vec3f(0.98));
  let farRelax = smoothstep(70.0, 145.0, zMeters);
  softLm = mix(softLm, vec3f(1.0), farRelax * 0.65);
  return ShadeResult(vec4f(softLm, 1.0), vec4f(octN, MAT_TERRAIN, 0.0));
 }

 // Terrain base & splat layers: exact 1-tap sample + soft cel + Cool Shadow Shift +
 // Section 3.3.3 World-Space Painterly Grass Variation (15 deg XZ, +/-5.5% value, 0 shimmer).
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
   let octN = anOctEncode(anViewNormal(worldN));
   let tHsv = anRgbToHsv(baseTex.rgb);
   let isGreenGrass = anHueRangeWeight(tHsv.x, 108.0, 44.0, 14.0) * smoothstep(0.10, 0.22, tHsv.y);
   let isWarmDirt = anHueRangeWeight(tHsv.x, 38.0, 20.0, 10.0) * smoothstep(0.16, 0.32, tHsv.y) * (1.0 - isGreenGrass);
   let isPaleStone = (1.0 - smoothstep(0.18, 0.30, tHsv.y)) * (1.0 - isGreenGrass);

   let ndotlRaw = dot(worldN, lightDirection());
   var terrainBase = baseTex.rgb * material.color.rgb;
   // Gently align dark 2005 grassland olive into natural Ghibli/Genshin green (#76B148-#82B84E, meanL ~146-151)
   // with balanced B channel and bounded lift so Stage 2 M06 lands cleanly in [135, 152] with >=18% Grayscale sep.
   let grassCleanLift = isGreenGrass * dayScale * (1.0 - smoothstep(0.54, 0.76, anLuma(terrainBase)));
   terrainBase = mix(
    terrainBase,
    terrainBase * vec3f(0.96, 1.11, 1.09) + vec3f(0.048, 0.088, 0.050),
    grassCleanLift * 0.55
   );
   // Softly lift muddy brown grassland dirt patches toward harmonious warm golden-sand earth (never harsh orange).
   let dirtLift = isWarmDirt * dayScale * (1.0 - smoothstep(0.50, 0.70, anLuma(terrainBase)));
   terrainBase = mix(
    terrainBase,
    terrainBase * vec3f(1.06, 1.08, 1.18) + vec3f(0.068, 0.072, 0.068),
    dirtLift * 0.50
   );
   // Lift darker non-overridden plaza limestone softly while letting Stage 2 M01 HD warm-ivory stone land in [160, 205].
   let stoneLift = isPaleStone * dayScale * (1.0 - smoothstep(0.56, 0.72, anLuma(terrainBase)));
   terrainBase = mix(
    terrainBase,
    terrainBase * vec3f(1.01, 0.99, 0.96) + vec3f(0.028, 0.026, 0.024),
    stoneLift * 0.24
   );

   let terrainNdotl = max(ndotlRaw, mix(ndotlRaw, 0.62, isGreenGrass * dayScale * (1.0 - duskF)));
   let cel = anCelShade(terrainBase, terrainNdotl, 0.09, dayF, duskF, dungeonF, isGreenGrass > 0.4, 0.0);
   var terrainRgb = mix(terrainBase, cel.litRgb, 0.72);

   // Section 3.3.3: World-Space Painterly Grass Variation (15 deg rotated XZ, ~12m x 6m, +/-5.5% value, 0 shimmer).
   let wMetersXZ = input.worldXZ * 0.1;
   let rotXZ = vec2f(
    wMetersXZ.x * 0.965926 - wMetersXZ.y * 0.258819,
    wMetersXZ.x * 0.258819 + wMetersXZ.y * 0.965926
   );
   let p1 = anNoise2(rotXZ * vec2f(0.083, 0.166));
   let p2 = anNoise2(rotXZ * vec2f(0.21, 0.38) + vec2f(6.7, 2.9));
   let grassPatch = smoothstep(0.18, 0.82, p1 * 0.65 + p2 * 0.35) - 0.5;

   let patchDistFade = 1.0 - smoothstep(55.0, 120.0, zMeters);
   let stoneGuard = mix(0.25, 1.0, smoothstep(0.10, 0.18, tHsv.y));
   let pEff = grassPatch * patchDistFade * stoneGuard;

   let valMul = clamp(1.0 + pEff * 0.11, 0.945, 1.055);
   let warmGrassTint = vec3f(1.035, 1.025, 0.955);
   let coolGrassTint = vec3f(0.945, 1.000, 1.045);
   let tempTint = mix(
    mix(vec3f(1.0), coolGrassTint, clamp(-pEff * 2.0, 0.0, 1.0)),
    warmGrassTint,
    clamp(pEff * 2.0, 0.0, 1.0)
   );
   terrainRgb *= valMul * mix(vec3f(1.0), tempTint, isGreenGrass);

   // Night / Dungeon ambient scaling so terrain tracks 4 lighting states cleanly without #000000.
   let nightScale = mix(vec3f(0.32, 0.40, 0.58), vec3f(1.0), dayF);
   let dungScale = vec3f(0.36, 0.34, 0.52);
   terrainRgb *= mix(nightScale, dungScale, dungeonF);

   terrainRgb = anSoftShoulder(terrainRgb);
   if(waterPass.plane.w > 0.5){
    let waterMist = clamp(
     smoothstep(28.0, 100.0, zMeters) * waterNearStr + smoothstep(100.0, 280.0, zMeters) * (0.62 - waterNearStr),
     0.0,
     0.62
    );
    terrainRgb = mix(terrainRgb, mistCol, waterMist);
   }
   terrainRes = ShadeResult(vec4f(clamp(terrainRgb, vec3f(0.068, 0.074, 0.118), vec3f(0.960)), alpha), vec4f(octN, MAT_TERRAIN, 0.0));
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
 let viewN = anViewNormal(worldN);
 let octN = anOctEncode(viewN);

 // Classify foliage vs architectural cutout (e.g., "Ma" signboard & stone railing lattice) & VFX.
 let isVfx = !isSwayingWorld && (material.equipmentColor.w > 0.0 || material.stage.x > 0.0);
 var isFoliage = false;
 var isSignOrCutoutBld = false;
 if(isAlphaCutout && !isVfx){
  let c = clamp(tex.rgb * input.color.rgb * material.color.rgb, vec3f(0.0), vec3f(1.0));
  let cMax = max(c.r, max(c.g, c.b));
  let cMin = min(c.r, min(c.g, c.b));
  let sat = select(0.0, (cMax - cMin) / cMax, cMax > 1e-4);
  let isSwayLeaf = isSwayingWorld && c.g > c.b * 1.04 && c.r <= c.g * 1.80 && sat > 0.08 && anLuma(c) > 0.10;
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

 // Character skin detection for gentle cel transition (+/-0.08) & reduced cool shadow (0.35).
 let texHsv = anRgbToHsv(clamp(tex.rgb, vec3f(0.0), vec3f(1.0)));
 let texLuma = anLuma(tex.rgb);
 let skinMask = select(
  0.0,
  anHueRangeWeight(texHsv.x, 24.0, 14.0, 8.0) * smoothstep(0.10, 0.20, texHsv.y) * (1.0 - smoothstep(0.46, 0.58, texHsv.y)) * smoothstep(0.32, 0.44, texLuma),
  isCharacter
 );

 // Section 3.3.1: 2-3 Band Soft Cel-Shading + Cool Shadow Shift.
 let L = lightDirection();
 let ndotlRaw = dot(worldN, L) * sunShade;
 let celEdgeWidth = select(select(0.045, 0.08, skinMask > 0.3), 0.09, isFoliage);
 let tMid = smoothstep(0.22 - celEdgeWidth, 0.22 + celEdgeWidth, ndotlRaw);
 let tLit = smoothstep(0.58 - celEdgeWidth, 0.58 + celEdgeWidth, ndotlRaw);
 let celBandDiff = mix(mix(0.18, 0.62, tMid), 1.00, tLit);

 let diffuseFactor = select(material.color.rgb, input.materialTint, material.policy.w > 0.5);
 let ambientFactor = select(material.ambient.rgb, input.materialTint, material.policy.w > 0.5);
 let invStage = 1.0 / max(material.options.w, 1.0);
 let sunBandTint = mix(
  mix(vec3f(0.84, 0.91, 1.04), mix(vec3f(1.02, 1.00, 0.95), vec3f(1.08, 0.92, 0.78), duskF), dayF),
  vec3f(0.90, 0.92, 1.04),
  dungeonF
 );
 let coolTint = anCoolShadowTint(dayF, duskF, dungeonF, isFoliage);
 let shadowWeight = (1.0 - tMid) * mix(0.58, 0.35, skinMask);
 let coolLightTint = mix(
  vec3f(1.0),
  mix(coolTint * 1.48, vec3f(0.92, 0.84, 0.94), skinMask),
  shadowWeight
 );
 let coolLift = mix(
  mix(vec3f(0.032, 0.044, 0.078), mix(vec3f(0.042, 0.044, 0.082), vec3f(0.062, 0.042, 0.078), duskF), dayF),
  vec3f(0.032, 0.030, 0.060),
  dungeonF
 ) * (1.0 - tLit * 0.76) * invStage;

 let directTerm = diffuseFactor * env.diffuse.rgb * celBandDiff * mix(vec3f(1.0), sunBandTint, tLit);
 let ambientTerm = env.ambient.rgb * ambientFactor * material.lighting.x * occlusion;
 let hemiFill = (worldN.y * 0.5 + 0.5) * 0.05 * dayScale * invStage;
 let surfaceLight = clamp(
  (directTerm + ambientTerm) * coolLightTint + coolLift + vec3f(hemiFill) + input.objectLighting,
  vec3f(0.10, 0.11, 0.17),
  vec3f(1.22)
 );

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

 // Surface shading: 1-tap stylized albedo + Anime Cel-Shading.
 let unlitColor = select(color.rgb, tex.rgb * input.color.rgb, material.lighting.y > 0.5);
 var lit = select(
  anSoftShoulder(select(tex.rgb * input.color.rgb * surfaceLight, unlitColor, material.options.y > 0.5) * material.options.w),
  color.rgb,
  material.stage.x > 0.0
 );
 // On characters & foliage, blend direct anCelShade for crisp 2-3 band anime cel clarity & skin protection.
 if((isCharacter || isFoliage) && material.stage.x <= 0.0 && material.options.y <= 0.5 && !isWater && !isVfx){
  let baseCol = clamp(tex.rgb * input.color.rgb * diffuseFactor, vec3f(0.0), vec3f(1.0));
  let cel = anCelShade(baseCol, ndotlRaw, celEdgeWidth, dayF, duskF, dungeonF, isFoliage, skinMask);
  let stateScale = mix(mix(vec3f(0.42, 0.50, 0.68), vec3f(1.0), dayF), vec3f(0.50, 0.48, 0.66), dungeonF);
  let celLit = anSoftShoulder(cel.litRgb * stateScale + input.objectLighting);
  lit = mix(lit, celLit, select(0.55, 0.68, isCharacter));
 }
 // Deepen non-skin character tunic/armor slightly for crisp figure-ground readability on bright sunlit grass (>=18% luma sep) while keeping skin 100% luminous.
 if(isCharacter && !isWater && !isVfx){
  lit = lit * mix(0.73, 1.0, skinMask);
 }

 if(isWater){
  let waterShading = clamp(env.water.rgb, vec3f(0.0), vec3f(1.0));
  let animeWaterTint = mix(vec3f(0.32, 0.46, 0.68), vec3f(0.72, 0.92, 1.00), dayF);
  let baseWater = tex.rgb * input.color.rgb * waterShading * animeWaterTint;
  lit = select(baseWater, mix(waterColor, baseWater, 0.20), waterPass.plane.z > 0.5 && waterPass.plane.w < 0.5);
 } else if(!isVfx){
  // Object lightmap (buildings/railings/gates/plaza stone): soft compression >1.25 (cap <=1.48)
  // + Cool Shadow Shift in baked shadow & away-facing bands (0 #000000, gentle B > R lavender meanSat ~0.18-0.28, 0 blowout).
  if(material.stagePolicy.z > 0.5){
   let baseCol = select(clamp(tex.rgb, vec3f(0.0), vec3f(1.0)), color.rgb, material.stage.x > 0.0);
   let rawOl = anCompressObjectLightmap(objectLightmap * 2.0) * sunShade * occlusion;
   let olLuma = anLuma(rawOl);
   let bakedShadowW = 1.0 - smoothstep(0.52, 1.06, olLuma);
   let combinedShadowW = clamp(max(bakedShadowW, (1.0 - tMid) * 0.72), 0.0, 1.0);
   let olCoolMul = mix(
    mix(vec3f(0.64, 0.76, 1.14), mix(vec3f(0.84, 0.85, 1.04), vec3f(0.84, 0.68, 1.08), duskF), dayF),
    vec3f(0.72, 0.70, 1.12),
    dungeonF
   );
   let olFloor = mix(
    mix(vec3f(0.28, 0.34, 0.50), mix(vec3f(0.54, 0.54, 0.62), vec3f(0.60, 0.48, 0.72), duskF), dayF),
    vec3f(0.30, 0.29, 0.48),
    dungeonF
   );
   let coolOl = mix(rawOl, max(rawOl, olFloor) * olCoolMul, combinedShadowW * 0.76);
   let celOlMod = mix(mix(0.90, 0.99, tMid), 1.06, tLit);
   // Preserve crisp readability on signboards (e.g. "Ma" / "Changan") without muting stroke contrast.
   let olEffective = select(coolOl * celOlMod, clamp(rawOl, vec3f(0.45), vec3f(1.18)), isSignOrCutoutBld);
   let bldDaySunset = mix(vec3f(1.0), vec3f(1.08, 0.86, 0.76), duskF);
   let bldNightScale = mix(mix(vec3f(0.36, 0.46, 0.72), bldDaySunset, dayF), vec3f(0.46, 0.44, 0.64), dungeonF);
   // Preserve luminous vermilion lanterns & warm lights at Night while bathing stone/walls in cool sapphire moonlight.
   let warmLanternMask = anHueRangeWeight(texHsv.x, 8.0, 22.0, 10.0) * smoothstep(0.34, 0.52, texHsv.y) * (1.0 - dayF);
   let effectiveStateScale = mix(mix(vec3f(1.0), bldNightScale, 0.88), vec3f(1.06, 0.88, 0.80), warmLanternMask * 0.78);
   lit = anSoftShoulder(baseCol * olEffective * effectiveStateScale + coolLift * 0.55);
  }
  if(material.multiTex.x > 0.5){
   let second = select(extraTex, baseTex, material.multiTex.x > 1.5);
   let weight = select(second.a, material.multiTex.z, u32(material.multiTex.y) == 14u);
   lit = second.rgb * weight + lit * (1.0 - weight);
  }
  if(environmentAdd){
   lit = clamp(lit + reflected * 0.28, vec3f(0.0), vec3f(0.985));
  } else if(material.reflection.x > 0.5 && env.reflection.w > 0.5 && input.opacity == 1.0){
   let stage0 = clamp(reflected * env.reflection.rgb, vec3f(0.0), vec3f(1.0));
   lit = clamp(lit + tex.a * stage0 * 0.28, vec3f(0.0), vec3f(0.985));
  }

  // Section 3.3.2: Crisp Anime Specular on metal/armor/gold dragon (0.32) & glazed blue roof (0.22); 0.00 on skin/grass/foliage.
  let viewDir = normalize(-env.forward.xyz);
  let H = normalize(L + viewDir);
  let specBand = smoothstep(0.90, 0.94, pow(max(dot(worldN, H), 0.0), 24.0));
  let isGoldMetal = anHueRangeWeight(texHsv.x, 44.0, 14.0, 8.0) * smoothstep(0.24, 0.36, texHsv.y);
  let isGlazedBlue = anHueRangeWeight(texHsv.x, 198.0, 18.0, 10.0) * smoothstep(0.16, 0.28, texHsv.y);
  let isArmorMetal = select(0.0, (1.0 - skinMask) * (0.45 + 0.55 * select(0.0, 1.0, material.reflection.x > 0.5)), isCharacter);
  let specStrength = select(
   max(max(isGoldMetal * 0.32, isArmorMetal * 0.30), isGlazedBlue * 0.22),
   0.0,
   isFoliage || isSignOrCutoutBld
  );
  if(specStrength > 0.01){
   lit = clamp(lit + rimCol * (specBand * specStrength * sunShade * max(dayScale, 0.25)), vec3f(0.0), vec3f(0.985));
  }

  // Section 3.3.2: Sunlit / Moonlit Rim Light separating characters & silhouettes cleanly across all 4 states.
  let rimFresnel = smoothstep(0.55, 0.85, pow(1.0 - clamp(viewN.z, 0.0, 1.0), 2.6));
  let rimLightGate = mix(0.52 + 0.48 * smoothstep(-0.15, 0.55, ndotlRaw), smoothstep(0.08, 0.55, ndotlRaw), dayScale);
  let rimStrength = select(select(0.12, 0.06, isFoliage), 0.27, isCharacter);
  let rimBoost = rimCol * (rimFresnel * rimLightGate * rimStrength);
  lit = clamp(lit + rimBoost, vec3f(0.0), vec3f(0.985));

  // Keep truly emissive unlit spell/glow cores on MAT_VFX so they never get dark cel outlines.
  if(material.options.y > 0.5 && !isFoliage && !isSignOrCutoutBld){
   let cMax = max(lit.r, max(lit.g, lit.b));
   let cMin = min(lit.r, min(lit.g, lit.b));
   let sat = select(0.0, (cMax - cMin) / cMax, cMax > 1e-4);
   if(sat > 0.58 && cMax > 0.92 && anLuma(lit) > 0.68){
    matId = MAT_VFX;
    detailHint = 0.0;
   }
  }
 } else if(material.equipmentColor.w > 0.0){
  lit = clamp(tex.rgb + clamp(equipment * ${
			rowStates ? "input.equipmentColor" : "material.equipmentColor.rgb"
		} * material.equipmentColor.w, vec3f(0.0), vec3f(1.0)), vec3f(0.0), vec3f(1.0));
 }

 // Dungeon height fog & water-reflection capture mist synchronized to 28/100/280m, 0.62 max.
 let fogApplies = (env.settings.y > 0.5 || material.policy.y > 0.5) && material.policy.x < 0.5;
 let shaderFog = material.policy.y > 1.5;
 var fog = 0.0;
 if(shaderFog && fogApplies){
  let depth = input.viewZ * material.localFogSettings.y;
  let height = 1.0 - (abs(input.worldY - material.localFogSettings.z) - material.localFogSettings.w) * material.stagePolicy.w;
  fog = 1.0 - clamp(min(exp2(-depth * depth), height), 0.0, 1.0);
 } else if(fogApplies && waterPass.plane.w > 0.5){
  fog = clamp(
   smoothstep(28.0, 100.0, zMeters) * waterNearStr + smoothstep(100.0, 280.0, zMeters) * (0.62 - waterNearStr),
   0.0,
   0.62
  );
 }
 let worldMinFloor = select(vec3f(0.068, 0.074, 0.118), vec3f(0.0), isVfx);
 let outRgb = mix(clamp(lit, worldMinFloor, vec3f(0.975)), mistCol, fog);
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
