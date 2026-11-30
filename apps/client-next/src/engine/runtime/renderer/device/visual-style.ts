/*
===========================================================================

visual-style.ts - scene-only post-processing stage for the Video tab's Visual option

Port-only, not native. When Visual is set to a non-default style ("muc-mai"),
the 3D scene (after bloom, HDR tone-map, MSAA and render-scale resolve) lands
in this owner's colour intermediate and one fullscreen pass reads both that
colour target and the scene depth buffer, writing into the composed frame
before world labels and UI draw. At Default the owner allocates nothing and
compiles no shader, keeping the native frame path byte-identical.

===========================================================================
*/
import type { VisualStyle } from "@/engine/foundation/rendering/video-options";
import type { VisualStyleDraw } from "../internal/gpu-contract";
import { destroyNow, type Retire } from "./retirement";

// Draft ink-wash (Mực Mài) shader proving colour + hardware depth sampling
// ahead of UI composition; the Art Director's final look replaces this body.
const MUC_MAI_WGSL = `
@group(0) @binding(0) var sourceColor: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
@group(0) @binding(2) var sourceDepth: texture_depth_2d;

struct V {
	@builtin(position) position: vec4f,
	@location(0) uv: vec2f,
};

@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
	let p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0))[i];
	return V(vec4f(p, 0.0, 1.0), vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5));
}

fn loadDepth(coord: vec2i, dims: vec2i) -> f32 {
	let c = clamp(coord, vec2i(0, 0), dims - vec2i(1, 1));
	return textureLoad(sourceDepth, c, 0);
}

@fragment fn fs(v: V) -> @location(0) vec4f {
	let color = textureSampleLevel(sourceColor, linearSampler, v.uv, 0.0).rgb;
	let dims = vec2i(textureDimensions(sourceDepth));
	let coord = clamp(vec2i(v.position.xy), vec2i(0, 0), dims - vec2i(1, 1));

	let dC = loadDepth(coord, dims);
	let dR = loadDepth(coord + vec2i(1, 0), dims);
	let dL = loadDepth(coord - vec2i(1, 0), dims);
	let dD = loadDepth(coord + vec2i(0, 1), dims);
	let dU = loadDepth(coord - vec2i(0, 1), dims);
	let depthEdge = clamp((abs(dR - dL) + abs(dD - dU)) * 120.0, 0.0, 1.0);

	// Soft ink-wash desaturation onto warm rice-paper tones with depth-driven ink contour.
	let luma = dot(color, vec3f(0.299, 0.587, 0.114));
	let paper = vec3f(0.95, 0.92, 0.85);
	let ink = vec3f(0.11, 0.12, 0.14);
	let wash = mix(ink, paper, smoothstep(0.05, 0.92, luma));
	let tinted = mix(wash, color * vec3f(0.96, 0.93, 0.86), 0.30);
	let outlined = mix(tinted, ink, depthEdge * 0.65);
	return vec4f(clamp(outlined, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

/*
================
createVisualStyle

Owns the scene colour intermediate and the fullscreen visual-style pass.
prepare() at "default" owns nothing and returns undefined.
================
*/
export function createVisualStyle( device: GPUDevice, format: GPUTextureFormat, retire: Retire = destroyNow ) {
	// Compilation and validation failures use the device's existing terminal
	// error path; a device that stays on Default never compiles this stage.
	let pipeline: GPURenderPipeline | null = null;
	let sampler: GPUSampler | null = null;
	/*
	================
	ensure
	================
	*/
	const ensure = () => {
		if ( pipeline ) return;
		const module = device.createShaderModule( {
			label: "visual-style-muc-mai",
			code: MUC_MAI_WGSL
		} );
		pipeline = device.createRenderPipeline( {
			label: "visual-style-muc-mai",
			layout: "auto",
			vertex: { module, entryPoint: "vs" },
			fragment: { module, entryPoint: "fs", targets: [ { format } ] },
			primitive: { topology: "triangle-list" }
		} );
		sampler = device.createSampler( {
			minFilter: "linear",
			magFilter: "linear",
			addressModeU: "clamp-to-edge",
			addressModeV: "clamp-to-edge"
		} );
	};
	let target: GPUTexture | null = null,
		view: GPUTextureView | null = null,
		binding: GPUBindGroup | null = null,
		boundDepth: GPUTextureView | null = null,
		width = 0,
		height = 0,
		disposed = false;
	/*
	================
	clear
	================
	*/
	function clear() {
		if ( target ) retire( target );
		target = null;
		view = null;
		binding = null;
		boundDepth = null;
		width = height = 0;
	}
	return {
		/*
		================
		prepare

		The scene intermediate for a w x h frame, (re)created when the size
		changes; undefined (and no target) while Visual is Default.
		================
		*/
		prepare( w: number, h: number, style: VisualStyle | undefined ): VisualStyleDraw | undefined {
			if ( disposed ) throw Error( "Visual style owner disposed" );
			if ( !style || style === "default" ) {
				clear();
				return;
			}
			ensure();
			if ( width !== w || height !== h ) {
				clear();
				width = w;
				height = h;
				target = device.createTexture( {
					label: "visual-style-scene-color",
					size: [ w, h ],
					format,
					usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
				} );
				view = target.createView();
			}
			const epoch = target;
			return {
				view: view!,
				/*
				================
				encode
				================
				*/
				encode( encoder, output, depth ) {
					if ( disposed || epoch !== target || !pipeline || !view || !sampler ) {
						throw Error( "Stale visual style target" );
					}
					if ( !binding || boundDepth !== depth ) {
						binding = device.createBindGroup( {
							layout: pipeline.getBindGroupLayout( 0 ),
							entries: [
								{ binding: 0, resource: view },
								{ binding: 1, resource: sampler },
								{ binding: 2, resource: depth }
							]
						} );
						boundDepth = depth;
					}
					const pass = encoder.beginRenderPass( {
						label: "visual-style",
						colorAttachments: [ { view: output, loadOp: "clear", storeOp: "store" } ]
					} );
					pass.setPipeline( pipeline );
					pass.setBindGroup( 0, binding );
					pass.draw( 3 );
					pass.end();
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
			clear();
			disposed = true;
		}
	};
}
