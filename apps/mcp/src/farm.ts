/*
===========================================================================

farm.ts - which monster levels a character should farm

Owner, 2026-11-29: wearing Sun gear of the right degree, a character may
farm monsters 3 to 5 levels above its own; without it, near its level. A
monster above the character pays more (server action/reward.go: the
relative level bonus) on top of its own larger EXP. A scare (an escape, or
potions burning too fast) narrows the higher window for a while; two
scares or two deaths end it until they are old.

===========================================================================
*/
import type { InventoryItem } from "@/engine/contracts/gameplay";

// The level each degree's seal gear is worn from (itemdata, the _RARE rows).
const DEGREE_LEVELS = [ 1, 8, 16, 24, 32, 42, 52, 64, 76, 90, 101 ] as const;
// Weapon (6) and the six armour sockets (0-5): the owner's full set;
// accessories are not asked for.
const SET_SOCKETS = [ 0, 1, 2, 3, 4, 5, 6 ] as const;
// A Seal of Sun row names its degree, then an armour piece's part code.
const SUN_PIECE = /_(\d\d)(?:_([A-Z]{2}))?_C_RARE$/;
// Levels past its degree's own that a part is worn from (itemdata): arms at
// the degree's level, then shoulders, boots, head, legs and the chest. Degree
// 1 is worn from level 1 whatever the part.
const PART_LEVELS: Readonly<Record<string, number>> = { AA: 0, SA: 1, FA: 2, CA: 3, HA: 3, LA: 4, BA: 5 };
// Deaths this close together put a strong character back near its level.
const DEATH_WINDOW_MS = 30 * 60000;
const DEATHS_TOO_MANY = 2;

export interface FarmWindow {
	// Monster levels: level - below .. level + above.
	readonly below: number;
	readonly above: number;
	// The gap above the level an area scores best at.
	readonly sweet: number;
	// Nothing above level + above is farmed, in no case (int-farm.ts).
	readonly capped?: boolean;
	// Capped by the monsters that killed it (field-danger.ts beatenWindow).
	readonly beaten?: boolean;
	// Chosen for a character that levels fast (outgrown.ts fastWindow).
	readonly fast?: boolean;
	// Monsters near the level take too many casts (hard-farm.ts).
	readonly easy?: boolean;
}

export const PLAIN_WINDOW: FarmWindow = { below: 2, above: 2, sweet: 1 };
// Best at + 3: a nest of + 4 ghosts with a giant among them took a set of
// level 37 to 60 HP (play, 2026-11-29).
export const SUN_WINDOW: FarmWindow = { below: -1, above: 5, sweet: 3 };
export const WARY_WINDOW: FarmWindow = { below: 0, above: 3, sweet: 2 };

export function degreeForLevel( level: number ): number {
	let degree = 1;
	for ( let i = 0; i < DEGREE_LEVELS.length; i++ ) if ( level >= DEGREE_LEVELS[i]! ) degree = i + 1;
	return degree;
}

/*
================
sunReady

Whether the weapon and all six armour pieces worn are Seal of Sun, each of
the highest degree its part can be worn at this level (or better): a chest
of the degree below stays right until the new one's own level.
================
*/
export function sunReady( inventory: readonly InventoryItem[], level: number ): boolean {
	return SET_SOCKETS.every( socket => {
		const worn = inventory.find( i => i.slot === socket );
		const sun = SUN_PIECE.exec( worn?.codename ?? "" );
		if ( !sun ) return false;
		// DEGREE_LEVELS[degree] is the next degree's.
		const next = DEGREE_LEVELS[Number( sun[1] )];
		return next === undefined || level < next + (PART_LEVELS[sun[2] ?? ""] ?? 0);
	} );
}

/*
================
farmWindow
================
*/
export function farmWindow(
	inventory: readonly InventoryItem[],
	level: number,
	deaths: readonly number[],
	now: number,
	scares: readonly number[] = []
): FarmWindow {
	const recent = ( times: readonly number[] ) => times.filter( t => now - t < DEATH_WINDOW_MS ).length;
	const frights = recent( scares );
	if ( recent( deaths ) >= DEATHS_TOO_MANY || frights >= DEATHS_TOO_MANY || !sunReady( inventory, level ) ) {
		return PLAIN_WINDOW;
	}
	return frights ? WARY_WINDOW : SUN_WINDOW;
}
