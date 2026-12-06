/*
===========================================================================

builds.ts - the builds: masteries, stats and what SP buys next

The builds the skills ship, the plan that spends stat points and SP by a
build (planBuild), what the SP waits for and the forecast of the coming
levels. Hunting areas stay in guide.ts, which re-exports this module.

===========================================================================
*/
import type { PressAdmit } from "@/engine/foundation/gameplay/press-admission";
import { BUILD_WEAPONS, needsShield, shieldFits } from "./gear";

// ============================================================================
// builds

export type StatStyle = "str" | "int" | "hybrid";
// A hybrid's stat points, [STR, INT]: [2, 1] is two to STR for one to INT.
export type StatRatio = readonly [number, number];
const EVEN_RATIO: StatRatio = [ 1, 1 ];
// The stat points a level pays, from level 2 on.
const STAT_POINTS_PER_LEVEL = 3;
export type BuildRole = "melee" | "ranged" | "magic" | "support";

export interface BuildDef {
	readonly key: string;
	readonly name: string;
	readonly role: BuildRole;
	// Masteries in priority order: the first is raised first and furthest.
	readonly masteries: readonly number[];
	readonly stats: StatStyle;
	// A hybrid's STR : INT points.
	readonly ratio?: StatRatio;
	readonly weapon: string;
	readonly notes: string;
}

// Mastery ids from skillmasterydata: Chinese 257-276, European 513-518.
export const MASTERY = {
	bicheon: 257,
	heuksal: 258,
	pacheon: 259,
	cold: 273,
	lightning: 274,
	fire: 275,
	force: 276,
	warrior: 513,
	wizard: 514,
	rogue: 515,
	warlock: 516,
	bard: 517,
	cleric: 518
} as const;

/*
The builds the skills ship modules for. Owner decision 2026-11-27: the
first three are Bicheon (melee), Pacheon (ranged) and Force (support);
the others are offered so a player's own choice still has a plan. A
player may also set any two or three masteries and a stat style.
*/
// The Chinese builds follow the community's long-standing builds (elitepvpers
// SRO Guides & Templates, 2009-2010: full STR bow, full STR glaive and
// blader, full INT spear and sword-and-shield nukers), checked against this
// server before use: a Chinese character's mastery total is 300 (progression
// TotalMasteryCapChina) with each mastery capped at the character level, so
// three masteries reach the level together - the community's 100/100/100 on
// higher caps; at this shard's native level cap 90 they all stay at the
// character level (270 of 300).
// Every build has a weapon mastery: the elements' own attacks open late
// (Fire's Flame Wave at mastery 30, Lightning's Shock Lion Shout at 17).
export const BUILDS: readonly BuildDef[] = [
	{
		key: "bicheon",
		name: "Bicheon + Fire + Cold (melee, pure STR)",
		role: "melee",
		masteries: [ MASTERY.bicheon, MASTERY.fire, MASTERY.cold ],
		stats: "str",
		weapon: "sword and shield, or blade",
		notes:
			"Front line. Bicheon: chains from 7, knockdown from 19. Fire: the strongest imbue (5), Fire Shield (8), Flame Body physical damage (12). Cold: Frost Guard defence (8), Snow Shield (20)."
	},
	{
		key: "pacheon",
		name: "Pacheon + Fire + Cold (ranged, pure STR)",
		role: "ranged",
		masteries: [ MASTERY.pacheon, MASTERY.fire, MASTERY.cold ],
		stats: "str",
		weapon: "bow (buy arrows with the potions)",
		notes:
			"The community's full STR bow: Fire imbue and physical damage buff on every arrow, Cold defence and Snow Shield for when monsters reach you."
	},
	{
		// Why Lightning beside Fire (owner, 2026-12-03: "Lightning chỉ nâng lên
		// 12 để lấy chân chạy thôi thì chưa phải hướng build đúng"): an arrow
		// carries the imbue's magical hit at the skill's own percent
		// (action/skillimbue.go), 55-60% of an INT-leaning archer's damage.
		// Fire has the strongest imbue and Flame Body, Lightning's Piercing
		// Force raises that magical part by 10% at 28 and 15% at 48: together
		// 6-8% over Fire + Cold by the server's formula, with evasion and the
		// dash. The bow guides of the 100 cap build the same way (Pacheon 100,
		// Fire 100, Lightning 80, Cold 20). The total of 300 leaves Cold 30.
		key: "pacheon-hybrid",
		name: "Pacheon + Fire + Lightning, Cold to 30 (ranged, STR:INT 1:2)",
		role: "ranged",
		masteries: [ MASTERY.pacheon, MASTERY.fire, MASTERY.lightning, MASTERY.cold ],
		stats: "hybrid",
		ratio: [ 1, 2 ],
		weapon: "bow with high magical attack (buy arrows with the potions)",
		notes:
			"Fire imbue on every arrow, Flame Body; Piercing Force for the imbue's magical damage, Concentration for evasion, Ghost Walk to get away, Thunderbolts on crowds from 30; Cold's guard, passive, Frost Nova and first Snow Shield. Light armour."
	},
	{
		key: "force",
		name: "Force + Cold + Bicheon (support, pure INT)",
		role: "support",
		masteries: [ MASTERY.force, MASTERY.cold, MASTERY.bicheon ],
		stats: "int",
		weapon: "sword and shield (Bicheon skills; the shield keeps a healer alive)",
		notes:
			"Heals, cures and resurrection; Cold adds the imbue, defence buffs and Snow Shield; Bicheon gives attack skills from mastery 5 so the healer can level alone. Best in a party."
	},
	{
		key: "heuksal",
		name: "Heuksal + Fire + Cold (melee, pure STR)",
		role: "melee",
		masteries: [ MASTERY.heuksal, MASTERY.fire, MASTERY.cold ],
		stats: "str",
		weapon: "spear or glaive",
		notes:
			"The community's full STR glaive: Heuksal area spin (7), frontal area (10), stun (14); Fire imbue and damage buff; Cold defence. Lightning in place of Cold trades defence for speed."
	},
	{
		key: "nuker",
		name: "Heuksal + Fire + Cold (magic, pure INT spear nuker)",
		role: "magic",
		masteries: [ MASTERY.heuksal, MASTERY.fire, MASTERY.cold ],
		stats: "int",
		weapon: "spear or glaive",
		notes:
			"The community's most-read INT build: Heuksal attacks and stuns from mastery 5, Fire's imbue (its damage grows with INT) and nukes (Flame Wave from 30, 43, 56, 70, 83; the 96 step lies past this shard's level cap 90), Cold defence and Snow Shield. Variant: Lightning + Cold + Bicheon, the sword-and-shield nuker (Shock Lion Shout from Lightning 17)."
	},
	{
		key: "warrior",
		name: "Warrior + Cleric (European melee, STR)",
		role: "melee",
		masteries: [ MASTERY.warrior, MASTERY.cleric ],
		stats: "str",
		weapon: "two-handed sword, axe, or one-handed sword and shield",
		notes: "European front line that heals itself."
	},
	{
		key: "cleric",
		name: "Cleric + Bard (European support, INT)",
		role: "support",
		masteries: [ MASTERY.cleric, MASTERY.bard ],
		stats: "int",
		weapon: "staff",
		notes: "Party healer and buffer."
	}
];

export function buildByKey( key: string ): BuildDef | undefined {
	const k = key.trim().toLowerCase();
	return BUILDS.find( b => b.key === k );
}

export interface SavedBuild {
	readonly key: string;
	readonly masteries: readonly number[];
	readonly stats: StatStyle;
	// A mastery gap held throughout, in place of the schedule (masteryCap).
	readonly gap?: number;
	// A hybrid's STR : INT points (statSplit); one to one without it.
	readonly ratio?: StatRatio;
	// False: the runtime buys no gear at the shops (runtime-upkeep.ts
	// townOutfit), for a test that takes its armour from drops alone.
	readonly shopGear?: boolean;
}

// What the planner needs to know about a skill row (SkillMetadata subset).
export interface SkillRowView {
	readonly id: number;
	readonly name: string;
	readonly level: number;
	readonly spCost: number;
	readonly trainable: boolean;
	readonly passive?: boolean;
	readonly targetRequired: boolean;
	readonly targetSelf?: boolean;
	// The client's cast gate inputs (skill-catalog.ts): weapon kinds and
	// item pairs such as a shield.
	readonly admit?: PressAdmit;
	// A movement speed buff (skill-catalog.ts speedBuff, the hste/hst2 rows).
	readonly speedBuff?: { readonly active: boolean; };
	// Cast at a point on the ground: a Chinese row of this kind is a dash.
	readonly groundTarget?: boolean;
	readonly masteries: readonly { readonly ID: number; readonly Level: number; }[];
}

export interface PlanState {
	readonly level: number;
	readonly skillPoints: number;
	readonly statPoints: number;
	readonly masteries: readonly { readonly id: number; readonly level: number; }[];
	// false leaves the spare-SP raises out (buildWait); true by default.
	readonly spareRaises?: boolean;
}

// A row's price to open: the mastery raised (0 when open) to a level, for cost SP.
interface Opening {
	readonly id: number;
	readonly to: number;
	readonly cost: number;
}

export type BuildStep =
	| { readonly kind: "stat"; readonly stat: "str" | "int"; readonly points: number; }
	| { readonly kind: "mastery"; readonly id: number; readonly toLevel: number; readonly cost: number; }
	| { readonly kind: "skill"; readonly id: number; readonly cost: number; readonly what: SkillKind; };

export type SkillKind = "attack" | "buff" | "passive";

export function skillKind( row: SkillRowView ): SkillKind {
	if ( row.passive ) return "passive";
	return row.targetRequired && !row.targetSelf ? "attack" : "buff";
}

/*
================
statSplit

How a style spends points: all on one stat, or for a hybrid by its STR :
INT ratio (one to one without it, odd points to STR). spent counts the
points already placed by this rule: the split is of the running total, so
the ratio holds over any number of calls, where rounding each call's three
points alone made one to one read two to one.
================
*/
export function statSplit(
	style: StatStyle,
	points: number,
	spent = 0,
	ratio: StatRatio = EVEN_RATIO
): { str: number; int: number; } {
	if ( points <= 0 ) return { str: 0, int: 0 };
	if ( style === "str" ) return { str: points, int: 0 };
	if ( style === "int" ) return { str: 0, int: points };
	const [toStr, toInt] = ratio[0] + ratio[1] > 0 ? ratio : EVEN_RATIO;
	const strOf = ( total: number ) => Math.ceil( total * toStr / (toStr + toInt) );
	const str = strOf( spent + points ) - strOf( spent );
	return { str, int: points - str };
}

/*
================
statPointsSpent

The points a character of that level has placed, unspent ones left out.
================
*/
export function statPointsSpent( level: number, unspent: number ): number {
	return Math.max( 0, STAT_POINTS_PER_LEVEL * (level - 1) - unspent );
}

/*
================
fightsGiants

Whether giants are fought rather than left: by every saved build (owner,
2026-11-30: giants drop more and pay more EXP and SP; full INT too, no
longer escaping them).
================
*/
export function fightsGiants( build: SavedBuild | undefined ): boolean {
	return build !== undefined;
}

// A build with STR holds out longer against a giant before it kites
// (runtime-escape.ts); full INT keeps the earlier retreat.
export function sturdy( build: SavedBuild | undefined ): boolean {
	return build?.stats === "str" || build?.stats === "hybrid";
}

const KIND_ORDER: Record<SkillKind, number> = { attack: 0, buff: 1, passive: 2 };
// Cold, Lightning and Fire: the masteries with an imbue line (codename GIGONGTA).
const ELEMENT_MASTERIES: ReadonlySet<number> = new Set( [ MASTERY.cold, MASTERY.lightning, MASTERY.fire ] );
// The masteries of a weapon: a STR build attacks with these only (runtime-control.ts attackSkills).
export const WEAPON_MASTERIES: ReadonlySet<number> = new Set( [
	MASTERY.bicheon,
	MASTERY.heuksal,
	MASTERY.pacheon,
	MASTERY.warrior,
	MASTERY.rogue
] );
/*
================
forceSkill

True for a skill a force mastery teaches: a STR build keeps these for their
buffs. The server always sends two mastery slots (skillcatalogue.go), so a
one-mastery skill carries { ID: 0 } in the second: counting that slot as a
force mastery kept every bow skill out of a STR hunt (MoonLight, 2026-12-06).
================
*/
export function forceSkill( masteries: readonly { ID: number; }[] | undefined ): boolean {
	return !!masteries?.some( m => m.ID !== 0 && !WEAPON_MASTERIES.has( m.ID ) );
}
const IMBUE_LINE = /GIGONGTA/;
// A skill line's generation: SKILL_CH_BOW_CRITICAL_A_02 is generation A of
// BOW_CRITICAL; B opens later (mastery 27) and supersedes it. Chain steps
// (SWORD_CHAIN_A_1S_01) and variants (SMASH_C2) keep their letter.
const LINE_GENERATION = /^(SKILL_[A-Z]+_[A-Z]+_[A-Z]+)_([A-Z])\d*(?:_\d+S)?_\d+$/;

/*
================
lineGeneration

The line family and generation letter of a skill codename, or undefined
for a name without one (a passive, a base attack, a test row).
================
*/
export function lineGeneration( codename: string ): { family: string; letter: string; } | undefined {
	const m = LINE_GENERATION.exec( codename );
	return m ? { family: m[1], letter: m[2] } : undefined;
}

/*
================
buildWeapons

The weapon kinds a build fights with: those of its key, or for a custom
build those of the catalogue build led by the same mastery (a custom bow
build learned Fire Shield, which a bow never casts; play, 2026-11-28).
================
*/
export function buildWeapons( build: SavedBuild ): readonly number[] | undefined {
	const lead = BUILDS.find( b => b.masteries[0] === build.masteries[0] );
	return BUILD_WEAPONS[build.key] ?? BUILD_WEAPONS[lead?.key ?? ""];
}

/*
================
dashLine
================
*/
// The first Ghost Walk row: a full-INT Chinese build without Lightning takes
// it to get away from a monster that is winning (owner, 2026-11-29:
// freeze it, dash off, recover, fight again).
export function dashLine( build: SavedBuild, row: SkillRowView ): boolean {
	if ( !row.groundTarget || row.level !== 1 || !row.trainable || !takesDash( build ) ) return false;
	const needs = row.masteries.filter( m => m.ID );
	return needs.length > 0 && needs.every( m => m.ID === MASTERY.lightning && m.Level <= DASH_LIGHTNING_LEVEL );
}

/*
================
takesDash
================
*/
function takesDash( build: SavedBuild ): boolean {
	return build.stats === "int" && !build.masteries.includes( MASTERY.lightning ) && !!build.masteries.length &&
		build.masteries.every( id => CHINESE_MASTERIES.has( id ) );
}

/*
================
masteryLimit

The highest level a mastery of the build may ever reach: with a fourth one,
or the dash's Lightning, the build's last mastery stops short of the level
cap so the others reach it within the total of 300 (owner, 2026-11-29: Cold
88; a fourth gets 30).
================
*/
export function masteryLimit( build: SavedBuild, id: number ): number {
	const dash = takesDash( build ) ? DASH_LIGHTNING_LEVEL : 0;
	const others = SHARD_LEVEL_CAP * (build.masteries.length - 1);
	if ( id !== build.masteries.at( -1 ) || others + SHARD_LEVEL_CAP + dash <= MASTERY_TOTAL_CAP ) {
		return Number.MAX_SAFE_INTEGER;
	}
	return Math.max( 0, MASTERY_TOTAL_CAP - dash - others );
}

/*
================
buildRowFilter

The rows of the build worth SP: trainable rows of the build's masteries,
but not a second element's imbue and not an older generation of a line a
newer generation has replaced, and not a row that needs a shield when the
build's weapons are all two-handed; plus the off-build rows a full-INT build
takes (dashLine, and the speed levels the dash's Lightning opens). `levels` is read live, so a raise the plan makes counts at once.
================
*/
export function buildRowFilter(
	build: SavedBuild,
	learnable: readonly SkillRowView[],
	levels: ReadonlyMap<number, number>
): ( row: SkillRowView ) => boolean {
	const buildSet = new Set( build.masteries );
	// One imbue only: the server refuses a second while one runs, so only the
	// build's first element's imbue line is worth SP (playtest, 2026-11-27: a
	// bow build learned and pressed both Fire and Cold imbues).
	const imbueElement = build.masteries.find( id => ELEMENT_MASTERIES.has( id ) );
	const spareImbue = ( row: SkillRowView ) =>
		IMBUE_LINE.test( row.name ) && !row.masteries.some( m => m.ID === imbueElement );
	// A newer generation of a line supersedes the older one: SP for the older
	// generation's tiers is wasted once the newer is learned (a tier row of it
	// is offered) or open (the community's "do not spread SP": ranks for
	// mastery 61-90 are about 85% of a tree's SP).
	const superseded = ( row: SkillRowView ) => {
		const gen = lineGeneration( row.name );
		if ( !gen ) return false;
		return learnable.some( other => {
			const o = lineGeneration( other.name );
			if ( !o || o.family !== gen.family || o.letter <= gen.letter ) return false;
			return other.level > 1 ||
				other.masteries.every( m => !m.ID || (levels.get( m.ID ) ?? 0) >= m.Level );
		} );
	};
	// A shield row (the Fire Shield line) is never cast beside a bow or a
	// spear (playtest, 2026-11-27: a bow build learned Fire Shield - Phoenix
	// and had it refused every buff round).
	const shields = shieldFits( undefined, buildWeapons( build ) );
	const dashSpeed = ( row: SkillRowView ) =>
		!!row.speedBuff && takesDash( build ) && row.trainable && row.masteries.some( m => m.ID ) &&
		row.masteries.every( m => !m.ID || m.ID === MASTERY.lightning && m.Level <= DASH_LIGHTNING_LEVEL );
	return row =>
		dashLine( build, row ) || dashSpeed( row ) ||
		row.trainable && row.masteries.length > 0 && row.masteries.every( m => !m.ID || buildSet.has( m.ID ) ) &&
			!spareImbue( row ) && !superseded( row ) && (shields || !needsShield( row ));
}

/*
================
planBuild

The next steps for a saved build with the points the character holds.

The server's mastery gap (action/reward.go masteryGapProgressionRates)
measures the character level against the HIGHEST mastery only: each
level of gap moves 10% of the kill EXP into skill EXP. The kill SP of a
level at no gap pays about three mastery levels of that level
(leveldata: income ~ expRequired / (4 * monster EXP basis), against the
mastery price), so raising all three masteries every level leaves
nothing for skills. Hence the order:

	1. stat points by the build's style;
	2. new lines of the build's masteries open now (cheap, the most
	   value per SP: a first heal, an attack, the imbue);
	3. the first mastery up to masteryCap (the character level, or HELD_GAP
	   below it from HELD_GAP_FROM_LEVEL on), each raise followed by the
	   lines it opens;
	4. a reserve: the price of the first mastery's next level stays
	   unspent, so the gap never opens at the next level-up;
	5. from what is left above the reserve: upgrades of known lines,
	   attacks first, then buffs; then the other masteries, raised only
	   as far as a line or upgrade the raise opens, learned at once;
	6. passives last, from what is still left above the reserve.

A secondary mastery raised for nothing buys neither EXP nor SP; it only
spends SP (owner, 2026-11-27: "only raise what the weapon and force
skills need, never spend at random").
================
*/
/*
================
masteryCap

The highest level any mastery may reach at a character level: up to
HELD_GAP_FROM_LEVEL - 1 the masteries keep up with the level; from then on
they trail it by the held gap. The server pays a gap of g (level minus the
highest mastery) EXP x (1 - 0.1g) and skill EXP x (1 + 0.1g)
(action/reward.go). The owner's schedule: EARLY_GAP below level
LATE_GAP_FROM, LATE_GAP from there, 5 in both (2026-12-03). A gap of 1 was
tried that day for its EXP: the kills paid for the first mastery alone. At
level 61 a bow's Pacheon stood at 60 with Fire and Lightning at 43, 21 to 25
for one that began so, against 56 in all three at gap 5; a narrower gap than
4 never keeps three masteries together. A raise already allowed stays
allowed. A build with a gap of its own (fixed) holds that one throughout.
================
*/
export function masteryCap( level: number, fixed?: number ): number {
	if ( level < HELD_GAP_FROM_LEVEL ) return level;
	const trailing = ( at: number, gap: number ) => Math.max( HELD_GAP_FROM_LEVEL - 1, at - gap );
	if ( fixed !== undefined ) return trailing( level, fixed );
	if ( level < LATE_GAP_FROM ) return trailing( level, EARLY_GAP );
	return Math.max( trailing( LATE_GAP_FROM - 1, EARLY_GAP ), trailing( level, LATE_GAP ) );
}

export function planBuild(
	build: SavedBuild,
	state: PlanState,
	learnable: readonly SkillRowView[],
	masteryRule: ( id: number, levelNow: number ) => { cost: number; reason?: string; }
): BuildStep[] {
	const steps: BuildStep[] = [];
	const split = statSplit(
		build.stats,
		state.statPoints,
		statPointsSpent( state.level, state.statPoints ),
		build.ratio
	);
	if ( split.str ) steps.push( { kind: "stat", stat: "str", points: split.str } );
	if ( split.int ) steps.push( { kind: "stat", stat: "int", points: split.int } );

	let sp = state.skillPoints;
	const levels = new Map( state.masteries.map( m => [ m.id, m.level ] ) );
	const inBuild = buildRowFilter( build, learnable, levels );
	const opened = ( row: SkillRowView ) => row.masteries.every( m => !m.ID || (levels.get( m.ID ) ?? 0) >= m.Level );
	const learned = new Set<number>();
	const rank = ( row: SkillRowView ) => {
		const i = build.masteries.findIndex( id => row.masteries.some( m => m.ID === id ) );
		return i < 0 ? build.masteries.length : i;
	};
	const learn = ( row: SkillRowView ) => {
		sp -= row.spCost;
		learned.add( row.id );
		steps.push( { kind: "skill", id: row.id, cost: row.spCost, what: skillKind( row ) } );
	};
	// New lines (level 1) that are open now, the first mastery's first. A new
	// line is learned even from the reserve: one SP-cheap first heal or attack
	// is worth more than keeping the next mastery level paid (playtest
	// 2026-11-27: a level-5 Force had no heal, a level-5 nuker no imbue).
	const learnFirstLines = ( keep: number ) => {
		const open = learnable
			.filter( row =>
				row.level === 1 && !row.passive && !learned.has( row.id ) && inBuild( row ) && opened( row )
			)
			.sort( ( a, b ) => rank( a ) - rank( b ) || a.spCost - b.spCost );
		for ( const row of open ) {
			if ( row.spCost <= sp - keep ) learn( row );
		}
	};
	learnFirstLines( 0 );

	// The first mastery to the cap (masteryCap: the level, or the held gap).
	const cap = masteryCap( state.level, build.gap );
	const first = build.masteries[0];
	if ( first !== undefined ) {
		for ( let guard = 0; guard < 200; guard++ ) {
			const now = levels.get( first ) ?? 0;
			if ( now >= cap ) break;
			const rule = masteryRule( first, now );
			if ( rule.reason || rule.cost > sp ) break;
			sp -= rule.cost;
			levels.set( first, now + 1 );
			steps.push( { kind: "mastery", id: first, toLevel: now + 1, cost: rule.cost } );
			learnFirstLines( 0 );
		}
	}

	// The reserve: the first mastery's next level, paid at the next level-up,
	// kept only when the held gap lets that raise happen at the next level-up.
	// A mastery held above the cap otherwise locked every SP for levels
	// (playtest 2026-11-27: Pacheon 18 at level 19 kept 41 SP back for a raise
	// due at level 24, and nothing was learned).
	const firstNow = first === undefined ? 0 : levels.get( first ) ?? 0;
	const due = first !== undefined && firstNow < masteryCap( state.level + 1, build.gap );
	const nextFirst = first === undefined || !due ? undefined : masteryRule( first, firstNow );
	let reserve = nextFirst && !nextFirst.reason && nextFirst.cost < Number.MAX_SAFE_INTEGER ? nextFirst.cost : 0;

	// What opening a row costs: the one other mastery it needs, raised to the
	// level it needs within the cap. Undefined when it needs the first
	// mastery or two masteries, or a raise is refused; cost 0 and id 0 when
	// it is open already.
	const opening = ( row: SkillRowView ): Opening | undefined => {
		let cost = 0, id = 0, to = 0;
		for ( const m of row.masteries ) {
			if ( !m.ID ) continue;
			const now = levels.get( m.ID ) ?? 0;
			if ( now >= m.Level ) continue;
			if ( m.ID === first || m.Level > Math.min( cap, masteryLimit( build, m.ID ) ) || id ) return undefined;
			for ( let l = now; l < m.Level; l++ ) {
				const rule = masteryRule( m.ID, l );
				if ( rule.reason ) return undefined;
				cost += rule.cost;
			}
			id = m.ID;
			to = m.Level;
		}
		return { id, to, cost };
	};
	const openAndLearn = ( o: Opening, row: SkillRowView ) => {
		for ( let l = levels.get( o.id ) ?? 0; o.id && l < o.to; l++ ) {
			const rule = masteryRule( o.id, l );
			sp -= rule.cost;
			steps.push( { kind: "mastery", id: o.id, toLevel: l + 1, cost: rule.cost } );
		}
		if ( o.id ) levels.set( o.id, o.to );
		learn( row );
	};

	// The dash (dashLine) before any upgrade: Lightning to the row and the row,
	// paid above the reserve, or its price kept back with the reserve so
	// upgrades do not eat it.
	const dash = learnable.find( r => dashLine( build, r ) && !learned.has( r.id ) );
	const openDash = dash && opening( dash );
	if ( dash && openDash ) {
		const total = openDash.cost + dash.spCost;
		if ( total <= sp - reserve ) openAndLearn( openDash, dash );
		else reserve += total;
	}

	// Upgrades of known lines that are open now: attacks, then buffs.
	const upgrades = () =>
		learnable
			.filter( row => row.level > 1 && !row.passive && !learned.has( row.id ) && inBuild( row ) && opened( row ) )
			.sort( ( a, b ) =>
				KIND_ORDER[skillKind( a )] - KIND_ORDER[skillKind( b )] || rank( a ) - rank( b ) ||
				a.spCost - b.spCost
			);
	for ( const row of upgrades() ) {
		if ( row.spCost <= sp - reserve ) learn( row );
	}

	// The other masteries: raised only as far as a row they would open, and
	// only when the raise and the row both fit above the reserve.
	for ( let guard = 0; guard < 200; guard++ ) {
		let best: { row: SkillRowView; open: Opening; } | undefined;
		for ( const row of learnable ) {
			if ( row.passive || learned.has( row.id ) || !inBuild( row ) || opened( row ) ) continue;
			const open = opening( row );
			if ( !open?.id ) continue;
			const total = open.cost + row.spCost;
			if ( total > sp - reserve ) continue;
			const better = !best || KIND_ORDER[skillKind( row )] < KIND_ORDER[skillKind( best.row )] ||
				(KIND_ORDER[skillKind( row )] === KIND_ORDER[skillKind( best.row )] &&
					total < best.open.cost + best.row.spCost);
			if ( better ) best = { row, open };
		}
		if ( !best ) break;
		openAndLearn( best.open, best.row );
		learnFirstLines( reserve );
		for ( const row of upgrades() ) {
			if ( row.spCost <= sp - reserve ) learn( row );
		}
	}

	// Passives last, from what is left above the reserve.
	const passives = learnable
		.filter( row => row.passive && !learned.has( row.id ) && inBuild( row ) && opened( row ) )
		.sort( ( a, b ) => rank( a ) - rank( b ) || a.spCost - b.spCost );
	for ( const row of passives ) {
		if ( row.spCost <= sp - reserve ) learn( row );
	}

	// A pile of SP the build's skills do not take: the other masteries rise to
	// the cap too, each level adding one percent to their skills' damage
	// (combat masteryEnhancement). A level-21 archer held 9,700 SP with Fire
	// one level under the cap (playtest, 2026-11-28).
	for ( const id of state.spareRaises === false ? [] : build.masteries.slice( 1 ) ) {
		for ( let guard = 0; guard < 200; guard++ ) {
			const now = levels.get( id ) ?? 0;
			if ( now >= Math.min( cap, masteryLimit( build, id ) ) ) break;
			const rule = masteryRule( id, now );
			if ( rule.reason || sp - reserve - rule.cost < SPARE_SP ) break;
			sp -= rule.cost;
			levels.set( id, now + 1 );
			steps.push( { kind: "mastery", id, toLevel: now + 1, cost: rule.cost } );
			learnFirstLines( reserve );
			for ( const row of upgrades() ) {
				if ( row.spCost <= sp - reserve ) learn( row );
			}
		}
	}
	return steps;
}

// SP left over beyond this raises the other masteries to the cap.
const SPARE_SP = 1000;
// Enough SP for any plan: the "what is the SP saved for" plan never runs out.
const PLAN_SP_UNLIMITED = 1e9;
// The highest character level the held-gap search looks at.
const MAX_CHARACTER_LEVEL = 140;

export interface BuildWait {
	// What the SP is saved for: the first SP step a plan with enough SP would
	// take, as one goal - a mastery raised to a level, the row that raise
	// opens, or both - with the whole price.
	readonly next?: {
		readonly mastery?: { readonly id: number; readonly toLevel: number; };
		readonly skill?: { readonly id: number; readonly what: SkillKind; };
		readonly cost: number;
	};
	// The first mastery held by the gap: its next level and the character level that allows it.
	readonly held?: { readonly id: number; readonly toLevel: number; readonly fromLevel: number; };
}

/*
================
goalOf

The plan's first goal: a run of raises of one mastery and the row right
after them, or a lone row, with the price of the whole run.
================
*/
function goalOf( steps: readonly BuildStep[] ): BuildWait["next"] {
	const head = steps[0];
	if ( !head || head.kind === "stat" ) return undefined;
	if ( head.kind === "skill" ) return { skill: { id: head.id, what: head.what }, cost: head.cost };
	let cost = 0, toLevel = head.toLevel, i = 0;
	for ( ; i < steps.length; i++ ) {
		const s = steps[i];
		if ( s.kind !== "mastery" || s.id !== head.id ) break;
		cost += s.cost;
		toLevel = s.toLevel;
	}
	const after = steps[i];
	if ( after?.kind !== "skill" ) return { mastery: { id: head.id, toLevel }, cost };
	return { mastery: { id: head.id, toLevel }, skill: { id: after.id, what: after.what }, cost: cost + after.cost };
}

/*
================
buildWait

Why planBuild has nothing to buy, said for the player and the AI: the step
the SP is being saved for (the first one a plan with enough SP would take,
with its price; a raise only spare SP would pay for is no such step) and, when the held gap stops the first mastery, the level
from which its next level is allowed. Without it the AI read "nothing to
spend" as a fault and spent the SP by hand (playtest 2026-11-27).
================
*/
export function buildWait(
	build: SavedBuild,
	state: PlanState,
	learnable: readonly SkillRowView[],
	masteryRule: ( id: number, levelNow: number ) => { cost: number; reason?: string; }
): BuildWait {
	const rich = planBuild(
		build,
		{ ...state, skillPoints: PLAN_SP_UNLIMITED, statPoints: 0, spareRaises: false },
		learnable,
		masteryRule
	);
	const next = goalOf( rich.filter( s => s.kind !== "stat" ) );
	const first = build.masteries[0];
	const now = first === undefined ? 0 : state.masteries.find( m => m.id === first )?.level ?? 0;
	if ( first === undefined || now < masteryCap( state.level, build.gap ) ) return { next };
	for ( let level = state.level + 1; level <= MAX_CHARACTER_LEVEL; level++ ) {
		if ( masteryCap( level, build.gap ) > now ) {
			return { next, held: { id: first, toLevel: now + 1, fromLevel: level } };
		}
	}
	return { next };
}

// ============================================================================
// SP forecast

// The server's skill EXP period (progression/levelup.go SkillExpPerSP).
const SKILL_EXP_PER_SP = 400;
// The mastery-gap rates' clamp (action/reward.go clampRewardRate).
const GAP_RATE_MIN = 0.1;
const GAP_RATE_MAX = 1.9;
// The Chinese mastery total (progression.TotalMasteryCapChina).
const MASTERY_TOTAL_CAP = 300;
// The Chinese masteries: a full-INT build of these alone takes the dash.
const CHINESE_MASTERIES: ReadonlySet<number> = new Set( [
	MASTERY.bicheon,
	MASTERY.heuksal,
	MASTERY.pacheon,
	MASTERY.cold,
	MASTERY.lightning,
	MASTERY.fire,
	MASTERY.force
] );
// Ghost Walk's first row (SKILL_CH_LIGHTNING_GYEONGGONG_B_01), and the
// shard's level cap, which no mastery passes.
const DASH_LIGHTNING_LEVEL = 32;
const SHARD_LEVEL_CAP = 90;
// The owner's gap schedule (masteryCap).
export const EARLY_GAP = 5;
export const LATE_GAP = 5;
export const LATE_GAP_FROM = 64;
const HELD_GAP_FROM_LEVEL = 9;

export interface CatalogueRow extends SkillRowView {
	// The skill line: rows of one group are its levels (tiers).
	readonly group?: number;
}

export interface LevelEconomy {
	readonly expRequired: number;
	readonly masteryCost: number;
	readonly monsterExpBasis: number;
}

export interface ForecastQuery {
	readonly build: SavedBuild;
	readonly level: number;
	readonly skillPoints: number;
	readonly masteries: readonly { readonly id: number; readonly level: number; }[];
	readonly learned: readonly number[];
	readonly catalogue: readonly CatalogueRow[];
	readonly economy: ( level: number ) => LevelEconomy | undefined;
	// Levels to look ahead.
	readonly levels: number;
	// A gap held on purpose, in place of the build's: the first mastery stays
	// this many levels behind.
	readonly holdGap?: number;
	// Skill EXP per level against the plain rate: 2 with a skill-EXP ticket running
	// the whole level. EXP tickets that raise EXP and skill EXP alike leave it at 1.
	readonly spMultiplier?: number;
}

export interface ForecastLevel {
	readonly level: number;
	// SP held when the level is reached, before spending.
	readonly spAtLevel: number;
	readonly spent: number;
	readonly bought: readonly number[];
	readonly firstMastery: number;
	// Open rows of the build (new lines and next tiers, passives aside) the SP did not pay for.
	readonly waiting: number;
	readonly waitingRows: readonly number[];
	// SP the kills of this level pay (to the next level).
	readonly income: number;
}

export interface Forecast {
	readonly steps: readonly ForecastLevel[];
	// Levels reached with the first mastery behind (a gap that costs EXP).
	readonly gapLevels: readonly number[];
}

/*
================
levelSkillPoints

The SP the kills of one level pay at a gap, from the server's own formulas:
both EXP and skill EXP carry the same monster factors, so per level the SP
is the level's EXP times 100 / basis / 400, times the gap's skill-EXP rate
over its EXP rate (a gap slows the level and pays more SP a kill).
================
*/
export function levelSkillPoints( economy: LevelEconomy, gap: number, multiplier = 1 ): number {
	const clamp = ( v: number ) => Math.min( GAP_RATE_MAX, Math.max( GAP_RATE_MIN, v ) );
	const base = economy.expRequired * 100 / economy.monsterExpBasis / SKILL_EXP_PER_SP;
	return base * clamp( 1 + 0.1 * gap ) / clamp( 1 - 0.1 * gap ) * multiplier;
}

/*
================
forecastBuild

Replays planBuild level by level for the next `levels` levels, earning
each level's kill SP in between, so the SP a level needs is known before
the level is reached: which rows each level buys, which wait, and where the
first mastery falls behind (owner, 2026-11-27: "the best state is having
enough SP at the level-up, not counting after it").

A row is open to the plan when it is the first level of its line or the
line's previous level is learned, the way the client's training rules
gate it. Kill SP only: quests and parties add more.
================
*/
export function forecastBuild( q: ForecastQuery ): Forecast {
	const masteries = new Map( q.masteries.map( m => [ m.id, m.level ] ) );
	const learned = new Set( q.learned );
	const byGroupLevel = new Map<string, number>();
	for ( const row of q.catalogue ) {
		if ( row.group !== undefined ) byGroupLevel.set( `${row.group}:${row.level}`, row.id );
	}
	// Min'ed with the build's own gap, a narrower one forecast the same as the
	// build's and read as "enough SP at gap 1" (2026-12-03).
	const build = q.holdGap === undefined ? q.build : { ...q.build, gap: q.holdGap };
	const buildSet = new Set( build.masteries );
	const first = build.masteries[0];
	let sp = q.skillPoints;
	const steps: ForecastLevel[] = [];
	const gapLevels: number[] = [];
	for ( let level = q.level; level < q.level + q.levels; level++ ) {
		const economy = q.economy( level );
		if ( !economy ) break;
		const learnable = q.catalogue.filter( row => {
			if ( !row.trainable || learned.has( row.id ) ) return false;
			if ( !row.masteries.length || !row.masteries.every( m => !m.ID || buildSet.has( m.ID ) ) ) return false;
			if ( row.level <= 1 || row.group === undefined ) return true;
			const previous = byGroupLevel.get( `${row.group}:${row.level - 1}` );
			return previous === undefined || learned.has( previous );
		} );
		const total = () => [ ...masteries.values() ].reduce( ( s, l ) => s + l, 0 );
		// The planner holds the gap itself (masteryCap), a scenario's from the
		// first levels on.
		const cap = first === undefined ?
			level :
			Math.min( masteryCap( level, build.gap ), level - (q.holdGap ?? 0) );
		const spAtLevel = sp;
		const plan = planBuild(
			build,
			{
				level,
				skillPoints: sp,
				statPoints: 0,
				masteries: [ ...masteries ].map( ( [id, l] ) => ({ id, level: l }) )
			},
			learnable,
			( id, now ) => {
				if ( id === first && now >= cap ) return { cost: 0, reason: "held gap" };
				if ( total() >= MASTERY_TOTAL_CAP ) return { cost: 0, reason: "mastery total" };
				const e = q.economy( now );
				return { cost: now === 0 ? 0 : e ? e.masteryCost : Number.MAX_SAFE_INTEGER };
			}
		);
		const bought: number[] = [];
		let spent = 0;
		for ( const step of plan ) {
			if ( step.kind === "mastery" ) {
				masteries.set( step.id, step.toLevel );
				spent += step.cost;
			} else if ( step.kind === "skill" ) {
				learned.add( step.id );
				bought.push( step.id );
				spent += step.cost;
			}
		}
		sp -= spent;
		const firstLevel = first === undefined ? level : masteries.get( first ) ?? 0;
		if ( firstLevel < cap ) gapLevels.push( level );
		// What the build would still learn now: open non-passive rows it could not pay for.
		const wanted = buildRowFilter( build, learnable, masteries );
		const waitingRows = learnable.filter( row =>
			!learned.has( row.id ) && !row.passive && wanted( row ) &&
			row.masteries.every( m => !m.ID || (masteries.get( m.ID ) ?? 0) >= m.Level )
		);
		const highest = Math.max( 0, ...masteries.values() );
		const income = levelSkillPoints( economy, Math.max( 0, level - highest ), q.spMultiplier ?? 1 );
		steps.push( {
			level,
			spAtLevel,
			spent,
			bought,
			firstMastery: firstLevel,
			waiting: waitingRows.reduce( ( s, r ) => s + r.spCost, 0 ),
			waitingRows: waitingRows.map( r => r.id ),
			income
		} );
		sp += income;
	}
	return { steps, gapLevels };
}
