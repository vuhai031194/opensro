/*
===========================================================================

update.ts - keeps an installed kit current

A player's kit (tools/pack-kit.mjs) stays as installed until the installer
runs again, and nothing told the player when the host published a newer
one. An installed kit now reads the host's /ai/kit.json at start and then
every CHECK_MS. When the published kit is newer, the player gets a window
on their own desktop (update now, or later), and sro_connect and sro_status
say so, so the AI tells them too.

Updating downloads the host's own installer and runs it in a visible
console: the same script the player first installed with, which checks the
kit's SHA-256 and keeps data/. It renames the running folders aside, so the
new version starts the next time Claude Code starts.

Installing runs code from the host, so it happens only when the player
answers "update now", calls for it through sro_update, or has turned
automatic updates on. Automatic updates never apply over an unverified
certificate (a LAN host, SRO_TLS_INSECURE): there the player is asked each
time, as they chose to trust that address when they first installed.

===========================================================================
*/
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const KIT_JSON_PATH = "/ai/kit.json";
const INSTALLER_PATH = "/ai/install.cmd";
const SETTINGS_FILE = "update.json";
const FETCH_TIMEOUT_MS = 15000;
const FIRST_CHECK_MS = 3000;
const CHECK_MS = 15 * 60000;
const MAX_TEXT_BYTES = 64 << 10;
// pack-kit's version line: the package version, then the build minute.
const VERSION_PATTERN = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})-(\d{8}-\d{4})$/;

export type UpdateAnswer = "now" | "later";

export interface UpdateHost {
	fetchText( url: string ): Promise<string>;
	// VERSION.txt on disk: newer than the running one once an install ran.
	installedVersion(): string;
	ask( version: string, running: string ): Promise<UpdateAnswer>;
	runInstaller( script: string ): Promise<void>;
}

export interface UpdateOptions {
	readonly origin: string;
	// The version this process runs, or "checkout" for a repository build.
	readonly running: string;
	readonly dataDir: string;
	// The host's certificate is not verified.
	readonly insecure: boolean;
}

/*
================
isNewer

False for anything that is not a kit version: a broken or foreign answer
must never offer an install.
================
*/
export function isNewer( candidate: string, current: string ): boolean {
	const a = VERSION_PATTERN.exec( candidate ), b = VERSION_PATTERN.exec( current );
	if ( !a || !b ) return false;
	for ( let i = 1; i <= 3; i++ ) {
		const delta = Number( a[i] ) - Number( b[i] );
		if ( delta ) return delta > 0;
	}
	return a[4]! > b[4]!;
}

/*
================
KitUpdater
================
*/
export class KitUpdater {
	// The newest published kit seen that is newer than the running one.
	private latest = "";
	// The version already asked about or installed by itself, so one publish
	// interrupts the player once.
	private handled = "";
	private failure = "";
	private busy = false;

	constructor( private readonly options: UpdateOptions, private readonly host: UpdateHost ) {}

	/*
	================
	start
	================
	*/
	start() {
		if ( !this.installedKit() ) return;
		setTimeout( () => void this.check(), FIRST_CHECK_MS ).unref();
		setInterval( () => void this.check(), CHECK_MS ).unref();
	}

	installedKit(): boolean {
		return VERSION_PATTERN.test( this.options.running );
	}

	/*
	================
	check

	One look at the host, then the window or the automatic install. An
	unreachable host or a broken answer changes nothing: the next look
	tries again.
	================
	*/
	async check(): Promise<void> {
		if ( !this.installedKit() || this.busy ) return;
		this.busy = true;
		try {
			await this.refresh();
			const published = this.latest;
			if ( !this.pending() || this.handled === published ) return;
			this.handled = published;
			if ( this.auto() && !this.options.insecure ) {
				await this.install();
			} else if ( await this.host.ask( published, this.options.running ) === "now" ) {
				await this.install();
			}
		} catch ( error ) {
			console.error( `[sro-mcp] update check: ${reason( error )}` );
		} finally {
			this.busy = false;
		}
	}

	// Reads the published version, asking and installing nothing.
	async refresh(): Promise<void> {
		const published = await this.published();
		if ( isNewer( published, this.options.running ) ) this.latest = published;
	}

	// A newer kit is out and not yet installed here.
	pending(): boolean {
		return !!this.latest && !this.onDisk( this.latest );
	}

	/*
	================
	install

	Runs the host's installer. The caller has the player's word for it.
	================
	*/
	async install(): Promise<void> {
		this.failure = "";
		try {
			const script = await this.host.fetchText( this.url( INSTALLER_PATH ) );
			if ( !script.startsWith( "@echo off" ) ) throw new Error( "the host did not send an installer" );
			await this.host.runInstaller( script );
		} catch ( error ) {
			this.failure = reason( error );
			throw error;
		}
	}

	/*
	================
	notice

	What the AI is told with sro_connect and sro_status; "" when current.
	================
	*/
	notice(): string {
		if ( !this.latest ) return "";
		if ( this.onDisk( this.latest ) ) {
			return `UPDATE: Silkroad AI ${this.latest} is installed, but this session still runs ${this.options.running}. Tell the player to quit Claude Code and open it again (khởi động lại Claude Code).`;
		}
		const failed = this.failure ? ` The last try failed: ${this.failure}.` : "";
		return `UPDATE: a newer Silkroad AI is out (${this.latest}; this one is ${this.options.running}). Tell the player; when they agree ("cập nhật"), call sro_update action=install.${failed}`;
	}

	auto(): boolean {
		try {
			return JSON.parse( readFileSync( path.join( this.options.dataDir, SETTINGS_FILE ), "utf8" ) ).auto === true;
		} catch {
			return false;
		}
	}

	setAuto( auto: boolean ) {
		mkdirSync( this.options.dataDir, { recursive: true } );
		writeFileSync( path.join( this.options.dataDir, SETTINGS_FILE ), `${JSON.stringify( { auto } )}\n` );
	}

	describe(): string {
		const mode = !this.auto() ?
			"ask first" :
			this.options.insecure ?
			"automatic is on, but this host's certificate is not verified, so the player is still asked" :
			"automatic";
		return `Silkroad AI ${this.options.running}${
			this.latest ? `; newest ${this.latest}` : "; no newer version seen"
		}; updates: ${mode}.`;
	}

	private async published(): Promise<string> {
		const kit = JSON.parse( await this.host.fetchText( this.url( KIT_JSON_PATH ) ) ) as { version?: unknown; };
		return typeof kit.version === "string" ? kit.version : "";
	}

	private onDisk( version: string ): boolean {
		return this.host.installedVersion() === version;
	}

	private url( route: string ): string {
		return `${this.options.origin.replace( /\/+$/, "" )}${route}`;
	}
}

function reason( error: unknown ): string {
	return error instanceof Error ? error.message : String( error );
}

// ============================================================================
// the player's computer

/*
================
fetchText

A small text answer from the game host. The LAN host's certificate is
trusted by server.ts (SRO_TLS_INSECURE), as for every other request.
================
*/
export async function fetchText( url: string ): Promise<string> {
	const response = await fetch( url, { signal: AbortSignal.timeout( FETCH_TIMEOUT_MS ), redirect: "error" } );
	if ( !response.ok ) throw new Error( `${response.status} from the game host` );
	const body = await response.text();
	if ( body.length > MAX_TEXT_BYTES ) throw new Error( "the game host's answer is too large" );
	return body;
}

// The window. Its words arrive in environment variables, so nothing the
// host sends is ever part of the script.
const POPUP_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = $env:SRO_POPUP_TITLE
$form.AutoScaleMode = 'Dpi'
$form.ClientSize = New-Object System.Drawing.Size(560, 250)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.Font = New-Object System.Drawing.Font('Segoe UI', 12)
$label = New-Object System.Windows.Forms.Label
$label.Text = $env:SRO_POPUP_BODY
$label.SetBounds(24, 20, 512, 150)
$now = New-Object System.Windows.Forms.Button
$now.Text = $env:SRO_POPUP_NOW
$now.SetBounds(206, 186, 180, 44)
$now.DialogResult = 'Yes'
$later = New-Object System.Windows.Forms.Button
$later.Text = $env:SRO_POPUP_LATER
$later.SetBounds(398, 186, 138, 44)
$later.DialogResult = 'No'
$form.Controls.AddRange(@($label, $now, $later))
$form.CancelButton = $later
# The console is hidden through the process's start flags, which also hide
# the first window a process shows: this one is shown again by name.
Add-Type -Name Win -Namespace Sro -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int how);'
$form.Add_Shown({ [void][Sro.Win]::ShowWindow($form.Handle, 5); $form.Activate() })
if ($form.ShowDialog() -eq 'Yes') { 'now' } else { 'later' }
`;

/*
================
popupWords
================
*/
export function popupWords( version: string, running: string, lang: "en" | "vi" ) {
	if ( lang === "vi" ) {
		return {
			title: "Silkroad AI - có bản mới",
			body:
				`Đã có bản Silkroad AI mới: ${version}\r\nBạn đang dùng: ${running}\r\n\r\nBấm "Cập nhật ngay" để tải và cài. Cài xong, hãy thoát hẳn Claude Code rồi mở lại.`,
			now: "Cập nhật ngay",
			later: "Để sau"
		};
	}
	return {
		title: "Silkroad AI - update available",
		body:
			`A newer Silkroad AI is out: ${version}\r\nYou have: ${running}\r\n\r\n"Update now" downloads and installs it. Then quit Claude Code and open it again.`,
		now: "Update now",
		later: "Later"
	};
}

/*
================
askPlayer

The update window on the player's desktop. Anything but a press of the
update button, a machine that cannot show it included, is "later".
================
*/
export function askPlayer( version: string, running: string, lang: "en" | "vi" ): Promise<UpdateAnswer> {
	const words = popupWords( version, running, lang );
	return new Promise( resolve => {
		const child = spawn(
			"powershell.exe",
			[ "-NoProfile", "-STA", "-EncodedCommand", Buffer.from( POPUP_SCRIPT, "utf16le" ).toString( "base64" ) ],
			{
				env: {
					...process.env,
					SRO_POPUP_TITLE: words.title,
					SRO_POPUP_BODY: words.body,
					SRO_POPUP_NOW: words.now,
					SRO_POPUP_LATER: words.later
				},
				stdio: [ "ignore", "pipe", "ignore" ],
				windowsHide: true
			}
		);
		let out = "";
		child.stdout.on( "data", chunk => out += chunk );
		child.on( "error", () => resolve( "later" ) );
		child.on( "close", () => resolve( out.trim() === "now" ? "now" : "later" ) );
	} );
}

/*
================
launchInstaller

The installer in its own console, which stays open so the player reads how
it ended. It outlives this process: the player may quit Claude Code while
it downloads.
================
*/
export function launchInstaller( script: string ): Promise<void> {
	const file = path.join( mkdtempSync( path.join( tmpdir(), "sro-update-" ) ), "sro-ai.cmd" );
	writeFileSync( file, script );
	return new Promise( ( resolve, reject ) => {
		const child = spawn( "cmd.exe", [ "/d", "/c", `start "Silkroad AI" cmd /d /c ""${file}" & pause"` ], {
			detached: true,
			stdio: "ignore",
			windowsVerbatimArguments: true
		} );
		child.on( "error", reject );
		child.on( "spawn", () => {
			child.unref();
			resolve();
		} );
	} );
}
