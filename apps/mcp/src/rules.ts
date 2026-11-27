/*
===========================================================================

rules.ts - playbook rules: "when this holds, do that"

A playbook is how a player customises their AI's reflexes in words: the
model turns "go back for potions when you are down to 3, and stop if a
player shows up" into rules, and the runtime checks them every tick.

Rules are data with a fixed vocabulary, not code: the model cannot run
arbitrary programs inside the game client, every rule can be shown back
to the player, and a bad rule fails validation instead of at 3 a.m.

This module is pure (no game access) so it can be tested on its own;
runtime.ts builds the RuleView each tick and carries out the actions.

===========================================================================
*/

export interface RuleCondition {
	readonly hp_below?: number;
	readonly hp_above?: number;
	readonly mp_below?: number;
	readonly hp_potions_below?: number;
	readonly mp_potions_below?: number;
	readonly item_below?: { readonly name: string; readonly count: number; };
	readonly free_slots_below?: number;
	readonly level_at_least?: number;
	readonly gold_at_least?: number;
	readonly players_within?: number;
	readonly strong_within?: number;
	readonly monsters_at_least?: { readonly count: number; readonly radius: number; };
	readonly dead?: boolean;
	readonly hunting?: boolean;
	readonly event?: string;
}

export type RuleAction =
	| { readonly action: "stop_hunt"; }
	| { readonly action: "resume_hunt"; }
	| { readonly action: "restock"; readonly npc: string; readonly item: string; readonly quantity: number; }
	| { readonly action: "repair"; readonly npc?: string; }
	| { readonly action: "use_item"; readonly name: string; }
	| { readonly action: "cast"; readonly skill: number | string; }
	| { readonly action: "move"; readonly x: number; readonly y: number; }
	| { readonly action: "revive"; readonly where?: "town" | "here"; }
	| { readonly action: "chat"; readonly text: string; }
	| { readonly action: "notify"; readonly text: string; }
	| { readonly action: "berserk"; }
	| { readonly action: "logout"; };

export interface Rule {
	readonly name: string;
	readonly when: RuleCondition;
	readonly do: RuleAction;
	// Seconds before the same rule may fire again (default RULE_COOLDOWN_S).
	readonly cooldown_s?: number;
	readonly enabled?: boolean;
}

export const RULE_COOLDOWN_S = 15;
export const MAX_RULES = 32;

// What a rule can see, built fresh each tick.
export interface NearbyEntity {
	readonly kind: string;
	readonly rank?: string;
	readonly distance: number;
}

export interface RuleView {
	readonly hpPct: number;
	readonly mpPct: number;
	readonly dead: boolean;
	readonly level: number;
	readonly gold: number;
	readonly hpPotions: number;
	readonly mpPotions: number;
	readonly freeSlots: number | undefined;
	readonly hunting: boolean;
	readonly nearby: readonly NearbyEntity[];
	readonly events: ReadonlySet<string>;
	readonly itemCount: ( name: string ) => number;
}

// Ranks that count as "strong" for strong_within.
const STRONG_RANKS = new Set( [ "giant", "unique", "titan", "elite", "strong elite", "party giant" ] );

/*
================
ruleMatches

Every condition present must hold; a rule with no condition never fires
(a typo must not turn into "always").
================
*/
export function ruleMatches( when: RuleCondition, view: RuleView ): boolean {
	const checks: boolean[] = [];
	if ( when.hp_below !== undefined ) checks.push( view.hpPct < when.hp_below );
	if ( when.hp_above !== undefined ) checks.push( view.hpPct > when.hp_above );
	if ( when.mp_below !== undefined ) checks.push( view.mpPct < when.mp_below );
	if ( when.hp_potions_below !== undefined ) checks.push( view.hpPotions < when.hp_potions_below );
	if ( when.mp_potions_below !== undefined ) checks.push( view.mpPotions < when.mp_potions_below );
	if ( when.item_below !== undefined ) checks.push( view.itemCount( when.item_below.name ) < when.item_below.count );
	if ( when.free_slots_below !== undefined ) {
		checks.push( view.freeSlots !== undefined && view.freeSlots < when.free_slots_below );
	}
	if ( when.level_at_least !== undefined ) checks.push( view.level >= when.level_at_least );
	if ( when.gold_at_least !== undefined ) checks.push( view.gold >= when.gold_at_least );
	if ( when.players_within !== undefined ) {
		checks.push( view.nearby.some( e => e.kind === "player" && e.distance <= when.players_within! ) );
	}
	if ( when.strong_within !== undefined ) {
		checks.push(
			view.nearby.some( e =>
				e.kind === "monster" && !!e.rank && STRONG_RANKS.has( e.rank ) && e.distance <= when.strong_within!
			)
		);
	}
	if ( when.monsters_at_least !== undefined ) {
		const { count, radius } = when.monsters_at_least;
		checks.push( view.nearby.filter( e => e.kind === "monster" && e.distance <= radius ).length >= count );
	}
	if ( when.dead !== undefined ) checks.push( view.dead === when.dead );
	if ( when.hunting !== undefined ) checks.push( view.hunting === when.hunting );
	if ( when.event !== undefined ) checks.push( view.events.has( when.event ) );
	return checks.length > 0 && checks.every( Boolean );
}

/*
================
validateRules

Problems with a rule list, as sentences; empty when it is usable.
================
*/
export function validateRules( rules: readonly Rule[] ): string[] {
	const problems: string[] = [];
	if ( rules.length > MAX_RULES ) problems.push( `At most ${MAX_RULES} rules.` );
	const names = new Set<string>();
	for ( const rule of rules ) {
		if ( !rule.name ) problems.push( "Every rule needs a name." );
		if ( names.has( rule.name ) ) problems.push( `Two rules are called "${rule.name}".` );
		names.add( rule.name );
		if ( !Object.keys( rule.when ?? {} ).length ) problems.push( `Rule "${rule.name}" has no condition.` );
		if ( rule.do.action === "chat" && !rule.do.text ) problems.push( `Rule "${rule.name}" chats nothing.` );
		if ( (rule.cooldown_s ?? RULE_COOLDOWN_S) < 3 ) {
			problems.push( `Rule "${rule.name}": cooldown_s must be at least 3.` );
		}
		if ( rule.do.action === "chat" && (rule.cooldown_s ?? RULE_COOLDOWN_S) < 60 ) {
			problems.push( `Rule "${rule.name}": a chat rule needs cooldown_s of at least 60.` );
		}
	}
	return problems;
}

/*
================
describeRule

One line a player can read back.
================
*/
export function describeRule( rule: Rule ): string {
	const when = Object.entries( rule.when ).map( ( [k, v] ) =>
		`${k}=${typeof v === "object" ? JSON.stringify( v ) : v}`
	).join( " and " );
	const { action, ...args } = rule.do;
	const params = Object.keys( args ).length ? ` ${JSON.stringify( args )}` : "";
	return `${rule.enabled === false ? "[off] " : ""}${rule.name}: when ${when} -> ${action}${params} (every ${
		rule.cooldown_s ?? RULE_COOLDOWN_S
	}s at most)`;
}
