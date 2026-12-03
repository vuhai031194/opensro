/*
===========================================================================

refusals.ts - what the server's refusals mean, and the bench

Owner, 2026-11-27: "Server có response trả về các phản hồi báo lỗi hoặc
thông tin nhưng hiện tại đang ko hề bắt được vấn đề để xử lý". The
playtest logs showed the AI repeating refused actions hundreds of times
(266 casts refused for the worn gear, 116 buffs refused because one was
already on). The meanings let the runtime answer each refusal for what
it is; the bench keeps a refused action away until what refused it
changes (the gear, the buffs on, the learned skills) or a while passes;
the ledger counts one action's refusals in a row, so anything else the
server keeps refusing is benched too (REFUSALS_TO_BENCH).

===========================================================================
*/

// Cast refusals (0xB245 [2, code], the server's 0x30xx): the client shows
// native notice 1024 + code for them (native-notice-data.ts: 1027
// NOTLEARN, 1036 OVERLAP, 1037 WRONGWEAPON, 1039 BROKEN_WEAPON, 1040
// PATH_INTERRUPTED, 1041 NONESELECTETARGET...). 0x3003 is also the
// server's "offensive-skill-unavailable" (action/offensiveintent.go).
export const CAST_REFUSALS: Readonly<Record<number, string>> = {
	3: "the skill is not learned or cannot be used now",
	4: "not enough MP",
	5: "still cooling down",
	6: "not a valid target",
	7: "out of range",
	8: "level too low for the skill",
	9: "cannot act in this state",
	12: "a same or stronger effect is already on",
	13: "the worn equipment does not allow this skill",
	14: "no ammunition, or too little for this skill",
	15: "the weapon is broken",
	16: "something blocks the line of attack",
	17: "no target",
	19: "not enough HP"
};

// What the server's item refusals (0xB06D [2, code]) mean, from its own
// table (item/wire/opcodes.go): "Inventory rejected: 18" read as noise to
// the model (playtest, 2026-11-27). 0x05 follows an item whose skill the
// server refused (action/skillitemuse.go: 0x300C plus the item-use
// failure), so it reads as the cast refusal it comes with.
export const INVENTORY_REFUSALS: Readonly<Record<number, string>> = {
	0x02: "invalid request: most often a shop that is no longer open",
	0x03: "the item is already gone",
	0x05: "the item's effect cannot be used now (most often one already on)",
	0x07: "the bag is full",
	0x0e: "that item cannot be worn there",
	0x0f: "not enough gold",
	0x10: "level too low",
	0x12: "the drop still belongs to another player",
	0x16: "made for the other gender",
	0x2f: "made for the other race (Chinese or European)",
	0x30: "not enough STR",
	0x31: "not enough INT",
	0x32: "clothes and armour cannot be worn together: change every body piece first",
	0x35: "not while talking to an NPC or trading",
	0x37: "a broken item cannot be worn",
	0x39: "this item cannot be picked up",
	0x3b: "this shop does not deal in that item",
	0x5b: "the item is still cooling down",
	0x6c: "level too low to use it",
	0x78: "not while in a fight (a mount or pet summons only some seconds after it)",
	0x89: "not while dead",
	0xa4: "the pet is dead or its time has run out (the Grass of Life from the Stable-Keeper revives a dead one)",
	0xa5: "the pet's level is over yours",
	0xa9: "a pet of that kind is already out",
	0xb3: "the pet is full"
};

export type RefusalFamily = "cast" | "inventory";

export interface Refusal {
	readonly family: RefusalFamily;
	readonly code: number;
}

/*
================
parseRefusal

The family and code of a refused event's text ("Cast rejected: 13",
"Inventory rejected: 2"), or undefined for other refusals.
================
*/
export function parseRefusal( text: string ): Refusal | undefined {
	const m = /(Cast|Inventory) rejected: (\d+)/.exec( text );
	if ( !m ) return undefined;
	return { family: m[1] === "Cast" ? "cast" : "inventory", code: Number( m[2] ) };
}

/*
================
refusalMeaning
================
*/
export function refusalMeaning( r: Refusal ): string {
	const table = r.family === "cast" ? CAST_REFUSALS : INVENTORY_REFUSALS;
	return table[r.code] ??
		`refusal ${r.family === "cast" ? "0x30" : ""}${r.code.toString( 16 ).padStart( 2, "0" )} with no known meaning`;
}

// ============================================================================

// Refused this many times in a row with the same code (no other code in
// between, each within REFUSAL_STREAK_MS of the last), an action the
// runtime has no answer for is benched for GENERIC_BENCH_MS.
export const REFUSALS_TO_BENCH = 3;
const REFUSAL_STREAK_MS = 5 * 60000;
export const GENERIC_BENCH_MS = 10 * 60000;

/*
================
RefusalLedger

Refusals in a row per action key ("skill:1234", "item:ITEM_...").
================
*/
export class RefusalLedger {
	private readonly rows = new Map<string, { code: string; count: number; at: number; }>();

	/*
	================
	count

	One more refusal of key with code at now: how many in a row now.
	================
	*/
	count( key: string, code: string, now: number ): number {
		const row = this.rows.get( key );
		const count = row && row.code === code && now - row.at <= REFUSAL_STREAK_MS ? row.count + 1 : 1;
		this.rows.set( key, { code, count, at: now } );
		return count;
	}

	clear( key: string ) {
		this.rows.delete( key );
	}
}

/*
================
Bench

Actions left alone: until a time, and (with a condition) only while the
condition's fingerprint stays what it was when the action was benched,
so a skill refused for the worn gear comes back when the gear changes.
================
*/
export class Bench {
	private readonly rows = new Map<string, { until: number; condition?: string; fingerprint?: string; }>();

	// Lifts every bench whose key starts with prefix.
	forget( prefix: string ) {
		for ( const key of [ ...this.rows.keys() ] ) if ( key.startsWith( prefix ) ) this.rows.delete( key );
	}

	put( key: string, until: number, condition?: { name: string; fingerprint: string; } ) {
		this.rows.set( key, { until, condition: condition?.name, fingerprint: condition?.fingerprint } );
	}

	/*
	================
	benched

	Whether key is benched at now; fingerprints answers a condition's
	current fingerprint. A row that lapsed is dropped.
	================
	*/
	benched( key: string, now: number, fingerprints: ( condition: string ) => string ): boolean {
		const row = this.rows.get( key );
		if ( !row ) return false;
		if ( now >= row.until || (row.condition && fingerprints( row.condition ) !== row.fingerprint) ) {
			this.rows.delete( key );
			return false;
		}
		return true;
	}
}
