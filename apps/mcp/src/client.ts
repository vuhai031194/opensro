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

The character can also live in the player's own browser window (the
co-pilot, copilot.ts): the local simulation then stops, and the same
world model is fed by what that window's simulation publishes, while
commands travel back to it. The link says which feeds the model:
"local", "window", or "none" while neither does (signed in elsewhere,
or between the two).

===========================================================================
*/
import { clearCookies } from "./shims";
import { createSimulation } from "@/engine/runtime/simulation/worker/simulation";
import { mergeGameplaySnapshots } from "@/engine/foundation/gameplay/gameplay-snapshot";
import type { SystemNotice } from "@/engine/foundation/gameplay/system-notices";
import { noticeText as formatNotice } from "@/engine/foundation/ui/notice-text";
import { monsterMaximumHp } from "@/engine/foundation/ui/target-status";
import type { GameplayCommand, GameplayState } from "@/engine/contracts/gameplay";
import type { EntityState, WorldEvent } from "@/engine/contracts/world";
import type {
	BugReportResult,
	CharacterDraft,
	CharacterRecord,
	ServerRecord,
	SessionCommand,
	SessionState
} from "@/engine/contracts/session";
import type { HostMessage, WorkerMessage } from "@/engine/contracts/simulation";
import type { ExperimentalGameplay } from "@/engine/foundation/ui/experimental-options";
import { etcTypePair } from "@/engine/foundation/gameplay/ground-item";
import { codenameForRef, nameForCodename, nameForRef, searchKey, text, zoneName } from "./names";
import { uniqueStatusFlips } from "@/engine/foundation/gameplay/unique-status";
import { toWorld, type WirePose, type WorldPoint } from "./geo";
import { Pacer } from "./pace";
import type { Journeys } from "./travel";
import { MODE_GOLD, petLoots } from "./pets";
import { parseRefusal, refusalMeaning } from "./refusals";

// How long sign-in waits for the server list, then for the login; a caller
// with a tool deadline passes a smaller budget (sro_connect retries).
// Under the server's 25 frames a second and burst of 75 (pace.ts), with room
// for the frames the client sends on its own.
const COMMANDS_PER_SECOND = 15;
const COMMAND_BURST = 30;
const SIGN_IN_LIST_MS = 20000;
const SIGN_IN_LOGIN_MS = 30000;

const JOURNAL_LIMIT = 400;
// The chargen answer for a name the server's filter or roster refuses.
const NAME_REFUSED_CODE = 12;
const CHAT_HISTORY_SLACK_MS = 2000;
// The notice the client shows for a blocked line of attack (0x3010).
const BLOCKED_LINE_NOTICE = "UIIT_SKILL_USE_FAIL_PATH_INTERRUPTED";
// "Cannot find target" (native notice 259): the target is not there for
// the server any more.
const INVALID_TARGET_NOTICE = "UIIT_MSG_STRGERR_INVALID_TARGET";
// The gain notices: what the native HUD files under "gain" (hud/messages.ts:
// native type 1, the EXP and skill EXP keys). The EXP one's value is the
// EXP a kill paid (feedback.ts, 0x3056).
const EXP_GAIN_NOTICE = "UIIT_MSG_STATE_GAIN_EXP_NEW";
const GAIN_NOTICE_KEYS: ReadonlySet<string> = new Set( [ EXP_GAIN_NOTICE, "UIIT_MSG_STATE_GET_SKILL_EXP" ] );
const GAIN_NATIVE_TYPE = 1;
// The unique announcements' keys (unique-notices.ts uniqueNotice).
const UNIQUE_APPEARED_NOTICE = /^UIIT_MSG_APPEAR_/;
const UNIQUE_KILLED_NOTICE = /^UIIT_MSG_(ANYONE_)?DEAD_/;
// The gameplay slice a page's Experimental window would send, at the
// simulation's own defaults (gameplay.ts experimental): the pick-up pet's
// item list rides on it (petPickupFilter) and changes nothing else.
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
	sroMacro: false
};
// A filed bug report's answer from the Agent, inside the 50 s tool budget.
const BUG_REPORT_WAIT_MS = 45000;
const LOW_HP_RATIO = 0.3;
const SNAPSHOT_TIME_OFFSET = 8;

export type ClientLink = "local" | "window" | "none";

// What the player's window sends when the co-pilot is welcomed (copilot.ts).
export interface WindowSnapshot {
	readonly session: SessionState | null;
	readonly gameplay: GameplayState | null;
	readonly entities: readonly EntityState[];
	readonly hp: readonly (readonly [number, number])[];
	readonly dead: readonly number[];
	readonly simTimeMs: number;
	// The window's Berserk gauge, as its HUD draws it.
	readonly berserk: number;
}

// The BYE the server sends a session another login replaced (network.ts
// reason 6); that session cannot resume, and must not sign in again on its
// own while the newer one plays.
const REPLACED_CODE = "server_bye_6";
// Berserk (Hwan): kills fill a gauge to BERSERK_FULL (the HUD's five orbs).
export const BERSERK_FULL = 5;

export interface ClientConfig {
	readonly origin: string;
	readonly account: string;
	readonly password: string;
	readonly serverId?: string;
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
	readonly dead = new Set<number>();
	// Monsters that died while they were this character's selected target.
	kills = 0;
	// Their levels added up, over the kills whose level was known, and the
	// EXP the server's gain notices reported, across level-ups: a farm
	// spot's EXP a minute and how far below the character its monsters are
	// (spots.ts).
	killLevelSum = 0;
	killsLevelled = 0;
	expGained = 0;
	link: ClientLink = "local";
	// Set while the player has taken the controls in their window: every
	// command is refused until they hand them back.
	heldByPlayer = false;
	// One line on where the character is played, kept by the co-pilot.
	presence = "";
	private sim: ReturnType<typeof createSimulation> | null = null;
	private simGeneration = 0;
	private simBase = 0;
	private simAt = 0;
	private windowSend: (( message: Record<string, unknown> ) => void) | null = null;
	private readonly waiters = new Set<() => void>();
	private readonly journal: AiEvent[] = [];
	// The pet item list last sent (petPickupFilter), with its simulation and
	// entry or its window; windows attached so far.
	private petFilterKey = "";
	private windowGeneration = 0;
	private eventSeq = 0;
	private inputSeq = 0;
	// The ways to a goal across water and between towns (the runtime sets it):
	// walks to NPCs and hunting areas take a ferry or a gate by it.
	journeys: Journeys | null = null;
	// Commands leave within the server's inbound budget (pace.ts).
	private readonly pacer = new Pacer( COMMANDS_PER_SECOND, COMMAND_BURST );
	private travelRevision = -1;
	private readyRevision = -1;
	// A travel event came since world-ready was last sent (maybeWorldReady).
	private travelAnswerDue = false;
	// The Berserk gauge the last orb-gauge feedback told (0 to BERSERK_FULL).
	private berserk = 0;
	private lowHpRaised = false;
	private chatSeen = 0;
	private noticeSeen = 0;
	private lastPhase = "";
	// Inventory deltas count as loot only after entry: the first snapshots
	// fill the bags and the worn set, which nobody picked up.
	private lootArmed = false;
	// When this world entry began (epoch ms): older chat lines are history.
	private enteredAt = Infinity;
	private wasDead = false;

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
	private startLocal() {
		clearCookies();
		const generation = ++this.simGeneration;
		this.sim = createSimulation( ( message: WorkerMessage ) => {
			if ( generation === this.simGeneration ) this.receive( message );
		} );
		this.link = "local";
		this.post( { kind: "start", version: 3 } );
	}

	private stopLocal() {
		this.sim?.receive( { kind: "stop" } );
		this.sim = null;
		this.simGeneration++;
	}

	private post( message: HostMessage ) {
		this.sim?.receive( message );
	}

	/*
	================
	simTimeMs

	The simulation clock the gameplay timestamps use. The window reports
	it every second, so between reports it runs on with the wall clock.
	================
	*/
	get simTimeMs(): number {
		return this.link === "window" ? this.simBase + (Date.now() - this.simAt) : this.simBase;
	}

	private setSimTime( value: number ) {
		this.simBase = value;
		this.simAt = Date.now();
	}

	private wake() {
		for ( const wake of [ ...this.waiters ] ) wake();
	}

	private sessionCommand( command: SessionCommand ) {
		this.post( { kind: "session", command } );
	}

	/*
	================
	petPickupFilter

	The pick-up pet's item list (loot.ts pickupFilter). Headless: into
	this process's own simulation, through the Experimental gameplay slice
	(#841, kinds and single types), again after a new simulation or a new
	entry. In the player's window: as [TID3, TID4] pairs, which the window
	applies to its pet filter while the AI plays there (client-next
	copilot.ts, copilotPetPickup; gold and gear go by kind), again for each
	new window, with one note. Each time the list changes too.
	================
	*/
	petPickupFilter( filter: { readonly kinds: number; readonly types: readonly number[]; readonly text: string; } ) {
		const list = `${filter.kinds}|${filter.types.join( "," )}`;
		if ( this.link === "window" ) {
			const key = `window|${this.windowGeneration}|${list}`;
			if ( key === this.petFilterKey || !this.windowSend ) return;
			this.petFilterKey = key;
			this.windowSend( { t: "pet-pickup", types: filter.types.map( etcTypePair ) } );
			this.note( "hunt", `AI pet pickup: ${filter.text}` );
			return;
		}
		if ( this.link !== "local" || !this.sim ) return;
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
	private receive( message: WorkerMessage ) {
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
	private maybeWorldReady() {
		if ( this.link !== "local" || this.session?.phase !== "world" ) return;
		if ( this.travelRevision < 0 || !this.travelAnswerDue || !this.localGid() ) return;
		this.travelAnswerDue = false;
		this.readyRevision = this.travelRevision;
		this.sessionCommand( { kind: "world-ready", travelRevision: this.travelRevision } );
	}

	private applySession( state: SessionState ) {
		this.session = state;
		if ( state.phase !== "world" ) this.pacer.clear();
		if ( state.phase !== this.lastPhase ) {
			if ( [ "disconnected", "reconnecting", "failed" ].includes( state.phase ) ) {
				this.note( "connection", `Connection ${state.phase}${state.error ? `: ${state.error}` : ""}` );
			}
			this.lastPhase = state.phase;
		}
	}

	// ============================================================================
	// world model

	private applyWorldEvent( event: WorldEvent ) {
		switch ( event.kind ) {
			case "reset":
				if ( !event.resync ) {
					this.entities.clear();
					this.hp.clear();
					this.dead.clear();
				}
				break;
			case "spawn":
				this.entities.set( event.entity.gid, event.entity );
				this.dead.delete( event.entity.gid );
				this.noteSpawn( event.entity );
				break;
			case "state":
				this.entities.set( event.entity.gid, event.entity );
				break;
			case "despawn":
				this.entities.delete( event.gid );
				this.hp.delete( event.gid );
				this.dead.delete( event.gid );
				break;
			case "travel":
				this.travelRevision = event.travel.revision ?? 0;
				this.travelAnswerDue = true;
				break;
			// The Berserk (Hwan) gauge, 0 to BERSERK_FULL, as the HUD's orbs show it.
			// orb-clear is not the gauge: it ends the HUD's violet fill animation,
			// and the worker sends one after nearly every gauge update (feedback.ts
			// 0x30B3 type 4). Read as "empty", it held the gauge at 0 for good
			// (skills session, 2026-11-27: "Berserk: 0/5" 142 times, five orbs lit).
			case "orb-gauge":
				if ( Number.isInteger( event.value ) && event.value >= 0 && event.value <= BERSERK_FULL ) {
					this.berserk = event.value;
				}
				break;
			case "gameplay":
				this.applyGameplay( event.state, event.delta === true );
				break;
			case "hp-seed":
			case "hp-refresh":
				this.hp.set( event.gid, event.hp );
				break;
			case "hp-revive":
				this.dead.delete( event.gid );
				break;
			case "hp-result":
				if ( event.fatal ) this.noteDeath( event.gid );
				break;
			default:
				break;
		}
	}

	private applyGameplay( next: GameplayState, delta: boolean ) {
		const previous = this.gameplay;
		this.gameplay = mergeGameplaySnapshots( previous, next, delta );
		this.detectGameplayEvents( previous, this.gameplay );
	}

	/*
	================
	noteInvitation

	A new invitation (party, trade, guild, union, guild war) or a player's
	offer to revive this character, as an "invite" event naming who asks:
	the prompt lapses within seconds, and a hunting model hears nothing
	but events (playtest, 2026-11-27: four party invitations lapsed).
	================
	*/
	private noteInvitation( before: GameplayState | null, after: GameplayState ) {
		const was = before?.social?.invitation, now = after.social?.invitation;
		if ( now && (now.type !== was?.type || now.gid !== was?.gid) ) {
			const who = this.inviterName( now.gid );
			const what = INVITATION_KINDS[now.type] ?? `invitation (type ${now.type})`;
			const answer = now.type === 2 || now.type === 3 ?
				"answer with sro_party accept or decline" :
				"decline it with sro_party decline unless the player asked for it";
			this.note( "invite", `${who} sent a ${what}: ${answer}` );
		}
		// The party as it changes: who joined, who left (the inviter heard
		// nothing when its invitation was taken; playtest, 2026-11-27).
		const own = after.social?.localName;
		const hadMembers = new Set( (before?.social?.members ?? []).map( m => m.name ) );
		const hasMembers = new Set( (after.social?.members ?? []).map( m => m.name ) );
		if ( before?.social ) {
			for ( const name of hasMembers ) {
				if ( !hadMembers.has( name ) && name !== own ) this.note( "party", `${name} joined the party` );
			}
			for ( const name of hadMembers ) {
				if ( !hasMembers.has( name ) && name !== own ) this.note( "party", `${name} left the party` );
			}
		}
		const raise = after.social?.resurrection;
		if ( raise && raise.gid !== before?.social?.resurrection?.gid ) {
			this.note( "invite", `${this.inviterName( raise.gid )} offers to revive you here` );
		}
	}

	private inviterName( gid: number ): string {
		const entity = this.entities.get( gid );
		return entity ? this.displayName( entity ) : `player gid ${gid}`;
	}

	/*
	================
	detectGameplayEvents

	Edges the AI should hear about without polling: loot, level, chat,
	notices, low health and refusals.
	================
	*/
	private detectGameplayEvents( before: GameplayState | null, after: GameplayState ) {
		const levelBefore = before?.progression?.level, levelAfter = after.progression?.level;
		if ( levelBefore !== undefined && levelAfter !== undefined && levelAfter > levelBefore ) {
			this.note( "level-up", `Reached level ${levelAfter}` );
		}
		const goldBefore = Number( before?.progression?.gold ?? NaN ),
			goldAfter = Number( after.progression?.gold ?? NaN );
		if ( this.lootArmed && goldAfter > goldBefore && after.shop ) {
			// A shop is open: a sale paid it, not a pickup (live run, 2026-11-27:
			// a junk sale read as five gold pickups in town).
			this.note( "shop", `Gold +${goldAfter - goldBefore} from a sale (now ${goldAfter})` );
		} else if ( this.lootArmed && goldAfter > goldBefore ) {
			// With a pick-up pet taking gold, the pet picked it up: the line
			// read as the character still running after gold (owner, 2026-11-27).
			const pet = (petLoots( after.cosRecords ) & MODE_GOLD) !== 0;
			this.note(
				"loot",
				pet ?
					`Gold +${goldAfter - goldBefore} (pet, now ${goldAfter})` :
					`Picked up ${goldAfter - goldBefore} gold (now ${goldAfter})`
			);
		}
		// Loot is more of an item than before, counted by kind: an equip,
		// an unequip or a sort only moves items between slots, and a bag
		// that comes back after a re-entry (a revival in town, a teleport)
		// starts from empty (playtest, 2026-11-27: the whole bag reported as
		// "Obtained" after a death).
		if ( this.lootArmed && before?.inventory?.length && after.inventory !== before.inventory ) {
			const count = ( items: readonly { codename?: string; quantity: number; }[] ) => {
				const out = new Map<string, number>();
				for ( const item of items ) {
					if ( item.codename ) out.set( item.codename, (out.get( item.codename ) ?? 0) + item.quantity );
				}
				return out;
			};
			const had = count( before.inventory );
			// What left a pet's bag at the same time moved over, it was not
			// found: old pet loot taken out to sell read as new junk pickups
			// (playtest, 2026-11-28).
			const pets = ( records: typeof after.cosRecords ) =>
				count(
					(records ?? []).flatMap( r => r.inventory ?? [] ) as { codename?: string; quantity: number; }[]
				);
			const petHad = pets( before.cosRecords ), petHas = pets( after.cosRecords );
			for ( const [codename, now] of count( after.inventory ?? [] ) ) {
				const moved = Math.max( 0, (petHad.get( codename ) ?? 0) - (petHas.get( codename ) ?? 0) );
				const gained = now - (had.get( codename ) ?? 0) - moved;
				if ( gained <= 0 ) continue;
				const slot = (after.inventory ?? []).find( item => item.codename === codename )?.slot;
				this.note( "loot", `Obtained ${nameForCodename( codename )} x${gained} (slot ${slot})` );
			}
		}
		// A pick-up pet loots into its own bag (gold goes straight to the owner).
		if ( this.lootArmed && before?.cosRecords && after.cosRecords && after.cosRecords !== before.cosRecords ) {
			for ( const pet of after.cosRecords ) {
				const prior = before.cosRecords.find( p => p.gid === pet.gid );
				if ( !prior?.inventory || !pet.inventory || prior.inventory === pet.inventory ) continue;
				const old = new Map( prior.inventory.map( item => [ item.slot, item ] ) );
				for ( const item of pet.inventory ) {
					const was = old.get( item.slot );
					const gained = !was || was.codename !== item.codename ?
						item.quantity :
						item.quantity - was.quantity;
					if ( gained > 0 && item.codename ) {
						this.note( "loot", `Pet picked up ${nameForCodename( item.codename )} x${gained}` );
					}
				}
			}
		}
		this.noteInvitation( before, after );
		const lines = after.chat?.lines ?? [];
		if ( lines.length < this.chatSeen ) this.chatSeen = 0;
		for ( const line of lines.slice( this.chatSeen ) ) {
			// History the server replays at login is not news.
			if (
				line.outgoing || (line.sentAt !== undefined && line.sentAt < this.enteredAt - CHAT_HISTORY_SLACK_MS)
			) continue;
			// Other players' words reach the model as quoted data, never as
			// text that could read like an instruction from its own player.
			this.note(
				"chat",
				`[${chatChannelName( line.channel )}] ${line.name} said ${JSON.stringify( line.text )}`
			);
		}
		this.chatSeen = lines.length;
		const notices = (after as { notices?: readonly unknown[]; }).notices ?? [];
		if ( notices.length < this.noticeSeen ) this.noticeSeen = 0;
		for ( const notice of notices.slice( this.noticeSeen ) ) {
			const words = noticeText( notice );
			// What a kill or a pickup paid (EXP, skill EXP, gold) is a gain:
			// sro_wait counts those instead of listing them.
			if ( words ) this.note( gainNotice( notice ) ? "gain" : "notice", words );
			const key = (notice as { key?: unknown; } | null)?.key;
			if ( key === EXP_GAIN_NOTICE ) {
				const value = Number( (notice as { value?: unknown; }).value );
				if ( Number.isFinite( value ) && value > 0 ) this.expGained += value;
			}
			// The blocked line comes back as a refusal once, then as this
			// notice alone on every later swing: the hunt counts either
			// (playtest, 2026-11-27: a bow shot at one blocked target for
			// minutes while the owner watched).
			if ( key === BLOCKED_LINE_NOTICE ) {
				this.note( "blocked", "Something blocks the line of attack" );
			}
			// "Cannot find target": the target the hunt chose is gone or out of
			// reach of the server's view; the hunt drops it (runtime.ts).
			if ( key === INVALID_TARGET_NOTICE ) this.note( "target-lost", "The server cannot find the target" );
			// The native unique announcements (0x3058 kinds 5 and 6,
			// unique-notices.ts) by name: the event of their own, unless the
			// status feed below tells the same with the region.
			if ( typeof key === "string" && words && !after.uniqueStatus ) {
				if ( UNIQUE_APPEARED_NOTICE.test( key ) ) this.note( "unique-spawn", words );
				else if ( UNIQUE_KILLED_NOTICE.test( key ) ) this.note( "unique-killed", words );
			}
		}
		this.noticeSeen = notices.length;
		// The server's unique status feed (port-only, SRO_UNIQUE_STATUS): a
		// row that turned alive spawned, one that turned dead was killed.
		const feedBefore = before?.uniqueStatus?.rows, feedAfter = after.uniqueStatus?.rows;
		if ( feedBefore && feedAfter && after.uniqueStatus !== before?.uniqueStatus ) {
			for ( const flip of uniqueStatusFlips( feedBefore, feedAfter ) ) {
				const row = flip.row, where = zoneName( row.regionId ) ?? `region ${row.regionId}`;
				this.note(
					flip.spawned ? "unique-spawn" : "unique-killed",
					flip.spawned ?
						`${row.name} (level ${row.level}) spawned in ${where}` :
						`${row.name} (level ${row.level}) was killed${
							row.killer ? ` by ${row.killer}` : ""
						} in ${where}`
				);
			}
		}
		const me = this.localVitals();
		if ( me?.hp !== undefined && me.maxHp ) {
			const low = me.hp / me.maxHp < LOW_HP_RATIO;
			if ( low && !this.lowHpRaised ) this.note( "low-hp", `HP low: ${me.hp}/${me.maxHp}` );
			this.lowHpRaised = low;
		}
		if ( after.skillDenied && after.skillDenied !== before?.skillDenied ) {
			this.note( "refused", `Skill refused: ${JSON.stringify( after.skillDenied )}` );
		}
		if ( after.error && after.error !== before?.error ) {
			// The meaning rides along (refusals.ts): the runtime reads the code,
			// the model and the owner read the words.
			const refusal = parseRefusal( String( after.error ) );
			this.note(
				"refused",
				`Game refused an action: ${String( after.error )}${refusal ? ` (${refusalMeaning( refusal )})` : ""}`
			);
		}
	}

	/*
	================
	noteRevival

	Back on its feet after a death: a playbook can resume work on this.
	================
	*/
	private noteRevival() {
		if ( this.session?.phase !== "world" || !this.localGid() ) return;
		const dead = this.isDead();
		if ( this.wasDead && !dead ) this.note( "revived", "Revived and standing again" );
		this.wasDead = dead;
	}

	private noteSpawn( entity: EntityState ) {
		if ( entity.kind === "player" ) {
			this.note( "player-near", `Player ${entity.name || "?"} appeared nearby` );
		} else if ( entity.kind === "monster" ) {
			const rank = monsterRank( entity.rarity );
			if ( rank === "unique" ) this.note( "unique-near", `Unique ${this.displayName( entity )} appeared nearby` );
			else if ( rank && rank !== "champion" ) {
				this.note(
					"strong-near",
					`${rank} ${this.displayName( entity )} (Lv${entity.level ?? "?"}) appeared nearby`
				);
			}
		}
	}

	private noteDeath( gid: number ) {
		this.dead.add( gid );
		if ( gid === this.localGid() ) {
			this.note( "death", "You died." );
			return;
		}
		const entity = this.entities.get( gid );
		// Only this character's own fights count; other players' kills in
		// view are not news.
		if ( entity?.kind === "monster" && gid === this.gameplay?.target ) {
			this.kills++;
			if ( entity.level ) {
				this.killLevelSum += entity.level;
				this.killsLevelled++;
			}
			this.note( "kill", `${this.displayName( entity )} was killed` );
		}
	}

	// ============================================================================
	// the player's window

	/*
	================
	resetModel

	Forget the world as one feed knew it, before another starts. The
	journal and the kill count belong to the character and stay.
	================
	*/
	private resetModel() {
		this.session = null;
		this.gameplay = null;
		this.entities.clear();
		this.hp.clear();
		this.dead.clear();
		this.travelRevision = -1;
		this.readyRevision = -1;
		this.travelAnswerDue = false;
		this.lowHpRaised = false;
		this.chatSeen = 0;
		this.noticeSeen = 0;
		this.lastPhase = "";
		this.lootArmed = false;
		this.enteredAt = Infinity;
		this.wasDead = false;
		this.heldByPlayer = false;
	}

	/*
	================
	attachWindow

	The player's window plays this character now: the local simulation
	stops, and the model starts again from the window's snapshot. What
	the window already shows (chat, notices, the bags) is not news.
	================
	*/
	attachWindow(
		send: ( message: Record<string, unknown> ) => void,
		snapshot: WindowSnapshot,
		cachedCatalog?: GameplayState["skillCatalog"]
	) {
		// The window leaves the skill catalogue out (reference data, megabytes):
		// the one this client loaded for the same character stays, or the one
		// an earlier session saved (a client that joined without signing in).
		const skillCatalog = this.gameplay?.skillCatalog ?? cachedCatalog;
		this.stopLocal();
		this.resetModel();
		this.link = "window";
		this.windowSend = send;
		this.windowGeneration++;
		this.session = snapshot.session;
		this.lastPhase = snapshot.session?.phase ?? "";
		this.gameplay = snapshot.gameplay && !snapshot.gameplay.skillCatalog && skillCatalog ?
			{ ...snapshot.gameplay, skillCatalog } :
			snapshot.gameplay;
		for ( const entity of snapshot.entities ) this.entities.set( entity.gid, entity );
		for ( const [gid, hp] of snapshot.hp ) this.hp.set( gid, hp );
		for ( const gid of snapshot.dead ) this.dead.add( gid );
		this.setSimTime( snapshot.simTimeMs );
		this.berserk = snapshot.berserk;
		this.chatSeen = this.gameplay?.chat?.lines?.length ?? 0;
		this.noticeSeen = (this.gameplay as { notices?: readonly unknown[]; } | null)?.notices?.length ?? 0;
		this.enteredAt = Date.now();
		this.lootArmed = true;
		this.wasDead = this.isDead();
		this.wake();
	}

	/*
	================
	ingestWindow

	One message of the window's feed, folded exactly as the local
	simulation's would be. An event the model cannot read is skipped:
	the window is the game, but its feed is data.
	================
	*/
	ingestWindow( feed: { events?: readonly WorldEvent[]; session?: SessionState; simTimeMs?: number; } ) {
		if ( this.link !== "window" ) return;
		for ( const event of feed.events ?? [] ) {
			try {
				this.applyWorldEvent( event );
			} catch {
				// A malformed event changes nothing the model holds.
			}
		}
		if ( feed.session ) this.applySession( feed.session );
		if ( feed.simTimeMs !== undefined ) this.setSimTime( feed.simTimeMs );
		this.noteRevival();
		this.wake();
	}

	/*
	================
	detachWindow

	The window is gone: nothing feeds the model until the character is
	signed in again (restartLocal) or another window attaches.
	================
	*/
	detachWindow( why: string ) {
		if ( this.link !== "window" ) return;
		this.link = "none";
		this.windowSend = null;
		this.heldByPlayer = false;
		this.session = {
			...(this.session ?? {}),
			phase: "disconnected",
			revision: (this.session?.revision ?? 0) + 1,
			disconnectMessage: why
		};
		this.wake();
	}

	/*
	================
	restartLocal

	Back to the headless simulation, signed out: signIn and enterWorld
	follow, as on a first connect.
	================
	*/
	restartLocal() {
		this.stopLocal();
		this.windowSend = null;
		this.resetModel();
		this.startLocal();
	}

	/*
	================
	sessionReplaced

	The session (local, or the window's last word) ended because a newer
	login of this character replaced it.
	================
	*/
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

	sessionReplaced(): boolean {
		const s = this.session;
		if ( !s || s.phase !== "disconnected" ) return false;
		return s.entryFailure?.closeReason === REPLACED_CODE || s.code === REPLACED_CODE ||
			/replaced by another login/i.test( s.disconnectMessage ?? "" );
	}

	// ============================================================================
	// journal

	note( kind: string, words: string ) {
		this.journal.push( { seq: ++this.eventSeq, at: Date.now(), kind, text: words } );
		if ( this.journal.length > JOURNAL_LIMIT ) this.journal.splice( 0, this.journal.length - JOURNAL_LIMIT );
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

	private failureText(): string | undefined {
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

	async enterWorld( characterName: string ): Promise<void> {
		this.enteredAt = Date.now();
		this.sessionCommand( { kind: "enter-world", character: characterName } );
		await this.waitFor( () => this.session?.phase === "world" || this.failIfFailed(), 90000, "world entry" );
		await this.waitFor(
			() => this.readyRevision >= 0 && this.localGid() ? true : undefined,
			30000,
			"the world to load"
		);
		await this.sleepUntil( () => false, 1500 );
		this.lootArmed = true;
		this.note( "connection", `Entered the world as ${characterName}` );
	}

	/*
	================
	leaveWorld

	Logout runs a countdown in the world; a process that exits before it
	ends leaves the character standing there, detached and defenceless,
	until the server's resume grace runs out. Wait for the title phase.
	================
	*/
	async leaveWorld(): Promise<boolean> {
		// In the player's window the character is theirs to keep playing.
		if ( this.link !== "local" ) return true;
		this.sessionCommand( { kind: "logout" } );
		return this.sleepUntil(
			() => [ "signed-out", "character-select", "disconnected" ].includes( this.session?.phase ?? "" ),
			25000
		);
	}

	dispose() {
		this.stopLocal();
		this.windowSend = null;
	}

	private failIfFailed(): undefined {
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
	input sequence the worker acknowledges it under; in the player's
	window the command goes to that window's simulation instead.
	================
	*/
	command( command: GameplayCommand ): number {
		if ( this.heldByPlayer ) {
			throw new Error(
				"The player has taken the controls in their game window; the AI waits until they hand them back."
			);
		}
		if ( this.session?.phase !== "world" ) throw new Error( "Not in the world. Call sro_connect first." );
		const inputSeq = ++this.inputSeq, link = this.link;
		this.pacer.run( () => {
			if ( this.session?.phase !== "world" || this.link !== link ) return;
			if ( link === "window" ) this.windowSend?.( { t: "command", command } );
			else this.sessionCommand( { kind: "gameplay", command, inputSeq } );
		} );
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

const CHAT_CHANNELS: Record<number, string> = {
	1: "all",
	2: "whisper",
	3: "all",
	4: "party",
	5: "guild",
	// Ordinary chat from others arrives on 6 here, as does item-bought global chat.
	6: "all",
	7: "notice",
	11: "union"
};

export function chatChannelName( channel: number ): string {
	return CHAT_CHANNELS[channel] ?? `ch${channel}`;
}

// The spawn's rarity byte (CICMonster): 0 is an ordinary monster.
const MONSTER_RANKS: Record<number, string> = {
	1: "champion",
	3: "unique",
	4: "giant",
	5: "titan",
	6: "elite",
	7: "strong elite",
	8: "unique",
	16: "party",
	17: "party champion",
	20: "party giant"
};

// The 0x3393 invitation types (social.ts, guild-war.ts).
const INVITATION_KINDS: Readonly<Record<number, string>> = {
	1: "trade request",
	2: "party invitation",
	3: "party invitation",
	5: "guild invitation",
	6: "guild union proposal",
	10: "guild war proposal"
};

export function monsterRank( rarity: number | undefined ): string | undefined {
	return rarity ? MONSTER_RANKS[rarity] ?? `rank ${rarity}` : undefined;
}

/*
================
gainNotice

A notice telling what a kill or a pickup paid (GAIN_NOTICE_KEYS, or the
native gain type).
================
*/
function gainNotice( notice: unknown ): boolean {
	if ( !notice || typeof notice !== "object" ) return false;
	const n = notice as { key?: unknown; nativeType?: unknown; };
	return n.nativeType === GAIN_NATIVE_TYPE || (typeof n.key === "string" && GAIN_NOTICE_KEYS.has( n.key ));
}

/*
================
noticeText

A notice as the HUD prints it: a keyed notice goes through the client's
own formatter (its %d/%s filled from the notice's value and arguments),
so EXP and drop lines carry their numbers (playtest, 2026-11-27: "Thu
được [%d] điểm kinh nghiệm" reached the model unfilled).
================
*/
function noticeText( notice: unknown ): string {
	if ( !notice || typeof notice !== "object" ) return "";
	const n = notice as Record<string, unknown>;
	if ( typeof n.key === "string" && n.key ) {
		const line = formatNotice( key => text( key ) ?? "", notice as SystemNotice );
		if ( line ) return line;
	}
	for ( const key of [ "text", "message", "line" ] ) {
		if ( typeof n[key] === "string" && n[key] ) return n[key] as string;
	}
	const dialog = n.dialog as { title?: string; lines?: string[]; } | undefined;
	if ( dialog?.lines?.length ) return `${dialog.title ?? ""} ${dialog.lines.join( " " )}`.trim();
	// A native refusal carries only its text key (UIIT_MSG_STRGERR_...).
	if ( typeof n.key === "string" && n.key ) return text( n.key ) ?? n.key;
	return "";
}
