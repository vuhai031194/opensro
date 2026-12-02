/*
===========================================================================

pipeline-blend.ts - D3D9 blend mapping and common geometry pipeline states

Pure fixed-function state helpers shared by pipelines.ts. Owned by
device/device.ts.

===========================================================================
*/
import {
	D3DBLEND_BLENDFACTOR,
	D3DBLEND_BOTHINVSRCALPHA,
	D3DBLEND_BOTHSRCALPHA,
	D3DBLEND_DESTALPHA,
	D3DBLEND_DESTCOLOR,
	D3DBLEND_INVBLENDFACTOR,
	D3DBLEND_INVDESTALPHA,
	D3DBLEND_INVDESTCOLOR,
	D3DBLEND_INVSRCALPHA,
	D3DBLEND_INVSRCCOLOR,
	D3DBLEND_ONE,
	D3DBLEND_SRCALPHA,
	D3DBLEND_SRCALPHASAT,
	D3DBLEND_SRCCOLOR,
	D3DBLEND_ZERO,
	validBlend,
	type BlendPair
} from "@/engine/foundation/rendering/blend-state";

// The pair a material that blends without naming one draws with.
export const DEFAULT_BLEND: BlendPair = Object.freeze( {
	source: D3DBLEND_SRCALPHA,
	destination: D3DBLEND_INVSRCALPHA
} );

function blendFactor( factor: number ): GPUBlendFactor {
	switch ( factor ) {
		case D3DBLEND_ZERO:
		case D3DBLEND_INVDESTALPHA:
			return "zero";
		case D3DBLEND_ONE:
		case D3DBLEND_DESTALPHA:
			return "one";
		case D3DBLEND_SRCCOLOR:
			return "src";
		case D3DBLEND_INVSRCCOLOR:
			return "one-minus-src";
		case D3DBLEND_SRCALPHA:
			return "src-alpha";
		case D3DBLEND_INVSRCALPHA:
			return "one-minus-src-alpha";
		case D3DBLEND_DESTCOLOR:
			return "dst";
		case D3DBLEND_INVDESTCOLOR:
			return "one-minus-dst";
		case D3DBLEND_SRCALPHASAT:
			return "src-alpha-saturated";
		case D3DBLEND_BLENDFACTOR:
			return "constant";
		case D3DBLEND_INVBLENDFACTOR:
			return "one-minus-constant";
		default:
			throw Error( "Undefined D3D blend factor" );
	}
}

export function blendState( pair: BlendPair ): GPUBlendState {
	if ( !validBlend( pair ) ) throw Error( "Undefined D3D blend pair" );
	let source = pair.source, destination = pair.destination;
	if ( source === D3DBLEND_BOTHSRCALPHA ) {
		source = D3DBLEND_SRCALPHA;
		destination = D3DBLEND_INVSRCALPHA;
	} else if ( source === D3DBLEND_BOTHINVSRCALPHA ) {
		source = D3DBLEND_INVSRCALPHA;
		destination = D3DBLEND_SRCALPHA;
	}
	const component: GPUBlendComponent = {
		srcFactor: blendFactor( source ),
		dstFactor: blendFactor( destination ),
		operation: "add"
	};
	return { color: component, alpha: component };
}

export interface GeometryPipelineState {
	readonly blend: BlendPair | null;
	readonly cull: boolean;
	readonly depthWrite: boolean;
	readonly depthCompare: "less-equal" | "always";
}

export function geometryPipelineKey( state: GeometryPipelineState ): string {
	const blend = state.blend ? `${state.blend.source}/${state.blend.destination}` : "opaque";
	return `${blend}|${state.cull ? "cull" : "none"}|${state.depthWrite ? "write" : "keep"}|${state.depthCompare}`;
}

export const COMMON_GEOMETRY_STATES: readonly GeometryPipelineState[] = [ false, true ].flatMap( cull => [
	{ blend: null, cull, depthWrite: true, depthCompare: "less-equal" as const },
	{ blend: DEFAULT_BLEND, cull, depthWrite: false, depthCompare: "less-equal" as const },
	{ blend: DEFAULT_BLEND, cull, depthWrite: true, depthCompare: "less-equal" as const },
	{
		blend: { source: D3DBLEND_SRCALPHA, destination: D3DBLEND_ONE },
		cull,
		depthWrite: false,
		depthCompare: "less-equal" as const
	},
	{
		blend: { source: D3DBLEND_ZERO, destination: D3DBLEND_SRCCOLOR },
		cull,
		depthWrite: false,
		depthCompare: "less-equal" as const
	},
	{ blend: DEFAULT_BLEND, cull, depthWrite: false, depthCompare: "always" as const },
	{
		blend: { source: D3DBLEND_SRCALPHA, destination: D3DBLEND_ONE },
		cull,
		depthWrite: false,
		depthCompare: "always" as const
	}
] );
