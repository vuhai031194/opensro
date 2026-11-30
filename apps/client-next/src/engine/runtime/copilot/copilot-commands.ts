/*
===========================================================================

copilot-commands.ts - the gate between the local AI and this window's
gameplay

Port-only, not native (the AI co-pilot, copilot.ts). The AI's commands
arrive as JSON from a process on this machine. Each one is rebuilt here
from the fields its kind needs, each field checked for type and range,
and everything else is dropped, so a command cannot carry more than its
kind allows: no Alt-attack on a player, no global chat line or skin
change riding an item use, no item links.

The switch holds every kind the AI sends when it plays on its own, so a
watched AI plays the same game (owner decision, 2026-11-27: "khi có người
xem thì AI vẫn có thể sử dụng mọi thứ"): the mall, the account storage,
premium commands, alchemy, teleports, jobs, the flag war, leaving a
guild. Kinds the AI never sends stay outside it and never pass: trades,
drops, stalls, GM paths, guild storage and the rest of guild and union
business. Companions pass only the character's own (cosRecords), items
leave a pet but never go into one, and an invitation may be accepted only
when it is a party's. The AI's pet pickup list (copilotPetPickup) is no
command: a bounded list of item types for this window's pet filter while
the AI plays (copilot.ts), never the player's saved settings.

===========================================================================
*/
import type { GameplayCommand, GameplayState } from "@/engine/contracts/gameplay";
import type { AlchemyMode } from "@/engine/contracts/item-process";
import {
	type PremiumCommand,
	REVERSE_RETURN_LAST_DEATH,
	REVERSE_RETURN_LAST_RECALL
} from "@/engine/foundation/gameplay/count-job";
import { JOB_ALIAS_MAX_LENGTH } from "@/engine/foundation/gameplay/job-guild";
import { etcTypeKey } from "@/engine/foundation/gameplay/ground-item";
import {
	STORAGE_GOLD_DEPOSIT,
	STORAGE_GOLD_WITHDRAW,
	STORAGE_MOVE_DEPOSIT,
	STORAGE_MOVE_ROOM,
	STORAGE_MOVE_WITHDRAW
} from "@/engine/foundation/gameplay/storage-room";

// The AI's pet pickup list (copilotPetPickup): at most this many ETC
// item types, each a TID3 (4 bits) and TID4 (5 bits) pair.
const MAX_PICKUP_TYPES = 8;
const MAX_TID3 = 15;
const MAX_TID4 = 31;
// Item slots are a byte on the wire.
const MAX_SLOT = 0xff;
const MAX_ID = 0xffffffff;
const MAX_QUANTITY = 0xffff;
const MAX_CHAT_TEXT = 120;
const MAX_NAME = 16;
const MAX_PICKS = 8;
// The channels the MCP speaks on: all, whisper, party, guild.
const CHAT_CHANNELS: ReadonlySet<number> = new Set( [ 1, 2, 4, 5 ] );
const WHISPER_CHANNEL = 2;
// Party invitations: create (2) and join (3), the kinds that carry party
// options (social.ts); every other invitation may only be declined.
const PARTY_INVITATIONS: ReadonlySet<number> = new Set( [ 2, 3 ] );
const SORT_CONTAINERS: ReadonlySet<string> = new Set( [ "bag", "storage", "cos" ] );
// The account warehouse's move kinds (storage-room.ts): within the room,
// deposit, withdraw, gold out and gold in. The guild warehouse's own wire
// types (0x1D..0x21) are the worker's to derive, never the window's to pass.
const ACCOUNT_STORAGE_MOVES: ReadonlySet<number> = new Set( [
	STORAGE_MOVE_ROOM,
	STORAGE_MOVE_DEPOSIT,
	STORAGE_MOVE_WITHDRAW,
	STORAGE_GOLD_WITHDRAW,
	STORAGE_GOLD_DEPOSIT
] );
const MAX_REGION = 0xffff;
// The Item Mall: any offer this window's own catalogue lists, bought with
// silk (points 0), as the AI buys headless. What silk is spent on is the
// AI's policy (the sro-mall skill: no enhancement goods or cosmetics
// unless the player asked).
const MAX_MALL_QUANTITY = 50;
const MAX_MALL_FIELD = 0xffff;
// The pick-up (grab) pet's COS band (cosRecords band). The AI takes items
// out of its bag and sells from it at an open shop, as the player's pet
// window does: the gear it picked up is worn, its potions and arrows used,
// its junk sold.
const PICKUP_PET_BAND = 4;
// The premium package commands (count-job.ts PremiumCommand): the daily
// resurrection in place, the returns and the Berserk charge.
const PREMIUM_COMMANDS: ReadonlySet<PremiumCommand> = new Set<PremiumCommand>( [
	"return",
	"reverse-return",
	"resurrection",
	"hwan-charge"
] );
const ALCHEMY_MODES: ReadonlySet<AlchemyMode> = new Set<AlchemyMode>( [
	"reinforce",
	"attribute",
	"magic",
	"compound",
	"advanced",
	"dissolve"
] );
// The advanced mode's five places are the most a request carries (alchemy.ts).
const MAX_ALCHEMY_SLOTS = 5;
// travel-gate types (travel.ts GateCommand): 1 a ferry or tunnel, 2 a
// teleport link, 5 a reverse return's point.
const GATE_TYPES: ReadonlySet<number> = new Set( [ 1, 2, 5 ] );
// job-alias modes: 0 checks a name, 1 takes it (tools-job.ts).
const ALIAS_MODES: ReadonlySet<number> = new Set( [ 0, 1 ] );
const MAX_GOLD = Number.MAX_SAFE_INTEGER;

function int( value: unknown, min: number, max: number ): number | undefined {
	return typeof value === "number" && Number.isInteger( value ) && value >= min && value <= max ? value : undefined;
}

function text( value: unknown, max: number ): string | undefined {
	return typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
}

function pickupPet( gameplay: GameplayState | null, gid: number ): boolean {
	return gameplay?.cosRecords?.some( r => r.gid === gid && r.band === PICKUP_PET_BAND ) === true;
}

// One of this character's own companions (a pet, a job transport).
function ownCos( gameplay: GameplayState | null, gid: number ): boolean {
	return gameplay?.cosRecords?.some( r => r.gid === gid ) === true;
}

function finite( value: unknown ): value is number {
	return typeof value === "number" && Number.isFinite( value );
}

/*
================
copilotCommand

The command rebuilt from what its kind allows, or null when the kind is
not the AI's or a field is missing or out of range. gameplay is this
window's own state (for the invitation being answered).
================
*/
export function copilotCommand( raw: Record<string, unknown>, gameplay: GameplayState | null ): GameplayCommand | null {
	const gid = int( raw.gid, 1, MAX_ID );
	const built = rebuild( raw, gid, gameplay );
	return built as GameplayCommand | null;
}

/*
================
mallBuy

A mall purchase rebuilt field by field, passed only for an offer this
window's catalogue lists at that exact place; null for anything else.
================
*/
/*
================
copilotPetPickup

The AI's pet pickup list (owner, 2026-11-27: the pet takes gold, gear,
herbs, elixirs and the bow's arrows only, in this window too): 1 to
MAX_PICKUP_TYPES ETC types as [TID3, TID4] pairs, rebuilt as type keys
(ground-item etcTypeKey). Anything else in it refuses the whole list.
================
*/
export function copilotPetPickup( value: unknown ): readonly number[] | null {
	if ( !Array.isArray( value ) || !value.length || value.length > MAX_PICKUP_TYPES ) return null;
	const out: number[] = [];
	for ( const pair of value ) {
		if ( !Array.isArray( pair ) || pair.length !== 2 ) return null;
		const tid3 = int( pair[0], 1, MAX_TID3 ), tid4 = int( pair[1], 1, MAX_TID4 );
		if ( tid3 === undefined || tid4 === undefined ) return null;
		out.push( etcTypeKey( tid3, tid4 ) );
	}
	return out;
}

function mallBuy( value: unknown, gameplay: GameplayState | null ): object | null {
	if ( !value || typeof value !== "object" ) return null;
	const r = value as Record<string, unknown>;
	const group = int( r.group, 0, MAX_MALL_FIELD ),
		shop = int( r.shop, 0, MAX_MALL_FIELD ),
		tab = int( r.tab, 0, MAX_MALL_FIELD ),
		slot = int( r.slot, 0, MAX_MALL_FIELD ),
		quantity = int( r.quantity, 1, MAX_MALL_QUANTITY ),
		packageId = int( r.packageId, 1, MAX_ID );
	if (
		group === undefined || shop === undefined || tab === undefined || slot === undefined ||
		quantity === undefined || packageId === undefined || r.points !== 0
	) return null;
	const offer = gameplay?.itemMall?.offers.find( o =>
		o.packageId === packageId && o.group === group && o.shop === shop && o.tab === tab && o.slot === slot
	);
	if ( !offer ) return null;
	return { kind: "mall-buy", request: { group, shop, tab, slot, quantity, points: 0, packageId } };
}

/*
================
accountStorageOpen

The window's open warehouse is the account's own, not the guild's. A
storage move or sort goes to whichever room is open (gameplay.ts), and
the guild warehouse stays the guild's: the player may have opened it
in their own window.
================
*/
function accountStorageOpen( gameplay: GameplayState | null ): boolean {
	const room = gameplay?.storage;
	return !!room && room.phase === "open" && room.guild !== true;
}

/*
================
storageMove

An account storage move rebuilt field by field (storage-room.ts
StorageMove: items and gold between the bag and the storage), only of
the account kinds (ACCOUNT_STORAGE_MOVES) and only while the open room
is the account's (accountStorageOpen).
================
*/
function storageMove( value: unknown, gameplay: GameplayState | null ): object | null {
	if ( !value || typeof value !== "object" || !accountStorageOpen( gameplay ) ) return null;
	const r = value as Record<string, unknown>;
	const type = int( r.type, 0, MAX_SLOT ),
		source = int( r.source, 0, MAX_SLOT ),
		destination = int( r.destination, 0, MAX_SLOT ),
		quantity = int( r.quantity, 0, MAX_QUANTITY ),
		gold = int( r.gold, 0, MAX_GOLD );
	if (
		type === undefined || !ACCOUNT_STORAGE_MOVES.has( type ) || source === undefined ||
		destination === undefined || quantity === undefined || gold === undefined
	) return null;
	return { kind: "storage-move", move: { type, source, destination, quantity, gold } };
}

/*
================
alchemyStart

A reinforcement (or another alchemy mode) rebuilt: the mode, the bag
places it works on and, for a compound, how many.
================
*/
function alchemyStart( raw: Record<string, unknown> ): object | null {
	const mode = raw.mode as AlchemyMode;
	if ( typeof raw.mode !== "string" || !ALCHEMY_MODES.has( mode ) ) return null;
	if ( !Array.isArray( raw.slots ) || raw.slots.length < 1 || raw.slots.length > MAX_ALCHEMY_SLOTS ) return null;
	const slots = raw.slots.map( s => int( s, 0, MAX_SLOT ) );
	if ( !slots.every( s => s !== undefined ) ) return null;
	if ( raw.quantity === undefined ) return { kind: "alchemy-start", mode, slots };
	const quantity = int( raw.quantity, 1, MAX_ID );
	return quantity === undefined ? null : { kind: "alchemy-start", mode, slots, quantity };
}

function rebuild(
	raw: Record<string, unknown>,
	gid: number | undefined,
	gameplay: GameplayState | null
): object | null {
	const kind = raw.kind;
	switch ( kind ) {
		case "release-target":
		case "select-nearest-monster":
		case "pickup-nearest":
		case "npc-talk":
		case "npc-close":
		case "party-leave":
		case "return-cancel":
		case "gathering-cancel":
		// The Berserk gauge, fired as the player's own key does (the AI
		// fires it into crowds and at ranked monsters; owner, 2026-11-27).
		case "berserk":
		// Loads the mall's catalogue only; the player's mall window opens
		// from its own button.
		case "mall-open":
		case "alchemy-open":
		case "alchemy-close":
		case "flagwar-register":
		case "helper-mark":
			return { kind };
		case "mall-buy":
			return mallBuy( raw.request, gameplay );
		case "storage-move":
			return storageMove( raw.move, gameplay );
		case "alchemy-start":
			return alchemyStart( raw );
		case "premium-command": {
			const command = raw.command as PremiumCommand;
			if ( typeof raw.command !== "string" || !PREMIUM_COMMANDS.has( command ) ) return null;
			if ( raw.choice === undefined ) return { kind, command };
			const choice = int( raw.choice, 0, MAX_SLOT );
			return choice === undefined ? null : { kind, command, choice };
		}
		case "beginner-mark":
			return typeof raw.enabled === "boolean" ? { kind, enabled: raw.enabled } : null;
		case "quest-abandon": {
			const refId = int( raw.refId, 1, MAX_ID );
			return refId === undefined ? null : { kind, refId };
		}
		// At an NPC: the storage keeper, the job guild, the guild manager.
		case "storage-open":
		case "job-withdraw":
			return gid === undefined ? null : { kind, gid };
		case "guild-leave": {
			// The AI sends its target, 0 when none is selected.
			const npc = int( raw.gid, 0, MAX_ID );
			return npc === undefined ? null : { kind, gid: npc };
		}
		case "job-join": {
			const job = int( raw.job, 0, MAX_SLOT );
			return gid === undefined || job === undefined ? null : { kind, gid, job };
		}
		case "job-alias": {
			const mode = int( raw.mode, 0, MAX_SLOT ), alias = text( raw.alias, JOB_ALIAS_MAX_LENGTH );
			if ( gid === undefined || mode === undefined || !ALIAS_MODES.has( mode ) || alias === undefined ) {
				return null;
			}
			return { kind, gid, mode, alias };
		}
		case "travel-gate": {
			const type = int( raw.type, 0, MAX_SLOT ), target = int( raw.target, 0, MAX_ID );
			if ( gid === undefined || type === undefined || !GATE_TYPES.has( type ) || target === undefined ) {
				return null;
			}
			if ( raw.minLevel === undefined ) return { kind, gid, type, target };
			const minLevel = int( raw.minLevel, 0, MAX_SLOT );
			return minLevel === undefined ? null : { kind, gid, type, target, minLevel };
		}
		// The character's own companion only: a job transport's goods
		// bought at a specialty trader, the transport dismissed.
		case "cos-clean":
			return gid === undefined || !ownCos( gameplay, gid ) ? null : { kind, gid };
		case "cos-shop-buy": {
			const tab = int( raw.tab, 0, MAX_SLOT ), slot = int( raw.slot, 0, MAX_SLOT );
			const quantity = int( raw.quantity, 1, MAX_QUANTITY );
			return gid === undefined || tab === undefined || slot === undefined || quantity === undefined ||
					!ownCos( gameplay, gid ) ?
				null :
				{ kind, gid, tab, slot, quantity };
		}
		case "select":
		case "attack":
		case "pickup":
		case "mount":
		case "shop-open":
		// The AI keeps the return point at its farm's town.
		case "recall-appoint":
		case "cos-select":
		case "cos-follow":
		case "cos-attack":
		case "cos-cancel":
			return gid === undefined ? null : { kind, gid };
		case "skill": {
			const skillId = int( raw.skillId, 1, MAX_ID );
			if ( skillId === undefined ) return null;
			return raw.gid === undefined ? { kind, skillId } : gid === undefined ? null : { kind, skillId, gid };
		}
		case "move": {
			const d = raw.destination as Record<string, unknown> | null | undefined;
			if ( !d || typeof d !== "object" ) return null;
			const regionId = int( d.regionId, 0, MAX_REGION );
			if ( regionId === undefined || !finite( d.x ) || !finite( d.y ) || !finite( d.z ) ) return null;
			return { kind, destination: { regionId, x: d.x, y: d.y, z: d.z, angle: finite( d.angle ) ? d.angle : 0 } };
		}
		case "item-use": {
			const slot = int( raw.slot, 0, MAX_SLOT );
			if ( slot === undefined ) return null;
			if ( raw.reverseChoice === undefined ) return { kind, slot };
			// A reverse return scroll to the last recall or death point only.
			const reverseChoice = raw.reverseChoice;
			return reverseChoice === REVERSE_RETURN_LAST_RECALL || reverseChoice === REVERSE_RETURN_LAST_DEATH ?
				{ kind, slot, reverseChoice } :
				null;
		}
		case "stat-increase":
			return raw.stat === "str" || raw.stat === "int" ? { kind, stat: raw.stat } : null;
		case "skill-train":
		case "mastery-train": {
			const id = int( raw.id, 1, MAX_ID );
			return id === undefined ? null : { kind, id };
		}
		case "rebirth":
			return raw.choice === 1 || raw.choice === 2 ? { kind, choice: raw.choice } : null;
		case "npc-choice": {
			const choice = int( raw.choice, 0, MAX_SLOT );
			return choice === undefined ? null : { kind, choice };
		}
		case "shop-buy": {
			const tab = int( raw.tab, 0, MAX_SLOT ), slot = int( raw.slot, 0, MAX_SLOT );
			const quantity = int( raw.quantity, 1, MAX_QUANTITY );
			return tab === undefined || slot === undefined || quantity === undefined ?
				null :
				{ kind, tab, slot, quantity };
		}
		case "shop-sell": {
			const slot = int( raw.slot, 0, MAX_SLOT ), quantity = int( raw.quantity, 1, MAX_QUANTITY );
			return slot === undefined || quantity === undefined ? null : { kind, slot, quantity };
		}
		case "shop-repair": {
			const slot = int( raw.slot, 0, MAX_SLOT );
			return (raw.mode === 1 || raw.mode === 2) && slot !== undefined ? { kind, mode: raw.mode, slot } : null;
		}
		case "chat": {
			const channel = int( raw.channel, 0, MAX_SLOT ), line = text( raw.text, MAX_CHAT_TEXT );
			if ( channel === undefined || !CHAT_CHANNELS.has( channel ) || line === undefined ) return null;
			if ( channel !== WHISPER_CHANNEL ) return { kind, channel, text: line };
			const target = text( raw.target, MAX_NAME );
			return target === undefined ? null : { kind, channel, text: line, target };
		}
		case "party-invite-named": {
			const name = text( raw.name, MAX_NAME ), options = int( raw.options, 0, MAX_SLOT );
			return name === undefined || options === undefined ? null : { kind, name, options };
		}
		case "social-consent": {
			if ( typeof raw.accept !== "boolean" ) return null;
			const type = (gameplay as { social?: { invitation?: { type?: number; } | null; }; } | null)?.social
				?.invitation?.type;
			if ( raw.accept && (type === undefined || !PARTY_INVITATIONS.has( type )) ) return null;
			return { kind, accept: raw.accept };
		}
		case "quest-reward": {
			const refId = int( raw.refId, 1, MAX_ID );
			if ( refId === undefined ) return null;
			if ( raw.picks === undefined ) return { kind, refId };
			if ( !Array.isArray( raw.picks ) || raw.picks.length > MAX_PICKS ) return null;
			const picks = raw.picks.map( pick => int( pick, 1, MAX_ID ) );
			return picks.every( pick => pick !== undefined ) ? { kind, refId, picks } : null;
		}
		case "quickslot-set": {
			const b = raw.binding as Record<string, unknown> | null | undefined;
			if ( !b || typeof b !== "object" ) return null;
			const slot = int( b.slot, 0, MAX_SLOT ),
				type = int( b.kind, 0, MAX_SLOT ),
				payload = int( b.payload, 0, MAX_ID );
			return slot === undefined || type === undefined || payload === undefined ?
				null :
				{ kind, binding: { slot, kind: type, payload } };
		}
		case "quickslot-bind": {
			const slot = int( raw.slot, 0, MAX_SLOT ), skillId = int( raw.skillId, 1, MAX_ID );
			return slot === undefined || skillId === undefined ? null : { kind, slot, skillId };
		}
		case "inventory-move": {
			const source = int( raw.source, 0, MAX_SLOT ), destination = int( raw.destination, 0, MAX_SLOT );
			// Quantity 0 is the double-click activation's whole-item move (the
			// equip the AI's "wear" sends; owner decision, 2026-11-27).
			if ( raw.activation === true && raw.quantity === 0 ) {
				return source === undefined || destination === undefined ?
					null :
					{ kind, source, destination, quantity: 0, activation: true };
			}
			const quantity = int( raw.quantity, 1, MAX_QUANTITY );
			return source === undefined || destination === undefined || quantity === undefined ?
				null :
				{ kind, source, destination, quantity };
		}
		case "cos-transfer": {
			// Out of the pick-up pet's bag only (PICKUP_PET_BAND).
			const source = int( raw.source, 0, MAX_SLOT );
			if ( gid === undefined || source === undefined || raw.toCos !== false || !pickupPet( gameplay, gid ) ) {
				return null;
			}
			if ( raw.destination === undefined ) return { kind, gid, toCos: false, source };
			const destination = int( raw.destination, 0, MAX_SLOT );
			return destination === undefined ? null : { kind, gid, toCos: false, source, destination };
		}
		case "cos-shop-sell": {
			const slot = int( raw.slot, 0, MAX_SLOT ), quantity = int( raw.quantity, 1, MAX_QUANTITY );
			return gid === undefined || slot === undefined || quantity === undefined || !pickupPet( gameplay, gid ) ?
				null :
				{ kind, gid, slot, quantity };
		}
		case "inventory-sort":
			if ( typeof raw.container !== "string" || !SORT_CONTAINERS.has( raw.container ) ) return null;
			// "storage" sorts the open warehouse: the account's only.
			if ( raw.container === "storage" && !accountStorageOpen( gameplay ) ) return null;
			return raw.gid === undefined ?
				{ kind, container: raw.container } :
				gid === undefined ?
				null :
				{ kind, container: raw.container, gid };
		case "avatar-move": {
			const source = int( raw.source, 0, MAX_SLOT ), destination = int( raw.destination, 0, MAX_SLOT );
			return typeof raw.equip !== "boolean" || source === undefined || destination === undefined ?
				null :
				{ kind, equip: raw.equip, source, destination };
		}
		case "cos-behavior": {
			const mode = int( raw.mode, 0, MAX_SLOT );
			return gid === undefined || mode === undefined ? null : { kind, gid, mode };
		}
		case "cos-ride":
			return gid === undefined || typeof raw.mounted !== "boolean" ? null : { kind, gid, mounted: raw.mounted };
		case "effect-cancel": {
			const skillId = int( raw.skillId, 1, MAX_ID ), token = int( raw.token, 0, MAX_ID );
			return skillId === undefined || token === undefined ? null : { kind, skillId, token };
		}
		default:
			return null;
	}
}
