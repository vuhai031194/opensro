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

The host's kit.json also carries the release's notes (CHANGELOG.md, via
pack-kit): the window and the AI's notice say what is new, and the first
session on a newly installed version tells the player once what changed.
Notes are the host's words shown as text, never run, cut to a few short
lines without control characters.

Automatic updates are on unless the player turned them off (owner,
2026-11-30: players stayed on kits hours old and missed the fixes). A
newer kit then installs by itself over a verified certificate: the same
host and installer the player chose when they first installed. Turning
them off (sro_update auto_off) needs no window; turning them back on, and
any install the player is asked about, takes the player's own press of
the window's button. The model may ask through sro_update, but it cannot
answer the window, so a chat line that talks it into updating changes
nothing by itself. Automatic updates never apply over an unverified
certificate (a LAN host, SRO_TLS_INSECURE): there the player is asked each
time, as they chose to trust that address when they first installed. Over
plain HTTP from another computer nothing is installed at all: anyone on
the way could replace the script.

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
// What a release's notes may take: the window has room for a few short lines.
const MAX_NOTES = 6;
const MAX_NOTE_CHARS = 200;
// Control and format characters (bidi overrides, zero-width marks) never
// reach the window or the model.
const HIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}]/gu;
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set( [ "127.0.0.1", "localhost", "[::1]" ] );
// pack-kit's version line: the package version, then the build minute.
const VERSION_PATTERN = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})-(\d{8}-\d{4})$/;

export type UpdateAnswer = "now" | "later";
// What the window asks leave for.
export type UpdateRequest = "install" | "auto";
// "open": a window is already waiting for the player.
export type UpdateOutcome = "done" | "declined" | "open";

export interface UpdateHost {
	fetchText( url: string ): Promise<string>;
	// VERSION.txt on disk: newer than the running one once an install ran.
	installedVersion(): string;
	ask( version: string, running: string, request: UpdateRequest, notes: readonly string[] ): Promise<UpdateAnswer>;
	// The running kit's own release notes (its CHANGELOG.md), for telling the
	// player once what changed after an update.
	runningNotes(): readonly string[];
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
releaseNotesOf

A kit.json's notes as the window and the model may show them: strings
only, hidden characters dropped, at most MAX_NOTES of MAX_NOTE_CHARS.
================
*/
export function releaseNotesOf( kit: unknown ): readonly string[] {
	const notes = (kit as { notes?: unknown; } | null)?.notes;
	if ( !Array.isArray( notes ) ) return [];
	return cleanNotes( notes );
}

/*
================
cleanNotes
================
*/
export function cleanNotes( notes: readonly unknown[] ): readonly string[] {
	return notes.filter( ( note ): note is string => typeof note === "string" )
		.map( note => note.replace( HIDDEN_CHARACTERS, " " ).replace( /\s+/g, " " ).trim().slice( 0, MAX_NOTE_CHARS ) )
		.filter( Boolean ).slice( 0, MAX_NOTES );
}

/*
================
packageVersion

"0.5.0" of "0.5.0-20261130-1400"; "" for anything else.
================
*/
export function packageVersion( kitVersion: string ): string {
	const match = VERSION_PATTERN.exec( kitVersion );
	return match ? `${match[1]}.${match[2]}.${match[3]}` : "";
}

/*
================
KitUpdater
================
*/
export class KitUpdater {
	// The newest published kit seen that is newer than the running one.
	private latest = "";
	private latestNotes: readonly string[] = [];
	// The version already asked about or installed by itself, so one publish
	// interrupts the player once.
	private handled = "";
	private failure = "";
	private busy = false;
	private asking = false;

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
			if ( !this.pending() || this.handled === published || this.channel() === "plain" ) return;
			this.handled = published;
			if ( this.auto() && this.channel() === "verified" ) await this.install();
			else await this.request( "install" );
		} catch ( error ) {
			console.error( `[sro-mcp] update check: ${reason( error )}` );
		} finally {
			this.busy = false;
		}
	}

	// Reads the published version, asking and installing nothing.
	async refresh(): Promise<void> {
		const published = await this.published();
		if ( !isNewer( published.version, this.options.running ) ) return;
		this.latest = published.version;
		this.latestNotes = published.notes;
	}

	// A newer kit is out and not yet installed here.
	pending(): boolean {
		return !!this.latest && !this.onDisk( this.latest );
	}

	/*
	================
	request

	Asks the player in the window, then does what they allowed.
	================
	*/
	async request( what: UpdateRequest ): Promise<UpdateOutcome> {
		if ( this.asking ) return "open";
		this.asking = true;
		let answer: UpdateAnswer;
		try {
			answer = await this.host.ask( this.latest, this.options.running, what, this.latestNotes );
		} finally {
			this.asking = false;
		}
		if ( answer !== "now" ) return "declined";
		if ( what === "auto" ) this.setAuto( true );
		else await this.install();
		return "done";
	}

	/*
	================
	install

	Runs the host's installer. The caller has the player's word for it
	(request) or their standing leave (automatic updates).
	================
	*/
	async install(): Promise<void> {
		this.failure = "";
		try {
			if ( this.channel() === "plain" ) {
				throw new Error( "updates need https: the installer is not run over plain HTTP" );
			}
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
		return `UPDATE: a newer Silkroad AI is out (${this.latest}; this one is ${this.options.running}).${
			quoteNotes( this.latestNotes )
		} Tell the player what is new, in their language; when they agree ("cập nhật"), call sro_update action=install.${failed}`;
	}

	/*
	================
	takeWhatsNew

	Once per installed version, the first session on it: what this version
	changed, for the AI to tell the player. "" after that, for a repository
	build, or when the kit carries no notes.
	================
	*/
	takeWhatsNew(): string {
		const release = packageVersion( this.options.running );
		if ( !release || this.settings().seen === release ) return "";
		this.saveSettings( { seen: release } );
		const notes = cleanNotes( this.host.runningNotes() );
		if ( !notes.length ) return "";
		return `UPDATED: this is Silkroad AI ${release}, newly installed.${
			quoteNotes( notes )
		} Tell the player briefly what is new, in their language, once.`;
	}

	// On until the player turned it off: only an explicit false is "ask first".
	auto(): boolean {
		return this.settings().auto !== false;
	}

	setAuto( auto: boolean ) {
		this.saveSettings( { auto } );
	}

	private settings(): { auto?: unknown; seen?: unknown; } {
		try {
			return JSON.parse( readFileSync( path.join( this.options.dataDir, SETTINGS_FILE ), "utf8" ) ) ?? {};
		} catch {
			return {};
		}
	}

	private saveSettings( change: { auto?: boolean; seen?: string; } ) {
		mkdirSync( this.options.dataDir, { recursive: true } );
		const next = { ...this.settings(), ...change };
		writeFileSync( path.join( this.options.dataDir, SETTINGS_FILE ), `${JSON.stringify( next )}\n` );
	}

	describe(): string {
		const mode = !this.auto() ?
			"ask first" :
			this.channel() !== "verified" ?
			"automatic is on, but this host's certificate is not verified, so the player is still asked" :
			"automatic";
		return `Silkroad AI ${this.options.running}${
			this.latest ? `; newest ${this.latest}` : "; no newer version seen"
		}; updates: ${mode}.${this.latest ? quoteNotes( this.latestNotes ) : ""}`;
	}

	private async published(): Promise<{ version: string; notes: readonly string[]; }> {
		const kit = JSON.parse( await this.host.fetchText( this.url( KIT_JSON_PATH ) ) ) as { version?: unknown; };
		return { version: typeof kit.version === "string" ? kit.version : "", notes: releaseNotesOf( kit ) };
	}

	/*
	================
	channel

	How far the installer can be trusted on its way here. This computer's
	own game (a loopback name) never leaves it.
	================
	*/
	private channel(): "verified" | "unverified" | "plain" {
		let url: URL;
		try {
			url = new URL( this.options.origin );
		} catch {
			return "plain";
		}
		if ( url.protocol !== "https:" && !LOOPBACK_HOSTS.has( url.hostname ) ) return "plain";
		return this.options.insecure ? "unverified" : "verified";
	}

	private onDisk( version: string ): boolean {
		return this.host.installedVersion() === version;
	}

	private url( route: string ): string {
		return `${this.options.origin.replace( /\/+$/, "" )}${route}`;
	}
}

/*
================
quoteNotes

Release notes for the model, quoted as the host's words.
================
*/
function quoteNotes( notes: readonly string[] ): string {
	return notes.length ?
		` What is new (release notes, quoted): ${notes.map( note => `"${note}"` ).join( "; " )}.` :
		"";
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
$form.ClientSize = New-Object System.Drawing.Size(640, 400)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.Font = New-Object System.Drawing.Font('Segoe UI', 11)
$label = New-Object System.Windows.Forms.Label
$label.Text = $env:SRO_POPUP_BODY
$label.SetBounds(24, 20, 592, 300)
$now = New-Object System.Windows.Forms.Button
$now.Text = $env:SRO_POPUP_NOW
$now.SetBounds(286, 336, 180, 44)
$now.DialogResult = 'Yes'
$later = New-Object System.Windows.Forms.Button
$later.Text = $env:SRO_POPUP_LATER
$later.SetBounds(478, 336, 138, 44)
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
export function popupWords(
	version: string,
	running: string,
	lang: "en" | "vi",
	request: UpdateRequest,
	notes: readonly string[] = []
) {
	const listed = notes.length ?
		`\r\n\r\n${lang === "vi" ? "Có gì mới:" : "What is new:"}\r\n${
			notes.map( note => `• ${note}` ).join( "\r\n" )
		}` :
		"";
	if ( request === "auto" ) {
		return lang === "vi" ?
			{
				title: "Silkroad AI - tự động cập nhật",
				body:
					"Bật tự động cập nhật?\r\n\r\nTừ nay, bản Silkroad AI mới từ máy chủ game được tải và cài trên máy này mà không hỏi lại. Chỉ bật khi chính bạn vừa yêu cầu.",
				now: "Bật tự động",
				later: "Không bật"
			} :
			{
				title: "Silkroad AI - automatic updates",
				body:
					"Turn automatic updates on?\r\n\r\nFrom now on a newer Silkroad AI from the game host is installed on this computer without asking. Turn this on only if you just asked for it.",
				now: "Turn on",
				later: "Keep asking"
			};
	}
	if ( lang === "vi" ) {
		return {
			title: "Silkroad AI - có bản mới",
			body:
				`Đã có bản Silkroad AI mới: ${version}\r\nBạn đang dùng: ${running}${listed}\r\n\r\nBấm "Cập nhật ngay" để tải và cài. Cài xong, hãy thoát hẳn Claude Code rồi mở lại.`,
			now: "Cập nhật ngay",
			later: "Để sau"
		};
	}
	return {
		title: "Silkroad AI - update available",
		body:
			`A newer Silkroad AI is out: ${version}\r\nYou have: ${running}${listed}\r\n\r\n"Update now" downloads and installs it. Then quit Claude Code and open it again.`,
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
export function askPlayer(
	version: string,
	running: string,
	lang: "en" | "vi",
	request: UpdateRequest,
	notes: readonly string[] = []
): Promise<UpdateAnswer> {
	const words = popupWords( version, running, lang, request, notes );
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
