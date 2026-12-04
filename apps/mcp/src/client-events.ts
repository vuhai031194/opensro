/*
===========================================================================

client-events.ts - what the AI hears: world and gameplay changes turned into events

Part of HeadlessClient (client.ts), split by responsibility: each function
runs with the HeadlessClient as its this, and the class binds it by name, so its
state stays in one place.

===========================================================================
*/
import { npcOpen } from "./nav";
import type { SystemNotice } from "@/engine/foundation/gameplay/system-notices";
import { noticeText as formatNotice } from "@/engine/foundation/ui/notice-text";
import type { GameplayState } from "@/engine/contracts/gameplay";
import type { EntityState, WorldEvent } from "@/engine/contracts/world";
import { nameForCodename, text, zoneName } from "./names";
import { uniqueStatusFlips } from "@/engine/foundation/gameplay/unique-status";
import { MODE_GOLD, petLoots } from "./pets";
import { parseRefusal, refusalMeaning } from "./refusals";
import { EXP_GAIN_NOTICE, BERSERK_FULL, chatChannelName, monsterRank } from "./client-shared";
import type { HeadlessClient } from "./client";
import { newestSequence, type NumberedNotice } from "./notices";

const CHAT_HISTORY_SLACK_MS = 2000;
// The notice the client shows for a blocked line of attack (0x3010).
const BLOCKED_LINE_NOTICE = "UIIT_SKILL_USE_FAIL_PATH_INTERRUPTED";
// "Cannot find target" (native notice 259): the target is not there for
// the server any more.
const INVALID_TARGET_NOTICE = "UIIT_MSG_STRGERR_INVALID_TARGET";
// The pick-up pet was refused an item, its bag full (pickup result 0xB4).
const PET_BAG_FULL_NOTICE = "UIIT_MSG_COSPETERR_CANT_PICKITEM1";
const NOTICE_REPEAT_MS = 60000;
const NORMAL_KILLS_KEPT = 60;
const saidNotices = new WeakMap<object, Map<string, number>>();
const GAIN_NOTICE_KEYS: ReadonlySet<string> = new Set( [
	EXP_GAIN_NOTICE,
	"UIIT_MSG_STATE_GET_SKILL_EXP",
	"UIIT_MSG_COSPET_GAIN_EXP"
] );
const GAIN_NATIVE_TYPE = 1;
// The unique announcements' keys (unique-notices.ts uniqueNotice).
const UNIQUE_APPEARED_NOTICE = /^UIIT_MSG_APPEAR_/;
const UNIQUE_KILLED_NOTICE = /^UIIT_MSG_(ANYONE_)?DEAD_/;
const LOW_HP_RATIO = 0.3;

// The 0x3393 invitation types (social.ts, guild-war.ts).
const INVITATION_KINDS: Readonly<Record<number, string>> = {
	1: "trade request",
	2: "party invitation",
	3: "party invitation",
	5: "guild invitation",
	6: "guild union proposal",
	10: "guild war proposal"
};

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
justSaid

Whether these notice words were told within NOTICE_REPEAT_MS. A full pet
bag was refused again at every change of the character's bag, and its line,
every 2 to 6 s, pushed the rest out of the event log (play, 2026-11-30).
================
*/
function justSaid( client: object, words: string, now: number ): boolean {
	const rows = saidNotices.get( client ) ?? new Map<string, number>();
	saidNotices.set( client, rows );
	const at = rows.get( words );
	if ( at !== undefined && now - at < NOTICE_REPEAT_MS ) return true;
	for ( const [line, told] of rows ) {
		if ( now - told >= NOTICE_REPEAT_MS ) rows.delete( line );
	}
	rows.set( words, now );
	return false;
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

// ============================================================================
// world model

export function applyWorldEvent( this: HeadlessClient, event: WorldEvent ) {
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
			this.hitsOn.delete( event.gid );
			this.dead.delete( event.gid );
			this.castsOn?.delete( event.gid );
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
			{
				this.hitsOn.set( event.gid, (this.hitsOn.get( event.gid ) ?? 0) + 1 );
				// The key is cast token:target:stage; a cast's stages are one hit.
				const cast = event.key?.split( ":", 1 )[0];
				if ( cast && this.castsOn ) {
					this.castsOn.set( event.gid, (this.castsOn.get( event.gid ) ?? new Set()).add( cast ) );
				}
				if ( event.fatal ) this.noteDeath( event.gid );
			}
			break;
		default:
			break;
	}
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
export function noteInvitation( this: HeadlessClient, before: GameplayState | null, after: GameplayState ) {
	const was = before?.social?.invitation, now = after.social?.invitation;
	if ( now && (now.type !== was?.type || now.gid !== was?.gid) ) {
		const who = this.inviterName( now.gid );
		const what = INVITATION_KINDS[now.type] ?? `invitation (type ${now.type})`;
		const party = now.type === 2 || now.type === 3;
		// A partner's party invitation is taken at once: it lapses in seconds,
		// and two AIs asked to party never did, each model looking every
		// minute (playtest, 2026-11-30).
		let taken = false;
		if ( party && this.partners?.has( who.toLowerCase() ) ) {
			try {
				this.command( { kind: "social-consent", accept: true } );
				taken = true;
				this.note( "party", `Accepted ${who}'s party invitation (a partner, sro_party allow)` );
			} catch {
				// The player holds the controls: the invitation is theirs.
			}
		}
		if ( !taken ) {
			const answer = party ?
				"answer with sro_party accept or decline" :
				"decline it with sro_party decline unless the player asked for it";
			this.note( "invite", `${who} sent a ${what}: ${answer}` );
		}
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

export function inviterName( this: HeadlessClient, gid: number ): string {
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
export function detectGameplayEvents( this: HeadlessClient, before: GameplayState | null, after: GameplayState ) {
	const levelBefore = before?.progression?.level, levelAfter = after.progression?.level;
	if ( levelBefore !== undefined && levelAfter !== undefined && levelAfter > levelBefore ) {
		this.note( "level-up", `Reached level ${levelAfter}` );
	}
	const goldBefore = Number( before?.progression?.gold ?? NaN ),
		goldAfter = Number( after.progression?.gold ?? NaN );
	if ( this.lootArmed && goldAfter > goldBefore && npcOpen( { gameplay: after } ) ) {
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
	// By sequence (notices.ts): the kept list stops growing at 100. A newer
	// session numbers from the start again.
	const notices = ((after as { notices?: readonly unknown[]; }).notices ?? []) as readonly NumberedNotice[];
	if ( newestSequence( notices ) < this.noticeSeen ) this.noticeSeen = 0;
	for ( const notice of notices.filter( n => n.sequence > this.noticeSeen ) ) {
		const words = noticeText( notice );
		// What a kill or a pickup paid (EXP, skill EXP, gold) is a gain:
		// sro_wait counts those instead of listing them.
		const key = (notice as { key?: unknown; } | null)?.key;
		if ( key === PET_BAG_FULL_NOTICE ) this.petBagRefusedAt = Date.now();
		if ( words && gainNotice( notice ) ) this.note( "gain", words );
		else if ( words && !justSaid( this, words, Date.now() ) ) this.note( "notice", words );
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
	this.noticeSeen = newestSequence( notices );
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
					`${row.name} (level ${row.level}) was killed${row.killer ? ` by ${row.killer}` : ""} in ${where}`
			);
		}
	}
	const me = this.localVitals();
	if ( me?.hp !== undefined && me.maxHp ) {
		const low = me.hp / me.maxHp < LOW_HP_RATIO;
		if ( low && !this.lowHpRaised ) this.note( "low-hp", `HP low: ${me.hp}/${me.maxHp}` );
		this.lowHpRaised = low;
	}
	// A death no fatal hit told (poison, a burn): told from the body, once.
	// One went untold, and the session report counted no death (playtest,
	// 2026-11-30).
	const deadNow = me?.deathState === true || (me?.hp === 0 && !!me.maxHp);
	if ( deadNow ) this.noteDeath( this.localGid() );
	else this.deathTold = false;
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
export function noteRevival( this: HeadlessClient ) {
	if ( this.session?.phase !== "world" || !this.localGid() ) return;
	const dead = this.isDead();
	if ( this.wasDead && !dead ) this.note( "revived", "Revived and standing again" );
	this.wasDead = dead;
}

// A strong monster this many levels under the character is no threat, and
// one sighted is not told again this soon (it leaves and re-enters view).
const OUTGROWN_BY = 6;
const SIGHTING_AGAIN_MS = 5 * 60000;
const sighted = new WeakMap<HeadlessClient, Map<number, number>>();

/*
================
worthTelling

Whether a strong monster's appearance is news: it can still hurt a
character of that level, and it was not told lately. A level-11 archer was
told of the same level-1 giant five times in two minutes (playtest,
2026-11-29).
================
*/
export function worthTelling( c: HeadlessClient, entity: EntityState, level: number, now = Date.now() ): boolean {
	if ( entity.level !== undefined && level - entity.level >= OUTGROWN_BY ) return false;
	const seen = sighted.get( c ) ?? new Map<number, number>();
	sighted.set( c, seen );
	for ( const [gid, at] of seen ) {
		if ( now - at >= SIGHTING_AGAIN_MS ) seen.delete( gid );
	}
	if ( seen.has( entity.gid ) ) return false;
	seen.set( entity.gid, now );
	return true;
}

/*
================
noteSpawn
================
*/
export function noteSpawn( this: HeadlessClient, entity: EntityState ) {
	if ( entity.kind === "player" ) {
		this.note( "player-near", `Player ${entity.name || "?"} appeared nearby` );
	} else if ( entity.kind === "monster" ) {
		const rank = monsterRank( entity.rarity );
		if ( rank === "unique" ) this.note( "unique-near", `Unique ${this.displayName( entity )} appeared nearby` );
		else if (
			rank && rank !== "champion" && worthTelling( this, entity, this.gameplay?.progression?.level ?? 0 )
		) {
			this.note(
				"strong-near",
				`${rank} ${this.displayName( entity )} (Lv${entity.level ?? "?"}) appeared nearby`
			);
		}
	}
}

export function noteDeath( this: HeadlessClient, gid: number ) {
	this.dead.add( gid );
	if ( gid === this.localGid() ) {
		const fell = this.localPosition()?.point;
		if ( !this.deathTold && fell && !fell.dungeon ) this.deathPoint = { point: fell, at: Date.now() };
		if ( !this.deathTold ) this.note( "death", "You died." );
		this.deathTold = true;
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
			const hits = this.castsOn?.get( gid )?.size;
			if ( hits && !monsterRank( entity.rarity ) ) {
				this.normalKills.push( { level: entity.level, hits } );
				this.normalKillCount++;
				if ( this.normalKills.length > NORMAL_KILLS_KEPT ) this.normalKills.shift();
			}
		}
		this.castsOn?.delete( gid );
		this.note( "kill", `${this.displayName( entity )} was killed` );
	}
}
