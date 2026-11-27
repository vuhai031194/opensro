/*
===========================================================================

facts.ts - the game facts the AI may rely on, and how each is checked

One entry per fact: what the community guides say (with their sources
and the game they describe), where this shard's answer comes from (a
server constant, a reviewed and hash-pinned rule, a shard setting, or the
textdata), and the sentence the model is told. knowledge.ts judges them.

Community sources, researched 2026-11-27. The fandom wikis and
elitepvpers refuse automated reading, so the claims come from the
long-standing Silkroad Online Forums (SRF: FAQ, beginner and build
guides; official iSRO, 2006-2011), a 2007 Wikipedia snapshot, and
private-server guides that run VSRO files. Rules were read in the server
source on 2026-11-27; a pin's hash is of the code region as reviewed.

===========================================================================
*/
import type { FactDef, FactValues, GameTables } from "./knowledge";
import { masteryName, nameForSkill, text } from "./names";

// Server source files, relative to the server module.
const LEVELUP = "internal/game/progression/levelup.go";
const MASTERY = "internal/game/progression/runtime.go";
const VITALS = "internal/domain/charactervitals/vitals.go";
const FORMULA = "internal/game/combat/formula.go";
const REWARD = "internal/game/action/reward.go";
const REWARD_GROUP = "internal/game/action/reward_group.go";
const MONSTER_CATALOG = "internal/game/world/monster/catalog.go";
const SPAWN = "internal/game/world/monster/spawn_native.go";
const PARTY = "internal/game/social/party/register.go";
const PARTY_WIRE = "internal/game/social/party/wire.go";
const DEATH = "internal/game/pk/death.go";
const DEATH_DROP = "internal/game/pk/deathdrop.go";
const PK_DEATH = "internal/game/action/pkdeath.go";
const REBIRTH = "internal/game/action/rebirth.go";
const HWAN = "internal/game/action/hwan.go";
const BERSERK = "internal/game/action/berserk.go";
const KNOCKDOWN = "internal/game/combat/knockdown.go";
const ITEM_USE = "internal/game/action/itemuse_admission.go";
const AMMO = "internal/game/action/ammunition.go";
const WEAR = "internal/game/action/equipmentwear.go";
const DURABILITY = "internal/game/combat/durability.go";
const GROUND = "internal/game/item/grounditem/registry.go";
const RETURN_SCROLL = "internal/game/action/returnscroll.go";
const RATES = "internal/game/item/alchemy/rates.go";
const REINFORCE = "internal/game/item/alchemy/reinforce.go";
const ALCHEMY_SHOP = "internal/game/item/commerce/alchemyshop.go";
const SKILL_RELATIONS = "internal/game/action/skillrelations.go";
const PK_RECORD = "internal/game/pk/record.go";
const PK_DRAIN = "internal/game/pk/drain.go";
const JOB = "internal/game/action/job.go";
const IMBUE = "internal/game/enterworld/skillimbue.go";
const EFFECTS = "internal/game/item/statuseffect/registry.go";
const SKILL_ADMIT = "internal/game/action/skilladmit.go";
const CHARACTERS = "internal/agent/api/characters.go";

// Community sources used by several facts.
const SRF_FAQ = "http://www.silkroadforums.com/viewtopic.php?f=29&t=79715";
const SRF_BEGINNER = "http://www.silkroadforums.com/viewtopic.php?f=5&t=82102";
const WIKIPEDIA_2007 = "https://wikipedia2007.classicistranieri.com/s/i/l/Silkroad_Online_7b68.html";
const SRF_SP = "http://www.silkroadforums.com/viewtopic.php?t=1243";
const SRF_BUILDS_2010 = "http://www.silkroadforums.com/viewtopic.php?f=2&t=119917";
const SRF_NEWBIE_SHOPS = "http://www.silkroadforums.com/viewtopic.php?f=5&t=40869";
const SROWAY_DAMAGE =
	"https://sroway.com/threads/silkroad-skill-mastery-damage-multipliers-guide-chinese-vs-european.1274/";
const ISRO = "official iSRO, 2006-2011";

const c = ( file: string, name: string ) => ({ kind: "const", file, name }) as const;
const pin = ( file: string, name: string, sha: string ) => ({ kind: "pin", file, name, sha }) as const;
const setting = ( env: string ) => ({ kind: "setting", env }) as const;

/*
================
levelCap

The cap a default deploy runs: SRO_LEVEL_CAP's "110" raises it, anything
else keeps the native constant (progression/levelcap.go).
================
*/
function levelCap( v: FactValues ): number {
	return v.s.SRO_LEVEL_CAP === "110" ? 110 : v.c.LevelCap;
}

function n( value: number ): string {
	return value.toLocaleString( "en-US" );
}

function seconds( ms: number ): string {
	return `${Number( (ms / 1000).toFixed( 1 ) )} s`;
}

// ============================================================================
// textdata readers

// leveldata.txt: level, EXP to the next level, mastery SP at that level.
function levelRows( t: GameTables ): Map<number, { exp: number; sp: number; }> {
	const out = new Map<number, { exp: number; sp: number; }>();
	for ( const r of t.rows( "leveldata.txt" ) ) {
		const level = Number( r[0] );
		if ( Number.isInteger( level ) ) out.set( level, { exp: Number( r[1] ), sp: Number( r[2] ) } );
	}
	if ( !out.size ) throw new Error( "leveldata.txt has no levels" );
	return out;
}

// itemdata columns (enterworld/itemrefs.go, itemgrade.go).
const ITEM_SERVICE = 0, ITEM_CODENAME = 2, ITEM_REQ_TYPE = 32, ITEM_REQ_LEVEL = 33, ITEM_CLASS = 61;
const ITEM_PARAM1 = 118, ITEM_PARAM3 = 122;

function itemRow( t: GameTables, codename: string ): readonly string[] {
	const row = t.family( "itemdata" ).find( r => r[ITEM_CODENAME] === codename );
	if ( !row ) throw new Error( `itemdata has no ${codename}` );
	return row;
}

// skilldata columns: service, id, group, codename, ..., mastery 34, mastery level 36, name key 62.
const SKILL_CODENAME = 3, SKILL_MASTERY = 34, SKILL_MASTERY_LEVEL = 36, SKILL_NAME_KEY = 62;

/*
================
masteryLines

For each codename part (SKILL_CH_FIRE_SHIELD_A_01 -> "SHIELD"), the lowest
mastery level that opens a skill of that line in this mastery, and its
name. A part the mastery lacks comes back without a level.
================
*/
function masteryLines( t: GameTables, mastery: number, parts: readonly string[] ) {
	const rows = t.family( "skilldata" ).filter( r => r[0] === "1" && Number( r[SKILL_MASTERY] ) === mastery );
	if ( !rows.length ) throw new Error( `skilldata has no skills of mastery ${mastery}` );
	return parts.map( part => {
		let best: readonly string[] | undefined;
		for ( const r of rows ) {
			if ( !r[SKILL_CODENAME].includes( `_${part}_` ) ) continue;
			if ( !best || Number( r[SKILL_MASTERY_LEVEL] ) < Number( best[SKILL_MASTERY_LEVEL] ) ) best = r;
		}
		// Every variant of the line (FIRE_GIGONGSUL_A..F) at its first level:
		// the mastery levels where a new skill of the line opens.
		const opens = [
			...new Set(
				rows
					.filter( r => r[SKILL_CODENAME].includes( `_${part}_` ) && r[SKILL_CODENAME].endsWith( "_01" ) )
					.map( r => Number( r[SKILL_MASTERY_LEVEL] ) )
			)
		].sort( ( a, b ) => a - b );
		return {
			part,
			level: best ? Number( best[SKILL_MASTERY_LEVEL] ) : undefined,
			name: best ? text( best[SKILL_NAME_KEY] ) ?? nameForSkill( best[SKILL_CODENAME] ) : "",
			opens
		};
	} );
}

type Line = ReturnType<typeof masteryLines>[number];

function line( lines: readonly Line[], part: string ): Line {
	return lines.find( l => l.part === part )!;
}

function lineText( l: Line, what: string ): string {
	return l.level === undefined ? `no ${what}` : `${what} from mastery ${l.level} (${l.name})`;
}

/*
================
lineSteps

A line with several skills: "from mastery 30 (Flame Wave - Arrow), with
new ones at 43, 56 and 70".
================
*/
function lineSteps( l: Line, what: string ): string {
	const later = l.opens.filter( level => level !== l.level );
	if ( l.level === undefined || !later.length ) return lineText( l, what );
	const list = later.length > 1 ? `${later.slice( 0, -1 ).join( ", " )} and ${later.at( -1 )}` : `${later[0]}`;
	return `${lineText( l, what )}, with new ones at ${list}`;
}

// ============================================================================
// the facts

export const FACTS: readonly FactDef[] = [
	// ---------------------------------------------------------------- progression
	{
		id: "progression.level-cap",
		topic: "progression",
		server: [ c( LEVELUP, "LevelCap" ), setting( "SRO_LEVEL_CAP" ) ],
		tell: v => `The level cap is ${levelCap( v )}. At the cap EXP stops just below the next level.`,
		wiki: {
			says: "private servers on VSRO files run a level cap of 110 with 11th-degree gear",
			sources: [
				"http://prvsro.blogspot.com/2013/02/wanssro-110cap-old-system-high-alchemy.html",
				"https://en.wikipedia.org/wiki/Silkroad_Online"
			],
			era: "vSRO-file private servers 2012-2013; iSRO reached 90 in 2008",
			agreement: "several"
		},
		holds: v => levelCap( v ) === 110
	},
	{
		id: "progression.exp-table",
		topic: "progression",
		server: [ c( LEVELUP, "LevelCap" ), setting( "SRO_LEVEL_CAP" ) ],
		data: ( t, v ) => {
			const rows = levelRows( t ), cap = levelCap( v );
			let total = 0;
			for ( let level = 1; level < cap; level++ ) total += rows.get( level )?.exp ?? 0;
			const marks = [ 1, 10, 20, 30, 40, 50, 60, 70, 80 ].filter( l => l < cap )
				.map( l => `${l}: ${n( rows.get( l )?.exp ?? 0 )}` );
			return { cap, total, marks };
		},
		tell: v => {
			const d = v.data as { cap: number; total: number; marks: string[]; };
			return `EXP needed to pass each level - ${d.marks.join( ", " )}. From level 1 to ${d.cap}: ${
				n( d.total )
			} EXP in all. The curve steepens fast: plan levelling in stages.`;
		}
	},
	{
		id: "progression.sp",
		topic: "progression",
		server: [ c( LEVELUP, "SkillExpPerSP" ) ],
		tell: v =>
			`Kills give skill EXP alongside EXP; every ${v.c.SkillExpPerSP} skill EXP becomes 1 SP. Quests also pay SP.`,
		wiki: {
			says: "400 skill EXP make 1 SP",
			sources: [ SRF_SP, SRF_BEGINNER ],
			era: ISRO,
			agreement: "several"
		},
		holds: v => v.c.SkillExpPerSP === 400
	},
	{
		id: "progression.stat-points",
		topic: "progression",
		server: [ c( LEVELUP, "StatPointsPerLevel" ), c( LEVELUP, "autoStatPerLevel" ) ],
		tell: v =>
			`Each new level adds ${v.c.autoStatPerLevel} STR and ${v.c.autoStatPerLevel} INT on its own and gives ${v.c.StatPointsPerLevel} free stat points. A level lost to death and gained again gives nothing twice.`,
		wiki: {
			says: "5 points a level: 1 STR and 1 INT automatically, 3 free",
			sources: [ WIKIPEDIA_2007 ],
			era: "iSRO, 2007",
			agreement: "one"
		},
		holds: v => v.c.StatPointsPerLevel === 3 && v.c.autoStatPerLevel === 1
	},
	{
		id: "progression.stats",
		topic: "progression",
		server: [
			pin( VITALS, "DerivedVitalMax", "e2412765f6bd1252" ),
			pin( FORMULA, "physicalBalance", "98dff017562e406a" ),
			pin( FORMULA, "magicalBalance", "c9840521ecee1cce" )
		],
		tell: () =>
			"Max HP = STR x 10 x 1.02^(level-1); max MP is the same with INT. A skill's damage is scaled by how much of its stat you have for your level (STR for physical, INT for magic, up to x1.2). At level 90 with every free point in that stat the scale is about 1; split evenly it is about 0.75 for physical and 0.63 for magic; with no points spent about 0.5 and 0.28. Put every free point into the build's one stat.",
		wiki: {
			says: "STR raises HP and physical attack, INT raises MP and magic attack; HP = STR x 10 x 1.02^(level-1)",
			sources: [ WIKIPEDIA_2007, "http://www.silkroadforums.com/viewtopic.php?f=2&t=33503" ],
			era: "iSRO, 2007",
			agreement: "several"
		},
		holds: () => true
	},
	{
		id: "progression.mastery-caps",
		topic: "progression",
		server: [
			c( LEVELUP, "LevelCap" ),
			setting( "SRO_LEVEL_CAP" ),
			c( MASTERY, "TotalMasteryCapChina" ),
			c( MASTERY, "TotalMasteryCapEuropeCeiling" ),
			c( MASTERY, "TotalMasteryEuropePerLevel" ),
			pin( MASTERY, "totalMasteryCap", "acd2f73400d6f99d" ),
			pin( MASTERY, "HandleMasteryLevelUp", "2ec61201ff5359b2" )
		],
		tell: v => {
			const cap = levelCap( v ), china = v.c.TotalMasteryCapChina, third = Math.floor( china / 3 );
			const chinese = cap <= third ?
				`With the level cap at ${cap}, three masteries can all stay at the character level (${
					3 * cap
				} of ${china}), with ${china - 3 * cap} levels left over` :
				`At level ${cap} that is ${Math.floor( china / cap )} masteries at ${cap} and ${
					china % cap
				} levels left; up to level ${third} three masteries can all stay at the character level`;
			return `No mastery may go above your character level. Chinese characters may hold ${china} mastery levels in all, whatever their level. ${chinese}. That is why community builds run three masteries (${third}/${third}/${third} on higher caps). Europeans may hold ${v.c.TotalMasteryEuropePerLevel} x level (at most ${v.c.TotalMasteryCapEuropeCeiling}): two masteries at their level.`;
		},
		wiki: {
			says:
				"Chinese hold 300 mastery levels in all at caps 80-90 (330 on cap-110 servers); Europeans 2 x level; no mastery above the character level",
			sources: [
				SRF_BEGINNER,
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=58282",
				SRF_BUILDS_2010,
				"https://sroway.com/threads/silkroad-80-cap-build-configuration.856/",
				"http://gguides.weebly.com/the-leveling-system-and-class-guide.html"
			],
			era: "iSRO 2007-2010 and private-server guides",
			agreement: "several"
		},
		holds: v => v.c.TotalMasteryCapChina === 300 && v.c.TotalMasteryEuropePerLevel === 2
	},
	{
		id: "progression.rates",
		topic: "progression",
		// What the local shard runs: config/local.env names none of these, so
		// they stay native. config/shard-settings.json (beta growth on, drops
		// x20, gold x100) is the release profile for a Nomad deploy, which
		// the local runner does not read; the GameWorld reads only its env.
		server: [
			setting( "SRO_BETA_GROWTH" ),
			setting( "SRO_BETA_SKILL_EXP_RATE" ),
			setting( "SRO_BETA_DROP_RATE" ),
			setting( "SRO_BETA_GOLD_RATE" ),
			setting( "SRO_BETA_RARE_RATE" )
		],
		tell: v => {
			const rate = ( env: string ) => Number( v.s[env] || "1" ) || 1;
			const growth = (v.s.SRO_BETA_GROWTH ?? "").toLowerCase() === "on";
			const drop = rate( "SRO_BETA_DROP_RATE" ),
				gold = rate( "SRO_BETA_GOLD_RATE" ),
				rare = rate( "SRO_BETA_RARE_RATE" );
			const sp = rate( "SRO_BETA_SKILL_EXP_RATE" );
			if ( !growth && drop === 1 && gold === 1 && rare === 1 && sp === 1 ) {
				return "This shard runs the original rates: EXP, SP, item drops, gold and rare drops are all x1. Advice written for the original game (iSRO, x1 vSRO) fits; advice from high-rate private servers (racing to the cap, skipping quests, buying gear instead of finding it) does not.";
			}
			return `This shard runs its own rates: EXP growth ${
				growth ? "raised by level band" : "x1"
			}, SP x${sp}, item drops x${drop}, gold x${gold}, rare drops x${rare}.`;
		},
		wiki: {
			says: "private servers on vSRO files usually raise the rates (x10 to x100 EXP, SP, gold and drops)",
			sources: [ "http://prvsro.blogspot.com/2013/02/wanssro-110cap-old-system-high-alchemy.html" ],
			era: "vSRO-file private servers 2012-2013",
			agreement: "several"
		},
		holds: v =>
			(v.s.SRO_BETA_GROWTH ?? "").toLowerCase() === "on" || [ "SRO_BETA_DROP_RATE", "SRO_BETA_GOLD_RATE" ]
				.some( env => Number( v.s[env] || "1" ) >= 10 )
	},
	{
		id: "progression.mastery-sp",
		topic: "progression",
		server: [
			c( LEVELUP, "LevelCap" ),
			setting( "SRO_LEVEL_CAP" ),
			pin( MASTERY, "MasteryLevelUpCost", "0d46dbc22f22991f" )
		],
		data: ( t, v ) => {
			const rows = levelRows( t ), cap = levelCap( v );
			const cost = ( from: number, to: number ) => {
				let sum = 0;
				for ( let l = from; l < to; l++ ) sum += rows.get( l )?.sp ?? 0;
				return sum;
			};
			const steps = [ 1, 10, 20, 40, 60, 80 ].filter( l => l < cap )
				.map( l => `${l}->${l + 1} ${n( rows.get( l )?.sp ?? 0 )}` );
			return { steps, to40: cost( 1, 40 ), toCap: cost( 1, cap ), cap };
		},
		tell: v => {
			const d = v.data as { steps: string[]; to40: number; toCap: number; cap: number; };
			return `Raising a mastery one level costs SP that grows with the level: ${
				d.steps.join( ", " )
			} SP. The first level (0->1) is free, so take the build's first mastery at once. One mastery from 1 to 40 costs ${
				n( d.to40 )
			} SP, from 1 to ${d.cap} ${n( d.toCap )} SP.`;
		}
	},
	{
		id: "progression.races",
		topic: "progression",
		server: [ pin( CHARACTERS, "handleCharacterCreate", "65991ee949616577" ) ],
		data: t => {
			const rows = t.family( "characterdata" );
			const eu = rows.filter( r => /^CHAR_EU_/.test( r[2] ?? "" ) ).length;
			const ch = rows.filter( r => /^CHAR_CH_/.test( r[2] ?? "" ) ).length;
			if ( !eu || !ch ) throw new Error( "characterdata lacks a race's character models" );
			return { eu, ch };
		},
		tell: () =>
			"A new character may be Chinese (starts in Jangan) or European (starts in Constantinople). Chinese use the seven Chinese masteries, Europeans the six European ones."
	},
	// ---------------------------------------------------------------- exp
	{
		id: "exp.level-gap",
		topic: "exp",
		server: [
			pin( REWARD, "monsterLevelGapRewardScale", "482745fd1302bde3" ),
			pin( REWARD, "monsterRelativeLevelBonus", "de3aa37db542bcdf" )
		],
		tell: () =>
			"EXP and skill EXP per kill by the monster's level against yours (normal monster, alone): 10 levels above x1.39 (the most per kill), 5 above x1.24, the same level x1.09, 1-2 below x1.06-1.03, 3 below x1.00, 4-6 below x0.90, 7 below x0.40, 8 below x0.25, 9 or more below x0.10; more than 10 above loses 2% a level. Monsters 0-3 levels above you are the usual sweet spot (near-best EXP, quick kills); stronger ones pay more per kill but die slower and hit harder.",
		wiki: {
			says: "EXP per kill peaks 9 or 11 levels above you (guides disagree)",
			sources: [
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=34502",
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=67209",
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=120026"
			],
			era: "iSRO, 2007-2010",
			agreement: "conflict"
		},
		holds: () => false
	},
	{
		id: "exp.mastery-gap",
		topic: "exp",
		server: [ pin( REWARD, "masteryGapProgressionRates", "b7bce6b0082ad286" ) ],
		tell: () =>
			"The gap between your level and your highest mastery trades EXP for SP: each level of gap takes 10% off the EXP and adds 10% to the skill EXP of every kill, up to a gap of 9 (EXP x0.1, skill EXP x1.9). Masteries at your level keep the full EXP; a gap is only worth it to farm SP.",
		wiki: {
			says: "a bigger gap (level minus highest mastery) gives more SP and less EXP, with no gain past a gap of 9",
			sources: [ SRF_SP, SRF_BEGINNER, WIKIPEDIA_2007 ],
			era: ISRO,
			agreement: "several"
		},
		holds: () => true
	},
	// ---------------------------------------------------------------- monsters
	{
		id: "monsters.grades",
		topic: "monsters",
		server: [
			pin( REWARD, "monsterRewardGradeMultiplier", "0a23eaef3d403fe8" ),
			pin( MONSTER_CATALOG, "EffectiveMaxHP", "a4bc0803f06c05f5" )
		],
		tell: () =>
			"Monster grades - HP / EXP against a normal monster of the same kind: champion x2 / x2, elite x4 / x4, giant x20 / x15, titan x100 / x60. A party monster (blue talon) has x10 HP and gives x7.5 EXP on top of its grade. A giant pays 15 kills' EXP but takes about 20 kills' time alone: fight giants in a party or well above their level.",
		wiki: {
			says: "champion x2 HP and EXP; giant about x15 (claims range 10-20x); party monster x10 HP with 4-10x EXP",
			sources: [
				"http://www.silkroadforums.com/viewtopic.php?f=3&t=103349",
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=73087",
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=65897"
			],
			era: "iSRO, 2007-2008",
			agreement: "conflict"
		},
		holds: () => true
	},
	{
		id: "monsters.spawns",
		topic: "monsters",
		server: [ pin( SPAWN, "RollNativeSpawn", "fda89c9bf0939070" ) ],
		tell: () =>
			"Each ordinary spawn rolls its grade: on most spawn points about 8% champions and 1.5% giants. A party kill at a spawn point makes the next monster there a party monster half the time.",
		wiki: {
			says: "giants appear at random, more often where many monsters are being killed",
			sources: [
				"http://www.silkroadforums.com/viewtopic.php?f=4&t=87822",
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=47860"
			],
			era: "iSRO, 2007-2009",
			agreement: "several"
		},
		holds: () => true
	},
	// ---------------------------------------------------------------- party
	{
		id: "party.create",
		topic: "party",
		server: [ c( PARTY, "minCreatorLevel" ), c( PARTY_WIRE, "PartyMaxMembers" ) ],
		tell: v =>
			`A character must be level ${v.c.minCreatorLevel} to create a party; members can be invited at any level. A party holds up to ${v.c.PartyMaxMembers} members.`,
		wiki: {
			says: "level 5 to create a party; you can join from level 1",
			sources: [
				"http://www.silkroadforums.com/viewtopic.php?t=33111",
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=74139",
				"http://www.silkroadforums.com/viewtopic.php?f=3&t=96093"
			],
			era: "iSRO, 2007",
			agreement: "several"
		},
		holds: v => v.c.minCreatorLevel === 5
	},
	{
		id: "party.exp-share",
		topic: "party",
		server: [
			pin( REWARD_GROUP, "partyRewardFactors", "2e2f9ca67bb76b67" ),
			pin( REWARD_GROUP, "withinPartyRewardRange", "7b60086e08587fad" )
		],
		tell: () =>
			"With EXP share, every member alive within about 100 map units of a kill gets (own level / the members' levels added up) x a party bonus: +10% for each Chinese member after the first; with any European in the party, +20% per European after the first and +10% per Chinese. Party monsters below the party's average level pay half.",
		wiki: {
			says: "the party EXP bonus is +5% per extra member (or about +10% for a full party, or 3% per member)",
			sources: [
				SRF_FAQ,
				"http://www.silkroadforums.com/viewtopic.php?f=7&t=19130",
				"http://www.silkroadforums.com/viewtopic.php?f=7&t=51687",
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=34502"
			],
			era: "iSRO, 2006-2008",
			agreement: "conflict"
		},
		holds: () => false
	},
	// ---------------------------------------------------------------- death
	{
		id: "death.exp-loss",
		topic: "death",
		server: [ c( LEVELUP, "DeathPenaltyProtectedMaxLevel" ), pin( DEATH, "DeathLoss", "288bf775aafc67dd" ) ],
		tell: v =>
			`Dying costs no EXP up to level ${v.c.DeathPenaltyProtectedMaxLevel}. Above it a death to a monster costs 2% of the level's EXP (capped) and a death to a player 0.4%; a murderer loses 6% and 60 SP to a monster, 2% and 20 SP to a player. A death can take you down a level.`,
		wiki: {
			says: "about 2% of the level's EXP; murderers lose 6% and 60 SP to monsters, 2% and 20 SP to players",
			sources: [ "http://www.silkroadforums.com/viewtopic.php?f=2&t=14546", SRF_BEGINNER, SRF_FAQ ],
			era: "iSRO, 2006-2008",
			agreement: "several"
		},
		holds: () => true
	},
	{
		id: "death.item-drop",
		topic: "death",
		server: [
			c( PK_DEATH, "deathDropProtectedLevel" ),
			pin( DEATH, "DropChance", "fb57bd46f58b4682" ),
			pin( DEATH_DROP, "RollsDrop", "8dd92198496ce636" )
		],
		tell: v =>
			`Above level ${v.c.deathDropProtectedLevel} each death has about a 6% chance to drop one item from your gear or bag where you fell (never the weapon or the job suit); for a murderer the chance rises to 30-100% with the penalty points. Go back for it at once.`
	},
	{
		id: "death.revive",
		topic: "death",
		server: [
			pin( REBIRTH, "planRebirth", "4a4a9e0f34197edc" ),
			pin( REBIRTH, "appointedRebirth", "125af9f2cc6e3cfc" ),
			pin( REBIRTH, "defaultRebirthPoint", "0cd9ea9e6c3290dd" )
		],
		tell: () =>
			"After a death you may revive in town for free, HP and MP restored: at your recall point (set at a town's teleporter), or your race's main town without one. Reviving where you fell is only offered up to level 10. A Force character can revive you, and resurrection scrolls give back part of the lost EXP.",
		wiki: {
			says:
				"return to your designated point or wait for a player to revive you; Force has a resurrection skill; resurrection scrolls exist",
			sources: [
				"http://www.silkroadforums.com/viewtopic.php?f=4&t=63149",
				"http://www.silkroadforums.com/viewtopic.php?f=7&t=119955",
				"http://www.silkroadforums.com/viewtopic.php?f=5&t=8510"
			],
			era: "iSRO, 2006-2010",
			agreement: "one"
		},
		holds: () => true
	},
	// ---------------------------------------------------------------- combat
	{
		id: "combat.berserk",
		topic: "combat",
		server: [
			c( HWAN, "berserkBaseMs" ),
			pin( BERSERK, "berserkKillAward", "8d12fe7e0380609f" ),
			pin( BERSERK, "berserkKillAwardWithGainRate", "f08062b94451874c" )
		],
		tell: v =>
			`The berserk (Hwan) gauge holds 5 points and fills only from kills: about 8% a kill near your level, less for much weaker monsters; a unique fills it at once, a giant 40% of the time, an elite 16%. Activated, it doubles damage and walking speed for ${
				seconds( v.c.berserkBaseMs )
			}. Save it for a giant, a unique or a crowd.`,
		wiki: {
			says: "5 points filled at random by kills; more attack and speed for about a minute (some say 45 s)",
			sources: [
				WIKIPEDIA_2007,
				"http://www.silkroadforums.com/viewtopic.php?f=7&t=32117",
				"http://www.silkroadforums.com/viewtopic.php?f=3&t=112523"
			],
			era: "iSRO, 2007-2009",
			agreement: "conflict"
		},
		holds: v => v.c.berserkBaseMs === 60000
	},
	{
		id: "combat.knockdown",
		topic: "combat",
		server: [ pin( KNOCKDOWN, "KnockdownChance", "8b2f0076c58b1354" ) ],
		tell: () =>
			"Knockdown skills (Bicheon) knock a monster down with a chance of rank x 2 / (rank + monster level) x the skill's own chance, at most 75%: high-rank skills on low-level monsters work best. Bicheon's down-attack skills follow up on a downed monster.",
		wiki: {
			says: "Bicheon knocks monsters down, then down-attack (stab) skills follow",
			sources: [ "http://www.silkroadforums.com/viewtopic.php?t=43909", SROWAY_DAMAGE ],
			era: "iSRO 2007 and private-server guides",
			agreement: "several"
		},
		holds: () => true
	},
	// ---------------------------------------------------------------- items
	{
		id: "items.degrees",
		topic: "items",
		server: [ c( LEVELUP, "LevelCap" ), setting( "SRO_LEVEL_CAP" ) ],
		data: ( t, v ) => {
			const start = new Map<number, number>();
			for ( const r of t.family( "itemdata" ) ) {
				if (
					r[ITEM_SERVICE] !== "1" ||
					!/^ITEM_CH_(SWORD|BLADE|SPEAR|TBLADE|BOW)_\d+_A$/.test( r[ITEM_CODENAME] )
				) {
					continue;
				}
				if ( r[ITEM_REQ_TYPE] !== "1" ) continue;
				const degree = Math.floor( (Number( r[ITEM_CLASS] ) - 1) / 3 ) + 1, level = Number( r[ITEM_REQ_LEVEL] );
				if ( !Number.isInteger( degree ) || !Number.isInteger( level ) ) continue;
				start.set( degree, Math.min( start.get( degree ) ?? level, level ) );
			}
			if ( !start.size ) throw new Error( "itemdata has no Chinese weapons" );
			const degrees = [ ...start ].sort( ( a, b ) => a[0] - b[0] );
			const usable = degrees.filter( ( [, level] ) => level <= levelCap( v ) ).pop()?.[0];
			return { degrees, usable };
		},
		tell: v => {
			const d = v.data as { degrees: [number, number][]; usable: number; };
			return `Gear degree by the level it needs: ${
				d.degrees.map( ( [deg, level] ) => `${deg}: ${level}` ).join( ", " )
			}. Each degree has grades A, B and C a few levels apart; at the level cap the best is degree ${d.usable}. Change gear at each new degree: it is the biggest jump in power.`;
		},
		wiki: {
			says: "degrees start at levels 1, 8, 16, 24, 32, 42, 52, 64, 76, 90 and 101",
			sources: [
				SRF_FAQ,
				"http://www.silkroadforums.com/viewtopic.php?f=7&t=94641",
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=120022",
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=23517"
			],
			era: "iSRO, 2006-2010",
			agreement: "several"
		},
		holds: v => {
			const d = v.data as { degrees: [number, number][]; };
			return d.degrees.map( ( [, level] ) => level ).join( "," ) === "1,8,16,24,32,42,52,64,76,90,101";
		}
	},
	{
		id: "items.potions",
		topic: "items",
		server: [ pin( ITEM_USE, "recoveryCooldownDuration", "9a995723af1758d8" ) ],
		data: t =>
			[ 1, 2, 3, 4, 5 ].map( grade => {
				const r = itemRow( t, `ITEM_ETC_ALL_POTION_0${grade}` );
				return { grade, hp: Number( r[ITEM_PARAM1] ), mp: Number( r[ITEM_PARAM3] ) };
			} ),
		tell: v => {
			const vigor = v.data as { grade: number; hp: number; mp: number; }[];
			return `Potions have a cooldown: 1.1 s for Chinese and 15.1 s for European characters, 4.1 s for percentage potions. HP, MP and vigor potions each have their own cooldown, so one never blocks another. Vigor potions restore HP and MP together (base ${
				vigor.map( x => `${x.hp}/${x.mp}` ).join( ", " )
			} for grades 1-5); every potion heals more with level and STR or INT.`;
		},
		wiki: {
			says: "about 1 s for Chinese and 15 s for Europeans; vigor potions restore both HP and MP",
			sources: [
				"http://www.silkroadforums.com/viewtopic.php?f=4&t=54668",
				"http://www.silkroadforums.com/viewtopic.php?f=4&t=108477",
				"http://www.silkroadforums.com/viewtopic.php?f=29&t=109461"
			],
			era: "iSRO, 2007-2009",
			agreement: "several"
		},
		holds: v => (v.data as { hp: number; mp: number; }[]).every( x => x.hp > 0 && x.mp > 0 )
	},
	{
		id: "items.ammunition",
		topic: "items",
		server: [
			pin( AMMO, "ammunitionSpent", "0f813646768cfbd2" ),
			pin( AMMO, "applyAmmunitionDebit", "4bc56353f8f26e4a" ),
			setting( "SRO_STACK_SIZES" )
		],
		tell: v => {
			const arrows = /arrow=(\d+)/.exec( v.s.SRO_STACK_SIZES )?.[1];
			return `Bows use arrows and crossbows bolts: 1 a normal shot, more for multi-arrow skills; with none left every attack is refused. Arrows stack to ${
				arrows ?? "250"
			} here${arrows ? " (a shard setting; 250 natively)" : ""}. Buy them on every potion trip.`;
		},
		wiki: {
			says: "bows need arrows (sold by the blacksmith) and crossbows bolts",
			sources: [ SRF_NEWBIE_SHOPS, "http://www.silkroadforums.com/viewtopic.php?f=7&t=88910" ],
			era: "iSRO, 2007",
			agreement: "one"
		},
		holds: () => true
	},
	{
		id: "items.durability",
		topic: "items",
		server: [
			c( WEAR, "wearChancePerEvent" ),
			pin( WEAR, "rollEquipmentWear", "addfebd92c79cedd" ),
			pin( DURABILITY, "RepairQuote", "d9561537138596e4" ),
			pin( SKILL_ADMIT, "skillEquipmentRefusal", "ccafdf18e1c87a79" )
		],
		tell: v =>
			`Gear wears in fights: the weapon on attacks, armour when hit, a shield when it blocks, each losing a point ${v.c.wearChancePerEvent}% of the time (accessories never wear). A broken weapon (0 durability) cannot use skills. Repair at the blacksmith or the armour shop before it breaks; a broken item costs extra to repair.`,
		wiki: {
			says:
				"durability drops as you fight; at 0 the item is broken and unusable until repaired at a blacksmith or armour shop",
			sources: [
				"http://www.silkroadforums.com/viewtopic.php?t=20",
				SRF_NEWBIE_SHOPS,
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=16477"
			],
			era: "iSRO, 2006-2007",
			agreement: "several"
		},
		holds: () => true
	},
	{
		id: "items.drop-owner",
		topic: "items",
		server: [ c( GROUND, "OwnerLifetime" ) ],
		tell: v =>
			`A monster's drops are reserved for their owner for ${
				seconds( v.c.OwnerLifetime )
			}; after that anyone may pick them up.`,
		wiki: {
			says: "drops are the killer's for about 20 seconds (one post says 30)",
			sources: [
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=120686",
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=97461"
			],
			era: "iSRO, 2008-2010",
			agreement: "conflict"
		},
		holds: v => v.c.OwnerLifetime === 20000
	},
	{
		id: "items.return-scroll",
		topic: "items",
		server: [
			pin( RETURN_SCROLL, "returnCastAdmission", "161fcde736cc9514" ),
			pin( REBIRTH, "appointedRebirth", "125af9f2cc6e3cfc" ),
			pin( REBIRTH, "defaultRebirthPoint", "0cd9ea9e6c3290dd" )
		],
		data: t => [ 1, 2, 3 ].map( g => Number( itemRow( t, `ITEM_ETC_SCROLL_RETURN_0${g}` )[ITEM_PARAM1] ) ),
		tell: v => {
			const ms = v.data as number[];
			return `A return scroll casts in ${
				ms.map( seconds ).join( ", " )
			} (grades 1-3) and works in a fight: damage does not stop it, death does. It takes you to your recall point (set at a town's teleporter), or your race's main town without one - not the nearest town. Murderers cannot use one.`;
		},
		wiki: {
			says:
				"30 s to cast (a special scroll 10 s); it takes you to your designated return point; murderers cannot use it",
			sources: [
				"http://www.silkroadforums.com/viewtopic.php?f=3&t=103752",
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=63133",
				SRF_FAQ
			],
			era: "iSRO, 2008",
			agreement: "one"
		},
		holds: v => (v.data as number[])[0] === 30000
	},
	// ---------------------------------------------------------------- alchemy
	{
		id: "alchemy.rates",
		topic: "alchemy",
		server: [ setting( "SRO_ALCHEMY_RATES" ), pin( RATES, "requestedReinforceRates", "c745f67d72dc4c61" ) ],
		tell: v =>
			v.s.SRO_ALCHEMY_RATES === "on" ?
				"Reinforcing gear with an elixir succeeds, by the plus it has now: +0 100%, +1 80%, +2 70%, +3 60%, +4 50%, +5 40%, +6 30%, +7 20%, +8 15%, +9 10%, +10 and up 5% (a shard setting). Lucky powder of the item's degree adds to it." :
				"Reinforcing uses the native per-elixir success rates; lucky powder of the item's degree adds to them.",
		wiki: {
			says:
				"one informal test: +1 about 95%, +2 80%, +3 70%, +4 60%, +5 50% with lucky powder; the true rates are unknown",
			sources: [
				"http://www.silkroadforums.com/viewtopic.php?t=61806",
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=124271"
			],
			era: "iSRO, 2007-2010",
			agreement: "one"
		},
		holds: v => v.s.SRO_ALCHEMY_RATES !== "on"
	},
	{
		id: "alchemy.failure",
		topic: "alchemy",
		server: [
			c( REINFORCE, "ReinforceRiskPlus" ),
			c( REINFORCE, "ReinforceDestroyPercent" ),
			c( REINFORCE, "ReinforceAstralFloor" ),
			pin( REINFORCE, "Reinforce", "a586606e132a13a8" )
		],
		tell: v =>
			`A failed reinforce drops the item back to +0 (to +${v.c.ReinforceAstralFloor} with an Astral charge). From +${v.c.ReinforceRiskPlus} a failure also destroys the item ${v.c.ReinforceDestroyPercent}% of the time unless it has an Immortal charge, and otherwise may curse its durability unless it has a Steady charge. Never reinforce gear you cannot afford to lose past +${
				v.c.ReinforceRiskPlus - 1
			} without those charges.`,
		wiki: {
			says:
				"failure resets to +0; Astral keeps +4 when failing from +4 or higher; above +5 a failure can break the item (Immortal prevents it) or cost durability (Steady prevents it)",
			sources: [
				"http://www.silkroadforums.com/viewtopic.php?f=4&t=26415",
				"http://www.silkroadforums.com/viewtopic.php?f=2&t=47953"
			],
			era: "iSRO, 2007-2008",
			agreement: "several"
		},
		holds: v => v.c.ReinforceAstralFloor === 4
	},
	{
		id: "alchemy.elixirs",
		topic: "alchemy",
		server: [
			setting( "SRO_ELIXIR_DROPS_OFF" ),
			setting( "SRO_JANGAN_ALCHEMY_SHOP" ),
			pin( ALCHEMY_SHOP, "janganElixirGoods", "c5b39463b7d92e80" )
		],
		tell: v =>
			`${
				v.s.SRO_ELIXIR_DROPS_OFF === "on" ?
					"Elixirs do not drop from monsters on this server (a shard setting)." :
					"Elixirs drop from monsters."
			}${
				v.s.SRO_JANGAN_ALCHEMY_SHOP === "on" ?
					" The Jangan blacksmith and grocer sell grade B elixirs for 1,000,000 gold each." :
					""
			}`
	},
	// ---------------------------------------------------------------- pvp
	{
		id: "pvp.rules",
		topic: "pvp",
		server: [
			c( SKILL_RELATIONS, "playerCombatMinimumLevel" ),
			c( PK_DRAIN, "murdererDrainRate" ),
			pin( PK_RECORD, "RecordMurder", "c6d3a5aa93c968d0" ),
			pin( RETURN_SCROLL, "returnCastAdmission", "161fcde736cc9514" )
		],
		tell: v =>
			`Players from level ${v.c.playerCombatMinimumLevel} can fight each other outside towns. Killing a player who was not fighting makes you a murderer (red name): penalty points, no return scrolls, ${
				Math.round( v.c.murdererDrainRate * 100 )
			}% of max HP drained each recovery pulse outside safe areas, and a far higher chance to drop items on death. Killing monsters and dying work the points off.`,
		wiki: {
			says:
				"from level 20 player killing makes you a murderer: anyone may kill you, no return scrolls or horses, a higher chance to drop items",
			sources: [ SRF_FAQ ],
			era: "iSRO, 2008",
			agreement: "one"
		},
		holds: v => v.c.playerCombatMinimumLevel === 20
	},
	// ---------------------------------------------------------------- jobs
	{
		id: "jobs.level",
		topic: "jobs",
		server: [ c( JOB, "jobMinLevel" ), c( JOB, "jobFeePerLevel" ) ],
		tell: v =>
			`The trader, hunter and thief jobs open at level ${v.c.jobMinLevel}; joining costs (level - ${v.c.jobMinLevel}) x ${
				n( v.c.jobFeePerLevel )
			} gold.`,
		wiki: {
			says: "jobs open at level 20",
			sources: [
				WIKIPEDIA_2007,
				"http://www.silkroadforums.com/viewtopic.php?f=5&t=35938",
				"http://www.silkroadforums.com/viewtopic.php?f=5&t=4888"
			],
			era: "iSRO, 2006-2008",
			agreement: "several"
		},
		holds: v => v.c.jobMinLevel === 20
	},
	// ---------------------------------------------------------------- masteries
	{
		id: "masteries.imbue",
		topic: "masteries",
		server: [
			pin( IMBUE, "parseSkillImbue", "41e77b3fc8173d50" ),
			pin( EFFECTS, "apply", "058704adc91f87d1" )
		],
		data: t =>
			[ 273, 274, 275 ].map( m => ({
				mastery: masteryName( m ),
				line: masteryLines( t, m, [ "GIGONGTA" ] )[0]
			}) ),
		tell: v => {
			const lines = v.data as { mastery: string; line: Line; }[];
			return `Cold, Lightning and Fire each have an imbue that adds elemental damage to every attack: ${
				lines.map( x => `${x.mastery} ${lineText( x.line, "imbue" )}` ).join( "; " )
			}. Only one imbue can be active: another is refused until the first ends. Keep the build's one up in fights.`;
		},
		wiki: {
			says: "imbues do not stack; Fire, Cold and Lightning have them",
			sources: [
				"http://www.silkroadforums.com/viewtopic.php?f=7&t=5131",
				"https://sro4all.wordpress.com/category/chinese-builds/"
			],
			era: "iSRO 2006 and 2011 build guides",
			agreement: "several"
		},
		holds: v => (v.data as { line: Line; }[]).every( x => x.line.level !== undefined )
	},
	masteryFact( {
		id: "masteries.bicheon",
		mastery: 257,
		parts: [ "SMASH", "CHAIN", "SHIELD", "KNOCKDOWN", "DOWNATTACK", "STUN" ],
		tell: lines =>
			`Bicheon (sword or blade, with a shield): ${lineText( line( lines, "SMASH" ), "first attack" )}, ${
				lineText( line( lines, "CHAIN" ), "chains" )
			}, ${lineText( line( lines, "SHIELD" ), "a shield defence buff" )}, ${
				lineText( line( lines, "KNOCKDOWN" ), "knockdown" )
			} and ${lineText( line( lines, "DOWNATTACK" ), "down attack" )}. ${
				line( lines, "STUN" ).level === undefined ? "Bicheon has no stun; stuns belong to Heuksal." : ""
			}`,
		wiki: {
			says: "Bicheon knocks monsters down, then down-attack (stab) chains follow",
			sources: [ "http://www.silkroadforums.com/viewtopic.php?t=43909", SROWAY_DAMAGE ],
			era: "iSRO 2007 and private-server guides",
			agreement: "several"
		},
		holds: lines =>
			line( lines, "KNOCKDOWN" ).level !== undefined && line( lines, "DOWNATTACK" ).level !== undefined
	} ),
	masteryFact( {
		id: "masteries.heuksal",
		mastery: 258,
		parts: [ "PIERCE", "SPIN", "FRONTAREA", "STUN", "ROUNDAREA" ],
		tell: lines =>
			`Heuksal (spear or glaive): ${lineText( line( lines, "PIERCE" ), "first attack" )}, ${
				lineText( line( lines, "SPIN" ), "an area spin" )
			}, ${lineText( line( lines, "FRONTAREA" ), "a frontal area attack" )}, ${
				lineText( line( lines, "STUN" ), "stun" )
			} and ${lineText( line( lines, "ROUNDAREA" ), "a round area attack" )}. Good against crowds.`,
		wiki: {
			says: "Heuksal stuns and has area attacks",
			sources: [ "http://www.silkroadforums.com/viewtopic.php?f=5&t=95919", SROWAY_DAMAGE ],
			era: "iSRO 2008 and private-server guides",
			agreement: "several"
		},
		holds: lines => line( lines, "STUN" ).level !== undefined && line( lines, "SPIN" ).level !== undefined
	} ),
	masteryFact( {
		id: "masteries.pacheon",
		mastery: 259,
		parts: [ "CRITICAL", "CHAIN", "AREA", "POWER" ],
		tell: lines =>
			`Pacheon (bow): ${lineText( line( lines, "CRITICAL" ), "first attack" )}, ${
				lineText( line( lines, "CHAIN" ), "multi-arrow combos" )
			}, ${lineText( line( lines, "AREA" ), "an area shot" )}, ${
				lineText( line( lines, "POWER" ), "a strong single shot" )
			}. Every shot uses arrows.`,
		wiki: {
			says: "Pacheon is the bow mastery, with the longest range and arrow combos",
			sources: [ SROWAY_DAMAGE, "http://gguides.weebly.com/the-leveling-system-and-class-guide.html" ],
			era: "iSRO and private-server guides",
			agreement: "several"
		},
		holds: lines => line( lines, "CHAIN" ).level !== undefined
	} ),
	masteryFact( {
		id: "masteries.cold",
		mastery: 273,
		parts: [ "GIGONGTA", "GANGGI", "GIGONGJANG", "SHIELD", "BINGPAN" ],
		tell: lines =>
			`Cold: ${lineText( line( lines, "GIGONGTA" ), "imbue" )}, ${
				lineText( line( lines, "GANGGI" ), "a defence buff" )
			}, ${lineText( line( lines, "GIGONGJANG" ), "a slowing attack" )}, ${
				lineText( line( lines, "SHIELD" ), "Snow Shield" )
			} and ${lineText( line( lines, "BINGPAN" ), "an area freeze" )}. A defensive second mastery.`,
		wiki: {
			says: "Cold slows and freezes, has Snow Shield and defence buffs",
			sources: [ SROWAY_DAMAGE, "https://sro4all.wordpress.com/category/chinese-builds/" ],
			era: "iSRO and private-server guides",
			agreement: "several"
		},
		holds: lines => line( lines, "SHIELD" ).level !== undefined && line( lines, "GIGONGJANG" ).level !== undefined
	} ),
	masteryFact( {
		id: "masteries.lightning",
		mastery: 274,
		parts: [ "GIGONGTA", "GWANTONG", "GYEONGGONG", "CHUNDUNG", "STORM" ],
		// The lion shouts are Lightning's first attack, the one builds level
		// with until Wolf's Thunderbolt: left out, the fact read as if
		// Lightning had no attack before 30 (playtest, 2026-11-27).
		tell: lines =>
			`Lightning: ${lineText( line( lines, "GIGONGTA" ), "imbue" )}; ${
				lineText( line( lines, "GWANTONG" ), "a piercing buff" )
			}; ${lineText( line( lines, "GYEONGGONG" ), "a speed buff" )}; ${
				lineSteps( line( lines, "CHUNDUNG" ), "lion-shout attacks (its first attacks)" )
			}; ${lineSteps( line( lines, "STORM" ), "area thunderbolts" )}.`,
		wiki: {
			says: "Lightning has area attacks and speed buffs; its imbue spreads to nearby monsters",
			sources: [ SROWAY_DAMAGE, "https://sro4all.wordpress.com/category/chinese-builds/" ],
			era: "iSRO and private-server guides",
			agreement: "several"
		},
		holds: lines =>
			line( lines, "STORM" ).level !== undefined && line( lines, "GYEONGGONG" ).level !== undefined &&
			line( lines, "CHUNDUNG" ).level !== undefined
	} ),
	masteryFact( {
		id: "masteries.fire",
		mastery: 275,
		parts: [ "GIGONGTA", "SHIELD", "GONGUP", "GANGGI", "GIGONGSUL" ],
		tell: lines =>
			`Fire: ${lineText( line( lines, "GIGONGTA" ), "imbue" )}, ${
				lineText( line( lines, "SHIELD" ), "Fire Shield" )
			}, ${lineText( line( lines, "GONGUP" ), "an attack buff" )}, ${
				lineText( line( lines, "GANGGI" ), "fire protection" )
			} and ${
				lineSteps( line( lines, "GIGONGSUL" ), "ranged flame attacks" )
			}. The usual second mastery for damage.`,
		wiki: {
			says: "Fire has the strongest imbue and the highest damage",
			sources: [
				"https://sro4all.wordpress.com/category/chinese-builds/",
				"http://silkroad2all.blogspot.com/2011/06/guidethe-massive-chinese-int-based.html"
			],
			era: "build guides, 2011",
			agreement: "several"
		},
		holds: lines => line( lines, "GIGONGTA" ).level !== undefined
	} ),
	masteryFact( {
		id: "masteries.force",
		mastery: 276,
		parts: [ "SELFHEAL", "CURE", "HEAL", "RESURRECTION", "CUREAREA" ],
		tell: lines =>
			`Force: ${lineText( line( lines, "SELFHEAL" ), "self heal" )}, ${
				lineText( line( lines, "CURE" ), "cure" )
			}, ${lineText( line( lines, "HEAL" ), "heal another" )}, ${
				lineText( line( lines, "RESURRECTION" ), "resurrection" )
			} and ${
				lineText( line( lines, "CUREAREA" ), "an area cure" )
			}. A support mastery: slow alone, strong in a party.`,
		wiki: {
			says: "Force heals, cures and resurrects",
			sources: [ SROWAY_DAMAGE, "http://www.silkroadforums.com/viewtopic.php?f=7&t=119955" ],
			era: "iSRO 2010 and private-server guides",
			agreement: "several"
		},
		holds: lines => line( lines, "RESURRECTION" ).level !== undefined && line( lines, "HEAL" ).level !== undefined
	} )
];

/*
================
masteryFact

A Chinese mastery's skill lines read from skilldata: which kinds of skill
it has and the mastery level each opens at, judged against what the
guides say the mastery is for.
================
*/
interface MasteryFactDef {
	readonly id: string;
	readonly mastery: number;
	// Codename parts of the skill lines to read (SKILL_CH_FIRE_SHIELD_A_01 -> "SHIELD").
	readonly parts: readonly string[];
	readonly tell: ( lines: readonly Line[] ) => string;
	readonly wiki: NonNullable<FactDef["wiki"]>;
	readonly holds: ( lines: readonly Line[] ) => boolean;
}

function masteryFact( def: MasteryFactDef ): FactDef {
	return {
		id: def.id,
		topic: "masteries",
		data: t => masteryLines( t, def.mastery, def.parts ),
		tell: v => def.tell( v.data as Line[] ).trim(),
		wiki: def.wiki,
		holds: v => def.holds( v.data as Line[] )
	};
}
