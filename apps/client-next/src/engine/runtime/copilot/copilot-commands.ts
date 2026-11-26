/*
===========================================================================

copilot-commands.ts - the gate between the local AI and this window's
gameplay

Port-only, not native (the AI co-pilot, copilot.ts). The AI's commands
arrive as JSON from a process on this machine. Each one is rebuilt here
from the fields its kind needs, each field checked for type and range,
and everything else is dropped, so a command cannot carry more than its
kind allows: no Alt-attack on a player, no global chat line or skin
change riding an item use, no item links. Kinds outside the switch never
pass (trades, drops, the mall, stalls, GM paths, guild and union
business). An invitation may be accepted only when it is a party's.

===========================================================================
*/
import type { GameplayCommand, GameplayState } from "@/engine/contracts/gameplay";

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
const MAX_REGION = 0xffff;

function int( value: unknown, min: number, max: number ): number | undefined {
	return typeof value === "number" && Number.isInteger( value ) && value >= min && value <= max ? value : undefined;
}

function text( value: unknown, max: number ): string | undefined {
	return typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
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
			return { kind };
		case "select":
		case "attack":
		case "pickup":
		case "mount":
		case "shop-open":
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
			return slot === undefined ? null : { kind, slot };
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
			const quantity = int( raw.quantity, 1, MAX_QUANTITY );
			return source === undefined || destination === undefined || quantity === undefined ?
				null :
				{ kind, source, destination, quantity };
		}
		case "inventory-sort":
			if ( typeof raw.container !== "string" || !SORT_CONTAINERS.has( raw.container ) ) return null;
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
