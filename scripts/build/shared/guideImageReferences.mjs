// CIFPML image dependencies live in texthelp, outside resinfo DDJ fields.
// Discover every authored language/branch, rather than maintaining an allowlist.
export function collectGuideImageReferences( source ) {
	const references = new Set();
	for ( const match of source.matchAll( /<img\b[^>]*\bsrc\s*=\s*["']([^"']+\.ddj)["']/gi ) ) {
		const reference = match[1].replaceAll( "\\", "/" ).toLowerCase();
		if ( !/^(interface|icon)\/[a-z0-9_./-]+\.ddj$/.test( reference ) || reference.split( "/" ).includes( ".." ) ) {
			// LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1): a translated VSRO client
			// names guide images outside interface/ and icon/ (Turkish arabirim/rehber/);
			// skip them instead of refusing the whole interface build.
			if ( process.env.SRO_VSRO_BASE === "1" ) {
				console.warn( `[vsro-local] skipped guide image reference: ${reference}` );
				continue;
			}
			throw new Error( `Invalid guide image reference: ${reference}` );
		}
		references.add( reference );
	}
	return [ ...references ].sort();
}
