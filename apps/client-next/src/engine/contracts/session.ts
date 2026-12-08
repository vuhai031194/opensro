/*
===========================================================================

session.ts - the title session contract between the worker and the UI

Server rows, character roster records (worn and avatar items as native
(RefItemID, plus) pairs) and the session commands and states.

===========================================================================
*/
export interface CharacterDraft {
	readonly characterName: string;
	readonly modelCodename: string;
	readonly heightIndex: number;
	readonly volumeIndex: number;
	readonly weaponIndex: number;
	readonly protectorIndex: number;
	readonly armorSelected: boolean;
	readonly weaponSelected: boolean;
}
export type CharacterOperationCommand =
	| { readonly kind: "check-name"; readonly operationId: number; readonly characterName: string; }
	| { readonly kind: "create-character"; readonly operationId: number; readonly draft: CharacterDraft; }
	| { readonly kind: "delete-character"; readonly operationId: number; readonly characterName: string; }
	| { readonly kind: "restore-character"; readonly operationId: number; readonly characterName: string; }
	| { readonly kind: "cancel-character-operation"; };
export interface CharacterOperationResult {
	readonly operationId: number;
	readonly kind: "check-name" | "create-character" | "delete-character" | "restore-character";
	readonly status: "pending" | "succeeded" | "failed";
	readonly nativeErrorCode?: number;
	readonly error?: string;
}
export interface LoginCommand {
	readonly kind: "login";
	readonly apiBase: string;
	readonly id: string;
	readonly password: string;
	readonly serverId: string;
	readonly divisionId?: string;
}
export type WorldExitCommand = { readonly kind: "exit"; };
/** The Agent's answer to one filed bug report (worker/session/http), by operation. */
export interface BugReportResult {
	readonly operationId: number;
	readonly ok: boolean;
	/** The Agent's refusal code (UNAUTHORIZED, RATE_LIMITED, ...), when it refused. */
	readonly code?: string;
	readonly retryAfter?: number;
}
/**
 * Port-only, not native (SRO_AI_SHARED): the Agent's answer to one call on
 * the AI players' shared board, by operation. body is the Agent's JSON as
 * sent; the caller (apps/mcp shared-board.ts) reads it.
 */
export interface AiSharedResult {
	readonly operationId: number;
	readonly ok: boolean;
	readonly status: number;
	readonly code?: string;
	readonly body?: unknown;
}
// Port-only, not native (SRO_CHARACTER_KEYS): a character's control key
// (for the program that plays it) and view code (for watching).
export type CharacterKeyRole = "control" | "view";
/** Signs in with a character key instead of an account. */
export interface KeyLoginCommand {
	readonly kind: "key-login";
	readonly apiBase: string;
	readonly key: string;
	readonly serverId: string;
}
/** The owner managing one of their characters' keys, under their session. */
export interface CharacterKeysCommand {
	readonly kind: "character-keys";
	readonly operationId: number;
	readonly characterName: string;
	readonly action: "status" | "issue" | "revoke" | "options" | "reveal";
	readonly role?: CharacterKeyRole;
	readonly spendSilk?: boolean;
	readonly showPrivateChat?: boolean;
}
export interface CharacterKeysResult {
	readonly operationId: number;
	readonly ok: boolean;
	readonly code?: string;
	readonly characterName?: string;
	readonly controlKey?: boolean;
	readonly viewKey?: boolean;
	readonly spendSilk?: boolean;
	readonly showPrivateChat?: boolean;
	/** How many watch with the view code now; absent where the server counts none. */
	readonly viewers?: number;
	/** The key just issued, or the one the owner asked to see again. */
	readonly key?: string;
}
/** This session's part in a character another session plays or helps. */
export type MirrorRole = "alone" | "shared" | "cooperator" | "viewer";
export interface MirrorState {
	readonly role: MirrorRole;
	/** A co-operator holds the controls: the playing client waits. */
	readonly paused: boolean;
	/** The playing client's own status line. */
	readonly status: string;
	/** Following has not started: nobody plays, or the viewers are full. */
	readonly waiting?: "nobody-playing" | "viewers-full";
}
export type MirrorCommand =
	| { readonly kind: "mirror-pause"; readonly paused: boolean; }
	| { readonly kind: "mirror-status"; readonly text: string; };
export type SessionCommand =
	| KeyLoginCommand
	| CharacterKeysCommand
	| MirrorCommand
	| WorldExitCommand
	| { readonly kind: "chat-blocks"; readonly value: readonly string[]; }
	| {
		readonly kind: "experimental-gameplay";
		readonly value: import("@/engine/foundation/ui/experimental-options").ExperimentalGameplay;
	}
	| {
		readonly kind: "game-options";
		readonly value: import("@/engine/foundation/gameplay/game-options").GameOptions;
	}
	| CharacterOperationCommand
	| {
		readonly kind: "gameplay";
		readonly command: import("./gameplay").GameplayCommand;
		// The main thread's input sequence, stamped by the simulation host
		// (movement-input.ts, #1441a).
		readonly inputSeq?: number;
	}
	| { readonly kind: "enter-world"; readonly character: string; }
	| { readonly kind: "disconnect"; }
	| { readonly kind: "restart"; }
	| { readonly kind: "reconnect"; }
	| { readonly kind: "world-ready"; readonly travelRevision?: number; }
	// A main-thread fault the session reports to the Agent: a non-fatal
	// degradation (an asset cancellation never acknowledged), a refused
	// world entry the player sees as "(S2)", or a terminal asset failure
	// a stream gave up retrying (#2337).
	| {
		readonly kind: "client-report";
		readonly incidentKind: "degraded" | "runtime" | "asset";
		readonly code: string;
		readonly message: string;
		// How long the page was hidden during the entry a report names
		// (entry-visibility.ts), for the world_entry_rejected incident.
		readonly tabHiddenMs?: number;
		// A thrown error's stack, when the reporter caught one (#2559):
		// the message is capped far below a useful stack, so the stack
		// rides its own field (ClientIncident.stack) and is bounded by
		// the session when it files.
		readonly stack?: string;
	}
	| LoginCommand
	// A composed bug report to file with the session's own credential
	// (#4109): the parts ride to the session owner, which posts them as
	// itself, and the answer lands in bugReportResult below.
	| {
		readonly kind: "bug-report";
		readonly operationId: number;
		readonly description: string;
		readonly meta: string;
		readonly diagnostics?: Blob;
		readonly mediaField?: "clip" | "screenshot";
		readonly media?: Blob;
	}
	// Port-only, not native (SRO_AI_SHARED): one call on the AI players'
	// shared board, posted with the control key the session signed in
	// with; spot and seat are the board's entries (agent/aishared), sent
	// as given. The answer lands in aiSharedResult below. caravans also
	// asks for the trade transports a thief in its suit may hunt (the
	// shard's SRO_THIEF_CARAVANS).
	| {
		readonly kind: "ai-shared";
		readonly operationId: number;
		readonly spot?: Readonly<Record<string, number | string>>;
		readonly seat?: Readonly<Record<string, number>>;
		readonly caravans?: boolean;
	}
	| {
		readonly kind: "logout";
	}
	| {
		readonly kind: "servers";
		readonly apiBase: string;
	}
	| {
		readonly kind: "roster";
	};
export type SessionState = Readonly<{
	pingMs?: number | null;
	disconnectMessage?: string;
	incidentID?: string;
	incidentDelivery?: "pending" | "sent" | "failed";
	phase:
		| "signed-out"
		| "listing-servers"
		| "loading-roster"
		| "authenticating"
		| "character-select"
		| "failed"
		| "connecting"
		| "entering-world"
		| "world"
		| "reconnecting"
		| "disconnected";
	revision: number;
	characterOperation?: CharacterOperationResult;
	/** The last filed bug report's answer, matched by operationId. */
	bugReportResult?: BugReportResult;
	/** Port-only (SRO_AI_SHARED): the last shared-board call's answer. */
	aiSharedResult?: AiSharedResult;
	/** Port-only (SRO_CHARACTER_KEYS): sharing a character. */
	mirror?: MirrorState;
	/** Signed in with a character key of this role, not an account. */
	keySession?: CharacterKeyRole;
	/** Why the last key sign-in, or its session, ended. */
	keyError?: string;
	/** The signed-in account's shard takes character keys. */
	keysOffered?: boolean;
	characterKeys?: CharacterKeysResult;
	character?: string;
	restoringWorld?: boolean;
	entityCount?: number;
	crestPrefix?: number;
	nativeServerName?: string;
	// The shard's port-only suit-look rules as the roster published them
	// (SRO_JOB_SUIT_HIDES_ARMOR / SRO_MOONLIT_THIEF_SUIT); absent is native.
	jobSuitHidesArmor?: boolean;
	moonlitThiefSuit?: boolean;
	// A server answered that it speaks another release protocol (426): this
	// page must be refreshed into the newer release.
	releaseOutdated?: boolean;
	marksBase?: string;
	// Static atlas identity, never creature/session data. Loaded by the optional HUD.
	huntingGuide?: import("./hunting-guide").HuntingGuideSource;
	divisionId?: string;
	error?: string;
	// The last world failure's evidence, for the
	// world_entry_rejected incident (#2311 item 4): the world phase
	// that failed (a mid-world drop reports "world"), how much wire
	// arrived on the attempt that failed, the typed refusal the
	// mint answered with when it answered one (#2557: "MAINTENANCE"
	// files apart from real rejections), and closeReason, the failure's
	// code (server_bye_3 when the server's BYE named the end), absent
	// when the failure named none (#2558).
	entryFailure?: {
		readonly stage: string;
		readonly bytesReceived: number;
		readonly framesReceived: number;
		readonly refusal?: string;
		readonly closeReason?: string;
		// The native error code a refused EnterWorld result carried; the
		// character screen shows its message (characterStatus).
		readonly nativeErrorCode?: number;
	};
	// The transport session the world is on (NetworkOwner
	// .transportSessionId): the world_entry_rejected incident joins
	// itself to the transport's session log lines by it (#2558).
	transportSessionId?: string;
	code?: string;
	nativeTitleStatus?: number;
	nativeTitleArgument?: number;
	// The blocked login's two appended strings (#2271): the Agent sends
	// them only with the status 3 argument 1 refusal, after the password
	// verified.
	nativeTitleBlockReason?: string;
	nativeTitleBlockEnd?: string;
	servers?: readonly ServerRecord[];
	characters?: readonly CharacterRecord[];
}>;
export interface SessionOwner {
	isWorldReady(): boolean;
	command( command: SessionCommand, now?: number ): void;
	step( now?: number ): SessionState | null;
	takeWorld(): import("./world").WorldBatch | null;
	// The transport's frame journal since the last take (NetworkOwner.takeJournal).
	takeNetJournal(): Float64Array | null;
	ackWorld( sequence: number ): void;
	dispose(): void;
}
export interface ServerRecord {
	readonly id: string;
	readonly name: string;
	readonly onlinePlayers: number;
	readonly capacity: number;
	readonly nativeServerId: number;
	readonly nativeFarmId: number;
	readonly isTest: boolean;
	readonly operating: boolean;
	// Port-only, not native (#3925): an announced shard the operator has
	// not opened (server SRO_COMING_SOON_SHARDS). Its transportUrl is
	// empty: it can be shown but never entered. Absent is false.
	readonly comingSoon: boolean;
	readonly transportUrl: string;
	// Port-only, not native (SRO_CHARACTER_KEYS): character keys work here.
	readonly characterKeys?: boolean;
}
// One worn or avatar item of a character-list row: native (RefItemID, plus).
export interface CharacterItem {
	readonly refObjId: number;
	readonly plus: number;
}
// The shard's port-only suit-look rules (SRO_JOB_SUIT_HIDES_ARMOR,
// SRO_MOONLIT_THIEF_SUIT); both false is native. The roster and the world
// entry publish the same pair, and a character is dressed by them the
// same way on the select dock as in the world (#4128).
export interface SuitRuleFlags {
	readonly jobSuitHidesArmor: boolean;
	readonly moonlitThiefSuit: boolean;
}
export interface CharacterRecord {
	readonly id: number;
	readonly name: string;
	readonly level: number;
	readonly raceIndex: number;
	readonly gender: number;
	readonly figureIndex: number;
	readonly heightIndex: number;
	readonly volumeIndex: number;
	readonly weaponIndex: number;
	readonly protectorIndex: number;
	readonly armorSelected: boolean;
	readonly weaponSelected: boolean;
	readonly deletePending: boolean;
	readonly deletionBlocker?: "guild-master" | "guild-member" | "academy-guardian" | "academy-student";
	// Port-only (#1689): a queued name change refused at this login, and
	// why. Absent when no rename was queued or the rename applied.
	readonly renameCancelled?: import("@/engine/foundation/gameplay/name-change").RenameCancelledReason;
	readonly maxHp: number;
	readonly maxMp: number;
	readonly bodyShapeByte?: number;
	readonly experiencePercent?: number;
	readonly skillPoints?: number;
	readonly currentHp?: number;
	readonly currentMp?: number;
	readonly deleteReservedAt?: string;
	readonly visualLoadout: Readonly<{
		modelCodename: string;
		// Worn items (slot from the item record) and avatar items.
		items: readonly CharacterItem[];
		avatars: readonly CharacterItem[];
		animationSetName: string;
		heightScale: number;
		volumeScale: number;
	}>;
}
