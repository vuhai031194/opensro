/*
===========================================================================

dev-remote.mjs - launch the local Vite client proxied to a remote OpenSRO origin

Opt-in helper for local visual development against a live server (default
https://sro.pusilung.io) without building local assets or running Go servers.
Leaving SRO_REMOTE_ORIGIN unset keeps `pnpm dev` identical to upstream.

===========================================================================
*/
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), "../.." );
const clientRoot = path.join( repoRoot, "apps/client-next" );
const viteEntry = path.join( repoRoot, "node_modules/vite/bin/vite.js" );
const remoteOrigin = process.env.SRO_REMOTE_ORIGIN || "https://sro.pusilung.io";

const child = spawn(
	process.execPath,
	[ viteEntry, "--host", "127.0.0.1", "--port", "5180", "--strictPort", ...process.argv.slice( 2 ) ],
	{
		cwd: clientRoot,
		stdio: "inherit",
		env: { ...process.env, SRO_REMOTE_ORIGIN: remoteOrigin }
	}
);

child.on( "exit", code => process.exit( code ?? 0 ) );
