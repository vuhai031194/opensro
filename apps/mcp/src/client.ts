/*
===========================================================================

client.ts - a headless OpenSRO player: the real client simulation, no screen

The browser client runs its whole game session (Agent sign-in, transport,
native packet decoding, entities, inventory, combat, quests) inside the
simulation worker. This module hosts that same worker code under Node and
plays the part of the page: it sends session and gameplay commands,
acknowledges world batches, says when the "scene" is ready, and folds
what comes back into one AI-readable world model.

Nothing here talks to the server directly, so the AI plays by exactly
the rules and the visibility a human player has.

===========================================================================
*/
import type { KillHits } from "./int-farm";
import { clearCookies } from "./shims";
import { createSimulation } from "@/engine/runtime/simulation/worker/simulation";
import { mergeGameplaySnapshots } from "@/engine/foundation/gameplay/gameplay-snapshot";
import { monsterMaximumHp } from "@/engine/foundation/ui/target-status";
import type { GameplayCommand, GameplayState } from "@/engine/contracts/gameplay";
import type { EntityState } from "@/engine/contracts/world";
import type {
	AiSharedResult,
	BugReportResult,
	CharacterDraft,
	CharacterKeysCommand,
	CharacterKeysResult,
	CharacterRecord,
	ServerRecord,
	SessionCommand,
	SessionState
} from "@/engine/contracts/session";
import type { HostMessage, WorkerMessage } from "@/engine/contracts/simulation";
import type { ExperimentalGameplay } from "@/engine/foundation/ui/experimental-options";
import { codenameForRef, nameForRef, searchKey } from "./names";
import { toWorld, type WirePose, type WorldPoint } from "./geo";
import { EntryHold, Pacer } from "./pace";
import type { Journeys } from "./travel";
import { monsterRank } from "./client-shared";
import {
	applyWorldEvent,
	noteInvitation,
	inviterName,
	detectGameplayEvents,
	noteRevival,
	noteSpawn,
	noteDeath
} from "./client-events";
export { BERSERK_FULL, chatChannelName, monsterRank } from "./client-shared";

// How long sign-in waits for the server list, then for the login; a caller
// with a tool deadline passes a smaller budget (sro_connect retries).
// Under the server's 25 frames a second and burst of 75 (pace.ts), with room
// for the frames the client sends on its own.
const COMMANDS_PER_SECOND = 15;
const COMMAND_BURST = 30;
const SIGN_IN_LIST_MS = 20000;
const SIGN_IN_LOGIN_MS = 30000;

const JOURNAL_LIMIT = 400;
// Events kept apart from the routine ones' turnover, up to KEPT_LIMIT of
// them: a death fell out of the journal within ten minutes of a busy hunt,
// and the watching session never heard it (sro-94, 2026-11-30). The way a
// walk chose (travel.ts) too: why a walk to Niya turned back east from the
// Karakoram had turned over within eleven minutes (sro-94, 2026-12-01).
const KEPT_KINDS: ReadonlySet<string> = new Set( [
	"death",
	"revived",
	"hunt-stopped",
	"level-up",
	"task-failed",
	"stuck",
	"connection",
	"control",
	"route"
] );
const KEPT_LIMIT = 200;
// The routine events of the DEATH_LEAD_MS before each of the newest
// LEAD_DEATHS deaths stay with it: what killed the character is told in
// the hunt's notes, and they had turned over before the watching session
// asked (sro-94, 2026-12-01).
const DEATH_LEAD_MS = 30000;
const LEAD_DEATHS = 5;
// The chargen answer for a name the server's filter or roster refuses.
const NAME_REFUSED_CODE = 12;
// The gameplay slice a page's Experimental window would send, at the
// simulation's own defaults (gameplay.ts experimental), but for the walk: this
// host loads no region navigation, so the character moves along the server's
// legs. Without it a click's end was heard up to 5 s later, and every 22
// units took 5 s at any speed, ridden or not (measured live, 2026-12-03).
// The pick-up pet's item list rides on it too (petPickupFilter).
const HEADLESS_EXPERIMENTAL: ExperimentalGameplay = {
	predictedRunUp: false,
	webTransport: false,
	jobKillNotices: true,
	dropPlusNotices: true,
	breakNotices: true,
	highlightEventNotices: true,
	homingProjectiles: false,
	sunDropMarker: false,
	warpArrivalSound: false,
	christmasCarols: false,
	sroMacro: false,
	followServerWalks: true
};
// A filed bug report's answer from the Agent, inside the 50 s tool budget.
const BUG_REPORT_WAIT_MS = 45000;
// The shared board answers within the session's own 15 s timeout.
const AI_SHARED_WAIT_MS = 20000;
// The Agent answers a key request within its own 10 s (session.ts manageKeys).
const CHARACTER_KEYS_WAIT_MS = 12000;
const SNAPSHOT_TIME_OFFSET = 8;

export interface ClientConfig {
	readonly origin: string;
	readonly account: string;
	readonly password: string;
	readonly serverId?: string;
	// A character's control key (SRO_CHARACTER_KEY), instead of an account.
	readonly key?: string;
}

export interface AiEvent {
	readonly seq: number;
	readonly at: number;
	readonly kind: string;
	readonly text: string;
}

export interface TrackedEntity {
	readonly gid: number;
	readonly kind: string;
	readonly name: string;
	readonly codename?: string;
	// Lower-case display, English and codename text for name searches.
	readonly search: string;
	readonly level?: number;
	readonly hp?: number;
	readonly maxHp?: number;
	readonly rank?: string;
	readonly pos: WorldPoint;
	readonly regionId: number;
	readonly raw: EntityState;
}

/*
================
HeadlessClient
================
*/
export class HeadlessClient {
	session: SessionState | null = null;
	gameplay: GameplayState | null = null;
	readonly entities = new Map<number, EntityState>();
	readonly hp = new Map<number, number>();
	// Hits on each entity (hp-result impacts), anyone's: an HP the server
	// never sent still shows a target being hurt (runtime-combat.ts
	// stallTick; sro-62, 2026-12-01).
	readonly hitsOn = new Map<number, number>();
	readonly dead = new Set<number>();
	// Players whose party invitations are accepted at once (lower case;
	// sro_party allow and invite, client-events.ts noteInvitation).
	readonly partners = new Set<string>();
	// This death was told (client-events.ts noteDeath), until alive again.
	deathTold = false;
	// Where and when this character last died: the server keeps the spot as
	// the reverse return's second point (reverse.ts).
	deathPoint: { readonly point: WorldPoint; readonly at: number; } | undefined;
	// Monsters that died while they were this character's selected target.
	kills = 0;
	// Their levels added up, over the kills whose level was known, and the
	// EXP the server's gain notices reported, across level-ups: a farm
	// spot's EXP a minute and how far below the character its monsters are
	// (spots.ts).
	killLevelSum = 0;
	killsLevelled = 0;
	expGained = 0;
	// Set while the owner, signed in beside the AI's control key, holds the
	// controls (key-play.ts): every command is refused until they hand them back.
	heldByPlayer = false;
	sim: ReturnType<typeof createSimulation> | null = null;
	simGeneration = 0;
	simBase = 0;
	readonly waiters = new Set<() => void>();
	readonly journal: AiEvent[] = [];
	// The pet item list last sent (petPickupFilter), with its simulation and entry.
	petFilterKey = "";
	eventSeq = 0;
	inputSeq = 0;
	// The slot of the item used last, whoever used it: a refusal is that one's.
	usedSlot: number | undefined;
	// The ways to a goal across water and between towns (the runtime sets it):
	// walks to NPCs and hunting areas take a ferry or a gate by it.
	journeys: Journeys | null = null;
	// Commands leave within the server's inbound budget (pace.ts).
	readonly pacer = new Pacer( COMMANDS_PER_SECOND, COMMAND_BURST );
	// Commands given while the same world is entered again wait for it.
	readonly entryHold = new EntryHold();
	travelRevision = -1;
	readyRevision = -1;
	// A travel event came since world-ready was last sent (maybeWorldReady).
	travelAnswerDue = false;
	// The Berserk gauge the last orb-gauge feedback told (0 to BERSERK_FULL).
	berserk = 0;
	lowHpRaised = false;
	chatSeen = 0;
	noticeSeen = 0;
	// The casts that have hit each monster seen (their tokens), and the
	// latest normal kills with how many each took (int-farm.ts).
	readonly castsOn = new Map<number, Set<string>>();
	readonly normalKills: KillHits[] = [];
	normalKillCount = 0;
	// When the game last refused the pick-up pet an item, its bag full
	// (client-events.ts; runtime-upkeep.ts bagTick reads and clears it).
	petBagRefusedAt = 0;
	lastPhase = "";
	// Inventory deltas count as loot only after entry: the first snapshots
	// fill the bags and the worn set, which nobody picked up.
	lootArmed = false;
	// When this world entry began (epoch ms): older chat lines are history.
	enteredAt = Infinity;
	wasDead = false;

	// client-events.ts: what the AI hears: world and gameplay changes turned into events.
	readonly applyWorldEvent = applyWorldEvent;
	readonly noteInvitation = noteInvitation;
	readonly inviterName = inviterName;
	readonly detectGameplayEvents = detectGameplayEvents;
	readonly noteRevival = noteRevival;
	readonly noteSpawn = noteSpawn;
	readonly noteDeath = noteDeath;

	constructor( readonly config: ClientConfig ) {
		this.startLocal();
	}

	// ============================================================================
	// worker port

	/*
	================
	startLocal

	A fresh simulation; messages from an older one (stopped, or replaced
	by this) are dropped by generation. The cookie jar is emptied first:
	holding the last Agent session, the new simulation would restore it
	(straight to the roster, or back into the world) instead of listing
	servers and signing in the way signIn expects.
	================
	*/
	startLocal() {
		clearCookies();
		const generation = ++this.simGeneration;
		this.sim = createSimulation( ( message: WorkerMessage ) => {
			if ( generation === this.simGeneration ) this.receive( message );
		} );
		this.post( { kind: "start", version: 3 } );
		this.sessionCommand( { kind: "experimental-gameplay", value: HEADLESS_EXPERIMENTAL } );
	}

	stopLocal() {
		this.sim?.receive( { kind: "stop" } );
		this.sim = null;
		this.simGeneration++;
	}

	post( message: HostMessage ) {
		this.sim?.receive( message );
	}

	/*
	================
	simTimeMs

	The simulation clock the gameplay timestamps use, as the last snapshot
	carried it.
	================
	*/
	get simTimeMs(): number {
		return this.simBase;
	}

	setSimTime( value: number ) {
		this.simBase = value;
	}

	wake() {
		for ( const wake of [ ...this.waiters ] ) wake();
	}

	sessionCommand( command: SessionCommand ) {
		this.post( { kind: "session", command } );
	}

	/*
	================
	petPickupFilter

	The pick-up pet's item list (loot.ts pickupFilter): into this process's
	own simulation, through the Experimental gameplay slice (#841, kinds and
	single types), again after a new simulation or a new entry, and each
	time the list changes.
	================
	*/
	petPickupFilter( filter: { readonly kinds: number; readonly types: readonly number[]; readonly text: string; } ) {
		const list = `${filter.kinds}|${filter.types.join( "," )}`;
		if ( !this.sim ) return;
		const key = `${this.simGeneration}|${this.enteredAt}|${list}`;
		if ( key === this.petFilterKey ) return;
		this.petFilterKey = key;
		this.sessionCommand( {
			kind: "experimental-gameplay",
			value: { ...HEADLESS_EXPERIMENTAL, petPickupKinds: filter.kinds, petPickupTypes: [ ...filter.types ] }
		} );
	}

	/*
	================
	receive

	Everything the worker hands its page. World batches are acknowledged
	at once: this host never falls behind on purpose.
	================
	*/
	receive( message: WorkerMessage ) {
		switch ( message.kind ) {
			case "session":
				this.applySession( message.state );
				break;
			case "world":
				for ( const event of message.batch.events ) this.applyWorldEvent( event );
				this.post( { kind: "world-ack", sequence: message.batch.sequence } );
				break;
			case "snapshot":
				this.setSimTime( new DataView( message.buffer ).getFloat64( SNAPSHOT_TIME_OFFSET, true ) );
				this.post( { kind: "recycle", buffer: message.buffer } );
				break;
			case "failure":
				this.note( "failure", `Client simulation failed: ${message.message}` );
				break;
			default:
				break;
		}
		this.maybeWorldReady();
		if ( this.inWorld() && this.localGid() && this.travelState().settled ) this.entryHold.release();
		this.noteRevival();
		this.wake();
	}

	/*
	================
	maybeWorldReady

	The page tells the worker its scene is loaded once per travel; the
	worker then sends 0x3012 and the server starts publishing the world.
	A headless host has no scene to load, so it answers every travel event
	once the character is in the world, not once per revision: a revival
	in town or a teleport resets the client (0x3017), and the worker
	publishes the travel at the reset and again when the new world's
	bootstrap binds. A world-ready sent at the reset finds the world
	unbound and is dropped ("World is not bound"); answered once per
	revision, the bootstrap's copy went unanswered, 0x3012 was never sent
	and the server ignored every walk (sro-a4, 2026-11-27: stuck at the
	Jangan revive point after sro_revive where=town). The page waits for
	its scene, so it only ever answers after the bootstrap. A repeat for a
	travel already answered is ignored by the worker (world.ready).
	================
	*/
	maybeWorldReady() {
		if ( this.session?.phase !== "world" ) return;
		if ( this.travelRevision < 0 || !this.travelAnswerDue || !this.localGid() ) return;
		this.travelAnswerDue = false;
		this.readyRevision = this.travelRevision;
		this.sessionCommand( { kind: "world-ready", travelRevision: this.travelRevision } );
	}

	applySession( state: SessionState ) {
		this.session = state;
		if ( state.phase !== "world" ) this.pacer.clear();
		if ( state.phase !== this.lastPhase ) {
			this.entryHold.phase( this.lastPhase, state.phase );
			if ( [ "disconnected", "reconnecting", "failed" ].includes( state.phase ) ) {
				this.note( "connection", `Connection ${state.phase}${state.error ? `: ${state.error}` : ""}` );
			}
			this.lastPhase = state.phase;
		}
	}

	applyGameplay( next: GameplayState, delta: boolean ) {
		const previous = this.gameplay;
		this.gameplay = mergeGameplaySnapshots( previous, next, delta );
		this.detectGameplayEvents( previous, this.gameplay );
	}

	/*
	================
	travelState

	How many travels (teleports, return scrolls, revivals in town) the
	world has started, and whether the last one has been answered: the
	headless host answers each with world-ready once its world is back.
	================
	*/
	travelState(): { revision: number; settled: boolean; } {
		return {
			revision: this.travelRevision,
			settled: !this.travelAnswerDue && this.travelRevision === this.readyRevision
		};
	}

	// ============================================================================
	// journal

	note( kind: string, words: string ) {
		this.journal.push( { seq: ++this.eventSeq, at: Date.now(), kind, text: words } );
		if ( this.journal.length > JOURNAL_LIMIT ) {
			const kept = trimJournal( this.journal );
			this.journal.splice( 0, this.journal.length, ...kept );
		}
	}

	eventsSince( seq: number ): AiEvent[] {
		return this.journal.filter( event => event.seq > seq );
	}

	lastEventSeq(): number {
		return this.eventSeq;
	}

	// ============================================================================
	// waiting

	/*
	================
	waitFor

	Resolves with the predicate's first truthy answer, checked after every
	worker message, or rejects with label after timeoutMs.
	================
	*/
	waitFor<T>( predicate: () => T | undefined | null | false, timeoutMs: number, label: string ): Promise<T> {
		return new Promise( ( resolve, reject ) => {
			const check = () => {
				let value: T | undefined | null | false;
				try {
					value = predicate();
				} catch ( error ) {
					done();
					reject( error );
					return;
				}
				if ( value ) {
					done();
					resolve( value );
				}
			};
			const timer = setTimeout( () => {
				done();
				reject( new Error( `Timed out waiting for ${label}` ) );
			}, timeoutMs );
			const done = () => {
				clearTimeout( timer );
				this.waiters.delete( check );
			};
			this.waiters.add( check );
			check();
		} );
	}

	/*
	================
	sleepUntil

	Resolves when the predicate holds or the time runs out, whichever is
	first; never rejects.
	================
	*/
	async sleepUntil( predicate: () => boolean, timeoutMs: number ): Promise<boolean> {
		try {
			await this.waitFor( () => predicate() || undefined, timeoutMs, "condition" );
			return true;
		} catch {
			return false;
		}
	}

	failureText(): string | undefined {
		const s = this.session;
		if ( !s ) return undefined;
		if ( s.phase === "failed" || s.error ) return s.error ?? s.code ?? s.phase;
		return undefined;
	}

	// ============================================================================
	// title: servers, login, roster, character creation, entry

	async signIn( budgetMs = SIGN_IN_LIST_MS + SIGN_IN_LOGIN_MS ): Promise<readonly CharacterRecord[]> {
		const apiBase = `${this.config.origin.replace( /\/$/, "" )}/api`;
		const until = Date.now() + budgetMs;
		this.sessionCommand( { kind: "servers", apiBase } );
		const servers = await this.waitFor(
			() => this.session?.servers?.length ? this.session.servers : this.failIfFailed(),
			Math.max( 1000, Math.min( SIGN_IN_LIST_MS, until - Date.now() ) ),
			"the server list"
		);
		const server = pickServer( servers, this.config.serverId );
		this.sessionCommand( {
			kind: "login",
			apiBase,
			id: this.config.account,
			password: this.config.password,
			serverId: server.id
		} );
		await this.waitFor(
			() => this.session?.phase === "character-select" || this.failIfFailed(),
			Math.max( 1000, Math.min( SIGN_IN_LOGIN_MS, until - Date.now() ) ),
			"sign-in"
		);
		return this.roster();
	}

	async roster(): Promise<readonly CharacterRecord[]> {
		const before = this.session?.revision ?? 0;
		this.sessionCommand( { kind: "roster" } );
		return this.waitFor(
			() => (this.session?.characters && (this.session.revision ?? 0) > before ?
				this.session.characters :
				this.failIfFailed()),
			20000,
			"the character list"
		);
	}

	async createCharacter( draft: CharacterDraft ): Promise<void> {
		const operationId = Date.now() % 1000000;
		this.sessionCommand( { kind: "create-character", operationId, draft } );
		const result = await this.waitFor(
			() => {
				const op = this.session?.characterOperation;
				return op && op.operationId === operationId && op.status !== "pending" ? op : undefined;
			},
			20000,
			"character creation"
		);
		if ( result.status !== "succeeded" ) {
			if ( result.nativeErrorCode === NAME_REFUSED_CODE ) {
				throw new Error(
					`The server refused the name "${draft.characterName}": it contains a reserved or filtered word (such as GM or Helper), a character outside A-Z, 0-9 and _, or it is taken. Pick another name.`
				);
			}
			throw new Error(
				`Character creation refused${
					result.nativeErrorCode !== undefined ? ` (native code ${result.nativeErrorCode})` : ""
				}${result.error ? `: ${result.error}` : ""}`
			);
		}
	}

	/*
	================
	fileBugReport

	Files a report through the session's own lane: the worker posts it to
	the Agent with the session token, as the browser's report button does
	(session.ts fileBugReport). Resolves with the Agent's answer.
	================
	*/
	fileBugReport( parts: { description: string; meta: string; diagnostics?: Blob; } ): Promise<BugReportResult> {
		const operationId = Date.now() % 1000000;
		this.sessionCommand( { kind: "bug-report", operationId, ...parts } );
		return this.waitFor(
			() => {
				const result = this.session?.bugReportResult;
				return result && result.operationId === operationId ? result : undefined;
			},
			BUG_REPORT_WAIT_MS,
			"the bug report"
		);
	}

	/*
	================
	aiShared

	Port-only (SRO_AI_SHARED): one call on the AI players' shared board,
	through the session, which posts it with the control key it signed in
	with (session.ts postAiShared). Resolves with the Agent's answer.
	================
	*/
	aiShared( entry: {
		spot?: Readonly<Record<string, number | string>>;
		seat?: Readonly<Record<string, number>>;
		caravans?: boolean;
	} ): Promise<AiSharedResult> {
		const operationId = Date.now() % 1000000;
		this.sessionCommand( { kind: "ai-shared", operationId, ...entry } );
		return this.waitFor(
			() => {
				const result = this.session?.aiSharedResult;
				return result && result.operationId === operationId ? result : undefined;
			},
			AI_SHARED_WAIT_MS,
			"the shared board"
		);
	}

	/*
	================
	characterKeys

	One request about a character's keys, under this sign-in's account
	session, as the Character keys panel sends it (session.ts manageKeys).
	Only on the character screen: the answer never carries an error, its
	code says why not.
	================
	*/
	characterKeys(
		request: Omit<CharacterKeysCommand, "kind" | "operationId">,
		timeoutMs = CHARACTER_KEYS_WAIT_MS
	): Promise<CharacterKeysResult> {
		const operationId = Date.now() % 1000000;
		this.sessionCommand( { kind: "character-keys", operationId, ...request } );
		return this.waitFor(
			() => {
				const result = this.session?.characterKeys;
				return result && result.operationId === operationId ? result : undefined;
			},
			timeoutMs,
			"the character's keys"
		);
	}

	/*
	================
	signInWithKey

	The control key names the character: the sign-in goes straight into the
	world, as its player, or beside the owner when they are playing it.
	================
	*/
	async signInWithKey( budgetMs = SIGN_IN_LIST_MS + SIGN_IN_LOGIN_MS ): Promise<string> {
		const apiBase = `${this.config.origin.replace( /\/$/, "" )}/api`;
		const until = Date.now() + budgetMs;
		this.sessionCommand( { kind: "servers", apiBase } );
		const servers = await this.waitFor(
			() => this.session?.servers?.length ? this.session.servers : this.failIfFailed(),
			Math.max( 1000, Math.min( SIGN_IN_LIST_MS, until - Date.now() ) ),
			"the server list"
		);
		const server = pickServer( servers, this.config.serverId );
		this.enteredAt = Date.now();
		this.sessionCommand( { kind: "key-login", apiBase, key: this.config.key ?? "", serverId: server.id } );
		await this.finishEntry();
		const name = this.session?.character;
		if ( !name ) throw new Error( "The key sign-in named no character" );
		this.note( "connection", `Entered the world as ${name} with its control key` );
		return name;
	}

	async enterWorld( characterName: string ): Promise<void> {
		this.enteredAt = Date.now();
		this.sessionCommand( { kind: "enter-world", character: characterName } );
		await this.finishEntry();
		this.note( "connection", `Entered the world as ${characterName}` );
	}

	private async finishEntry(): Promise<void> {
		await this.waitFor( () => this.session?.phase === "world" || this.failIfFailed(), 90000, "world entry" );
		await this.waitFor(
			() => this.readyRevision >= 0 && this.localGid() ? true : undefined,
			30000,
			"the world to load"
		);
		await this.sleepUntil( () => false, 1500 );
		this.lootArmed = true;
	}

	/*
	================
	leaveWorld

	Logout runs a countdown in the world; a process that exits before it
	ends leaves the character standing there, detached and defenceless,
	until the server's resume grace runs out. Wait for the title phase.
	A control key's session leaves through the game's own exit countdown,
	as a player does: its "logout" has no account to sign out and only
	drops the connection, which left the character detached in the field
	(live, 2026-11-30: KitTest01). An account's logout signs the account
	out at the Agent, which ends its world session.
	================
	*/
	async leaveWorld(): Promise<boolean> {
		this.sessionCommand( this.session?.keySession ? { kind: "exit" } : { kind: "logout" } );
		return this.sleepUntil(
			() => [ "signed-out", "character-select", "disconnected" ].includes( this.session?.phase ?? "" ),
			25000
		);
	}

	dispose() {
		this.stopLocal();
	}

	failIfFailed(): undefined {
		const failure = this.failureText();
		if ( failure && this.session?.phase === "failed" ) throw new Error( failure );
		return undefined;
	}

	// ============================================================================
	// commands

	/*
	================
	command

	One gameplay command, exactly as the UI would issue it. Returns the
	input sequence the worker acknowledges it under.
	================
	*/
	command( command: GameplayCommand ): number {
		if ( this.heldByPlayer ) {
			throw new Error(
				"The owner has taken the controls in their game window; the AI waits until they hand them back."
			);
		}
		const held = this.session?.phase === "entering-world" && this.entryHold.holds();
		if ( !held && !this.inWorld() ) throw new Error( "Not in the world. Call sro_connect first." );
		const inputSeq = ++this.inputSeq;
		if ( command.kind === "item-use" ) this.usedSlot = command.slot;
		const send = () =>
			this.pacer.run( () => {
				if ( this.inWorld() ) this.sessionCommand( { kind: "gameplay", command, inputSeq } );
			} );
		if ( held ) this.entryHold.add( send );
		else send();
		return inputSeq;
	}

	// ============================================================================
	// readers

	inWorld(): boolean {
		return this.session?.phase === "world";
	}

	/*
	================
	berserkGauge

	The Berserk (Hwan) gauge: kills fill it to BERSERK_FULL, and a full
	gauge can be fired ({ kind: "berserk" }).
	================
	*/
	berserkGauge(): number {
		return this.berserk;
	}

	localGid(): number {
		return this.gameplay?.localGid ?? 0;
	}

	localEntity(): EntityState | undefined {
		return this.entities.get( this.localGid() );
	}

	/*
	================
	isDead

	The local body state (appearanceState[0] == 2) or an empty HP bar.
	================
	*/
	isDead(): boolean {
		const me = this.localEntity(), v = this.localVitals();
		return me?.appearanceState?.[0] === 2 || v?.deathState === true || (v?.hp === 0 && !!v.maxHp);
	}

	localVitals() {
		const gid = this.localGid();
		return this.gameplay?.vitals?.find( v => v.gid === gid );
	}

	/*
	================
	localPosition

	The mover's own pose while walking, else the entity's last state.
	================
	*/
	localPosition(): { point: WorldPoint; regionId: number; height: number; wire: WirePose; } | undefined {
		const pose = (this.gameplay as { pose?: { regionId: number; x: number; y: number; z: number; }; } | null)?.pose;
		const source = pose && Number.isFinite( pose.x ) ? pose : this.localEntity();
		if ( !source ) return undefined;
		return {
			point: toWorld( source.regionId, source.x, source.z ),
			regionId: source.regionId,
			height: source.y,
			wire: { regionId: source.regionId, x: source.x, y: source.y, z: source.z, angle: 0 }
		};
	}

	displayName( entity: EntityState ): string {
		if ( entity.kind === "player" || entity.kind === "local-player" ) return entity.name || "?";
		const named = nameForRef( entity.refObjId, entity.name );
		return named.startsWith( "#" ) && entity.name ? entity.name : named;
	}

	/*
	================
	tracked

	Every entity but the player, in world coordinates, with what is known
	of its health.
	================
	*/
	tracked(): TrackedEntity[] {
		const own = this.localGid();
		const out: TrackedEntity[] = [];
		for ( const entity of this.entities.values() ) {
			if ( entity.gid === own ) continue;
			const vitals = this.gameplay?.vitals?.find( v => v.gid === entity.gid );
			const hp = this.dead.has( entity.gid ) ? 0 : this.hp.get( entity.gid ) ?? vitals?.hp;
			// A monster's grade multiplies the reference's maximum (a giant's by
			// twenty): unmultiplied, a giant read as 100% through two minutes of
			// fighting (playtest, 2026-11-28).
			const maxHp = (entity.kind === "monster" ? monsterMaximumHp( entity ) : undefined) ??
				entity.maxHp ?? vitals?.maxHp;
			out.push( {
				gid: entity.gid,
				kind: entity.kind,
				name: this.displayName( entity ),
				codename: codenameForRef( entity.refObjId ),
				search: searchKey( this.displayName( entity ), codenameForRef( entity.refObjId ) ),
				level: entity.level,
				hp,
				// The reference row's max is the base; a live monster can carry more.
				maxHp: maxHp !== undefined && hp !== undefined ? Math.max( maxHp, hp ) : maxHp,
				rank: entity.kind === "monster" ? monsterRank( entity.rarity ) : undefined,
				pos: toWorld( entity.regionId, entity.x, entity.z ),
				regionId: entity.regionId,
				raw: entity
			} );
		}
		return out;
	}
}

// ============================================================================
// helpers

function pickServer( servers: readonly ServerRecord[], wanted?: string ): ServerRecord {
	const usable = servers.filter( s => s.operating );
	const match = wanted ? servers.find( s => s.id === wanted || s.name === wanted ) : usable[0] ?? servers[0];
	if ( !match ) throw new Error( `No game server${wanted ? ` named ${wanted}` : ""} is listed` );
	return match;
}

/*
================
trimJournal

The newest JOURNAL_LIMIT routine events, the newest KEPT_LIMIT of the
KEPT_KINDS and the lead-up to the newest deaths, in their order.
================
*/
export function trimJournal( journal: readonly AiEvent[] ): AiEvent[] {
	const deaths = journal.filter( e => e.kind === "death" ).slice( -LEAD_DEATHS );
	const leadsUp = ( e: AiEvent ) => deaths.some( d => e.seq < d.seq && d.at - e.at <= DEATH_LEAD_MS );
	const keep: AiEvent[] = [];
	let routine = 0, kept = 0;
	for ( let i = journal.length - 1; i >= 0; i-- ) {
		const event = journal[i]!;
		const wanted = KEPT_KINDS.has( event.kind ) ?
			kept++ < KEPT_LIMIT :
			routine++ < JOURNAL_LIMIT || leadsUp( event );
		if ( wanted ) keep.push( event );
	}
	return keep.reverse();
}
