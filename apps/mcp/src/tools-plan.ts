/*
===========================================================================

tools-plan.ts - the commander's tools: hunts, playbook rules, goals, party

Everything here sets something the runtime then carries out on its own:
a hunt plan, the potion rule, the playbook, a goal with a stopwatch, a
player to follow. Playbook and plan are saved per character.

===========================================================================
*/
import { z } from "zod";
import { fail, fmtPoint, guard, ok, requireAlive, requireWorld, type Ctx } from "./context";
import { describeRule, validateRules, type Rule } from "./rules";
import { describeGoal, formatDuration, type HuntPlan, type Runtime } from "./runtime";
import { inTown } from "./actions";
import { fightsGiants } from "./builds";
import { savedBuild } from "./growth";
import { resumedPlan } from "./runtime-stay";
import type { HeadlessClient } from "./client";
import { distance, type WorldPoint } from "./geo";
import { zoneName } from "./names";
import { noticeMark } from "./notices";
import { deathsAround, sharedTrouble } from "./runtime-escape";
import { newWay } from "./runtime-walk";
import { within } from "./areas";
import { loadAtlas } from "./tools-guide";
import { traveller } from "./travel";
import { askStrongOnWay } from "./way-danger";

// Planning the way for the warning may take this long.
const WAY_MS = 3000;

/*
================
wayWarning

A line for the hunt's start when strong monsters stand by the road to its
field (way-danger.ts); nothing when the road is clear or not known soon.
================
*/
async function wayWarning(
	ctx: Ctx,
	c: HeadlessClient,
	rt: Runtime,
	here: WorldPoint,
	plan: HuntPlan,
	level: number
): Promise<string> {
	try {
		const way = await within( rt.journeys.plan( here, plan.center, traveller( c ) ), WAY_MS );
		const from = way?.via ? way.via.to.arrival : here;
		const strong = await askStrongOnWay( ctx.nav, await loadAtlas( c ), from, {
			level,
			goal: plan.center,
			radius: plan.radius
		} );
		return strong ?
			` WARNING: the way there passes ${strong.name} Lv ${strong.level} around ${fmtPoint( strong.at )}, ${
				strong.level - level
			} levels over you: a walk among them kills. Choose another field (sro_guide topic=hunt) unless HP and potions are full.` :
			"";
	} catch {
		return "";
	}
}

// Ranks a hunt may take on besides ordinary monsters.
const RANKS = [
	"champion",
	"giant",
	"elite",
	"strong elite",
	"unique",
	"titan",
	"party",
	"party champion",
	"party giant"
] as const;
const SCOREBOARD_ROWS = 10;
// The server's party formation check: a proposer below this level cannot form.
const PARTY_FORM_LEVEL = 5;
// A cancelled errand gets this long to end before a new hunt is refused.
const CANCEL_WAIT_MS = 20000;
// A pinned hunt asked for where this many deaths lie (deathsAround) needs
// force.
const PINNED_DEATHS = 2;

const condition = z.object( {
	hp_below: z.number().min( 0 ).max( 100 ).optional().describe( "HP percent below" ),
	hp_above: z.number().min( 0 ).max( 100 ).optional(),
	mp_below: z.number().min( 0 ).max( 100 ).optional(),
	hp_potions_below: z.number().int().min( 0 ).optional().describe( "HP-recovering items in the bag below" ),
	mp_potions_below: z.number().int().min( 0 ).optional(),
	item_below: z.object( { name: z.string(), count: z.number().int().min( 0 ) } ).optional(),
	free_slots_below: z.number().int().min( 0 ).optional(),
	level_at_least: z.number().int().optional(),
	gold_at_least: z.number().int().optional(),
	players_within: z.number().positive().max( 60 ).optional().describe( "Another player within this many units" ),
	strong_within: z.number().positive().max( 60 ).optional().describe(
		"A giant/elite/unique/titan monster within this many units"
	),
	monsters_at_least: z.object( { count: z.number().int().positive(), radius: z.number().positive().max( 60 ) } )
		.optional(),
	dead: z.boolean().optional(),
	hunting: z.boolean().optional(),
	event: z.string().optional().describe(
		"An event of this kind happened since the last check (e.g. death, revived, level-up, chat)"
	)
} ).strict();

const action = z.discriminatedUnion( "action", [
	z.object( { action: z.literal( "stop_hunt" ) } ),
	z.object( { action: z.literal( "resume_hunt" ) } ),
	z.object( {
		action: z.literal( "restock" ),
		npc: z.string().default( "Herbalist" ),
		item: z.string(),
		quantity: z.number().int().positive().max( 500 )
	} ),
	z.object( { action: z.literal( "repair" ), npc: z.string().optional() } ),
	z.object( { action: z.literal( "use_item" ), name: z.string() } ),
	z.object( { action: z.literal( "cast" ), skill: z.union( [ z.number().int(), z.string() ] ) } ),
	z.object( { action: z.literal( "move" ), x: z.number(), y: z.number() } ),
	z.object( { action: z.literal( "revive" ), where: z.enum( [ "town", "here" ] ).optional() } ),
	z.object( { action: z.literal( "chat" ), text: z.string().min( 1 ).max( 120 ) } ),
	z.object( { action: z.literal( "notify" ), text: z.string().min( 1 ).max( 200 ) } ),
	z.object( { action: z.literal( "berserk" ) } ),
	z.object( { action: z.literal( "logout" ) } )
] );

const rule = z.object( {
	name: z.string().min( 1 ).max( 40 ),
	when: condition,
	do: action,
	cooldown_s: z.number().min( 3 ).max( 86400 ).optional(),
	enabled: z.boolean().optional()
} );

export function registerPlanTools( ctx: Ctx ) {
	const { server } = ctx;

	server.registerTool(
		"sro_hunt_start",
		{
			title: "Start hunting",
			description:
				"Hand grinding to the runtime: it picks monsters inside the area (skipping ones too strong, of excluded ranks, or already fought by another player), keeps buffs up, fights with the skill rotation (falling back to normal attacks), loots and drinks potions at game speed. Use resume=true to restart the last plan. Follow it with sro_wait.",
			inputSchema: {
				resume: z.boolean().default( false ).describe(
					"Reuse the last (saved) hunt plan; other fields are ignored"
				),
				radius: z.number().positive().max( 300 ).default( 50 ).describe(
					"Hunting area radius around the centre"
				),
				center_x: z.number().optional().describe( "Default: current position" ),
				center_y: z.number().optional(),
				targets: z.array( z.string() ).default( [] ).describe(
					"Only monsters whose name contains one of these (empty: any)"
				),
				avoid: z.array( z.string() ).default( [] ).describe(
					"Never attack monsters whose name contains one of these"
				),
				skills: z.array( z.union( [ z.number().int(), z.string() ] ) ).default( [] ).describe(
					"Attack skills in priority order, by id or name"
				),
				buffs: z.array( z.union( [ z.number().int(), z.string() ] ) ).default( [] ).describe(
					"Self buffs to keep active, by id or name. Empty (the default): the learned imbue and buffs are kept up"
				),
				loot: z.boolean().default( true ),
				loot_radius: z.number().positive().max( 100 ).default( 25 ),
				max_level_above: z.number().int().min( 0 ).max( 20 ).default( 3 ).describe(
					"Skip monsters more than this many levels above you"
				),
				ranks: z.array( z.enum( RANKS ) ).optional().describe(
					'Monster ranks allowed besides ordinary ones. Left out: champion, and giant and party giant too for any character with a saved build (owner, 2026-11-30: giants pay more). Pass ["champion"] to leave giants alone'
				),
				avoid_contested: z.boolean().default( true ).describe( "Leave monsters another player is fighting" ),
				stay: z.boolean().default( false ).describe(
					"Keep to this area even when its monsters fall 3 levels below you or it stays thin. By default the hunt then moves itself to a better area a walk reaches (never while targets are named)"
				),
				force: z.boolean().default( false ).describe(
					"Pin (stay or targets) a field where characters died lately all the same"
				),
				stop_at_level: z.number().int().optional(),
				max_minutes: z.number().positive().optional()
			}
		},
		guard( async ( a: {
			resume: boolean;
			radius: number;
			center_x?: number;
			center_y?: number;
			targets: string[];
			avoid: string[];
			skills: (number | string)[];
			buffs: (number | string)[];
			loot: boolean;
			loot_radius: number;
			max_level_above: number;
			ranks?: string[];
			avoid_contested: boolean;
			stay: boolean;
			force: boolean;
			stop_at_level?: number;
			max_minutes?: number;
		} ) => {
			const { c, rt } = requireAlive( ctx );
			if ( !a.resume ) rt.replaceWalk();
			await rt.settleCancelled( CANCEL_WAIT_MS );
			if ( rt.task ) {
				return fail(
					`Busy with ${rt.task.name}; the hunt resumes after it. sro_hunt_stop cancels it to start another plan.`
				);
			}
			if ( a.resume ) {
				// The runtime is choosing another area itself: resume went back to
				// the one it left, into the pack that held the way (playtest,
				// 2026-11-30).
				if ( rt.watch.moving && !rt.hunting() ) {
					return ok(
						"The runtime is choosing the next area itself (it left the last one for a reason) and starts the hunt there in a few seconds: sro_wait until task,hunt."
					);
				}
				if ( !rt.lastPlan ) return fail( "There is no saved hunt plan yet." );
				const saved = await resumedPlan( c, rt.lastPlan, c.gameplay?.progression?.level ?? 1 );
				newWay( rt );
				rt.startHunt( saved.plan );
				return ok(
					`Resumed the last hunt around ${fmtPoint( saved.plan.center )}, radius ${saved.plan.radius}.${
						saved.note ? ` ${saved.note}.` : ""
					}`
				);
			}
			const here = c.localPosition();
			if ( !here ) return fail( "Own position is not known yet." );
			// A hunt around the town spawn walked its 50 units for four
			// minutes and met nothing (playtest, 2026-11-29).
			if ( a.center_x === undefined && !a.targets.length && inTown( c ) ) {
				return fail(
					"You are in a town: there is nothing to hunt around you. Take center_x, center_y and radius from sro_guide topic=hunt (or name targets, or resume=true for the saved hunt)."
				);
			}
			const unknown: string[] = [];
			const resolve = ( list: (number | string)[] ) =>
				list.flatMap( s => {
					const id = rt.resolveSkill( s );
					if ( id === undefined ) unknown.push( String( s ) );
					return id === undefined ? [] : [ id ];
				} );
			const skills = resolve( a.skills ), buffs = resolve( a.buffs );
			const ranks = a.ranks ??
				(fightsGiants( savedBuild( ctx.store, rt.character ) ) ?
					[ "champion", "giant", "party giant" ] :
					[ "champion" ]);
			const center = a.center_x !== undefined && a.center_y !== undefined ?
				{ x: a.center_x, y: a.center_y, dungeon: false } :
				here.point;
			// A pinned hunt skips the area's danger checks: one level-54 hybrid
			// was pinned back to a field with seven deaths and died five more
			// times there (playtest, 2026-11-30).
			const deaths = deathsAround( sharedTrouble( rt ), center, a.radius, Date.now() );
			if ( (a.stay || a.targets.length) && deaths.length >= PINNED_DEATHS && !a.force ) {
				return fail(
					`${deaths.length} deaths around ${fmtPoint( center )} in the last hour (${
						[ ...new Set( deaths.map( s => s.who ) ) ].join( ", " )
					}). Pinned there (stay or targets), the hunt never leaves it. Start without stay so it moves itself, choose another field (sro_guide topic=hunt), or pass force=true to pin it anyway.`
				);
			}
			const plan: HuntPlan = {
				targets: a.targets,
				avoid: a.avoid,
				radius: a.radius,
				center,
				skills,
				buffs,
				loot: a.loot,
				lootRadius: a.loot_radius,
				stopAtLevel: a.stop_at_level,
				maxMinutes: a.max_minutes,
				maxLevelAbove: a.max_level_above,
				ranks,
				avoidContested: a.avoid_contested,
				stay: a.stay
			};
			newWay( rt );
			rt.startHunt( plan );
			// A full-INT build's ceiling is the runtime's (int-farm.ts): "up to 3
			// above" was read as the rule (playtest, 2026-11-30).
			const level = c.gameplay?.progression?.level;
			const window = level ? rt.farmWindowNow( level ) : undefined;
			const ceiling = window?.capped && level ?
				`monsters up to Lv ${level + window.above} (a full-INT build farms at or below its level)` :
				`up to ${a.max_level_above} levels above you`;
			return ok(
				`Hunting within ${a.radius} of ${fmtPoint( center )} with ${
					skills.length ?
						`skills [${skills.join( ", " )}]` :
						"your learned attack skills (chosen automatically)"
				}${
					buffs.length ?
						`, buffs [${buffs.join( ", " )}]` :
						""
				}; ${ceiling}; ranks: ordinary${ranks.length ? `, ${ranks.join( ", " )}` : ""}${
					unknown.length ? `. Unknown skills ignored: ${unknown.join( ", " )}` : ""
				}.${level ? await wayWarning( ctx, c, rt, here.point, plan, level ) : ""}`
			);
		} )
	);

	server.registerTool(
		"sro_hunt_stop",
		{
			title: "Stop hunting",
			description:
				"Stop the hunting (or following) behaviour. The plan stays saved for sro_hunt_start resume=true.",
			inputSchema: {}
		},
		guard( async () => {
			const { rt } = requireWorld( ctx );
			rt.stopHunt( "asked to stop" );
			const name = rt.task?.name;
			const cancelled = rt.cancelTask( "asked to stop" );
			rt.follow = null;
			// The next call finds the character free: a repair asked right after
			// was refused as busy with the walk just stopped (play, 2026-11-29).
			if ( cancelled ) await rt.settleCancelled( CANCEL_WAIT_MS );
			const running = cancelled && rt.task ? ` The walk (${name}) stops at its next leg.` : "";
			return ok( `Stopped.${running}` );
		} )
	);

	server.registerTool(
		"sro_autopotion",
		{
			title: "Auto-potion rule",
			description:
				"Set when the runtime drinks HP/MP potions on its own (percent thresholds). Saved with the playbook.",
			inputSchema: {
				enabled: z.boolean().default( true ),
				hp_below: z.number().min( 0 ).max( 100 ).optional().describe( "HP percent; left out: unchanged" ),
				mp_below: z.number().min( 0 ).max( 100 ).optional().describe( "MP percent; left out: unchanged" ),
				// The short names a model reaches for: "hp=75" was dropped and
				// reset the line to 50 (playtest, 2026-11-30).
				hp: z.number().min( 0 ).max( 100 ).optional().describe( "same as hp_below" ),
				mp: z.number().min( 0 ).max( 100 ).optional().describe( "same as mp_below" )
			}
		},
		guard( ( a: { enabled: boolean; hp_below?: number; mp_below?: number; hp?: number; mp?: number; } ) => {
			const { rt } = requireWorld( ctx );
			const hpBelow = a.hp_below ?? a.hp ?? rt.potion.hpBelow, mpBelow = a.mp_below ?? a.mp ?? rt.potion.mpBelow;
			rt.setPotion( { enabled: a.enabled, hpBelow, mpBelow } );
			return ok( `Auto-potion ${a.enabled ? `on: HP<${hpBelow}%, MP<${mpBelow}%` : "off"}.` );
		} )
	);

	server.registerTool(
		"sro_rules",
		{
			title: "Read the playbook",
			description:
				"Show the character's playbook rules in plain words, plus the action and condition vocabulary.",
			inputSchema: {},
			annotations: { readOnlyHint: true }
		},
		guard( () => {
			const { rt } = requireWorld( ctx );
			const lines = rt.rules.length ? rt.rules.map( r => `- ${describeRule( r )}` ) : [ "(no rules)" ];
			return ok( [
				...lines,
				"",
				"Conditions (all must hold): hp_below, hp_above, mp_below (percent); hp_potions_below, mp_potions_below, item_below {name,count}, free_slots_below; level_at_least, gold_at_least; players_within, strong_within (units); monsters_at_least {count,radius}; dead, hunting (true/false); event (kind).",
				"Actions: stop_hunt, resume_hunt, restock {npc,item,quantity}, repair {npc}, use_item {name}, cast {skill}, move {x,y}, revive {where}, chat {text}, notify {text}, berserk (fire a full gauge), logout."
			].join( "\n" ) );
		} )
	);

	server.registerTool(
		"sro_rules_set",
		{
			title: "Write the playbook",
			description:
				'Replace the character\'s playbook with these rules (saved, reloaded on the next connect). The runtime checks them several times a second; each rule fires at most once per cooldown_s (default 15, chat at least 60). Example: {"name":"restock","when":{"hp_potions_below":3},"do":{"action":"restock","npc":"Herbalist","item":"Vigor Recovery Herb","quantity":20}}.',
			inputSchema: { rules: z.array( rule ).max( 32 ) }
		},
		guard( ( { rules }: { rules: Rule[]; } ) => {
			const { rt } = requireWorld( ctx );
			const problems = validateRules( rules );
			if ( problems.length ) return fail( `Playbook not saved:\n${problems.map( p => `- ${p}` ).join( "\n" )}` );
			rt.setRules( rules );
			return ok(
				`Playbook saved with ${rules.length} rules:\n${rules.map( r => `- ${describeRule( r )}` ).join( "\n" )}`
			);
		} )
	);

	server.registerTool(
		"sro_goal",
		{
			title: "Goals and scoreboard",
			description:
				'Set a goal with a stopwatch (reach a level, kill N monsters, earn N gold); a "goal" event fires when it is met and the time goes on the scoreboard. Without arguments: current goals and the best times.',
			inputSchema: {
				kind: z.enum( [ "level", "kills", "gold" ] ).optional(),
				target: z.number().int().positive().optional()
			}
		},
		guard( ( a: { kind?: "level" | "kills" | "gold"; target?: number; } ) => {
			const { rt } = requireWorld( ctx );
			if ( a.kind && a.target ) {
				const goal = rt.addGoal( a.kind, a.target );
				return ok( `Goal set: ${describeGoal( goal )} (now ${rt.goalProgress( goal )}).` );
			}
			const current = rt.goals.map( g =>
				`- ${describeGoal( g )}: ${rt.goalProgress( g )}/${g.target}, ${
					formatDuration( Math.round( (Date.now() - g.startedAt) / 1000 ) )
				} so far`
			);
			const best = ctx.store.scoreboard().sort( ( x, y ) => x.seconds - y.seconds ).slice( 0, SCOREBOARD_ROWS )
				.map( s =>
					`- ${s.goal}: ${formatDuration( s.seconds )} by ${s.character} (${s.finishedAt.slice( 0, 10 )})`
				);
			return ok( `Goals:\n${current.join( "\n" ) || "(none)"}\nScoreboard:\n${best.join( "\n" ) || "(empty)"}` );
		} )
	);

	server.registerTool(
		"sro_follow",
		{
			title: "Follow a player",
			description:
				"Stay within `distance` units of a player (e.g. your party leader or another AI character). Stops any hunt; sro_hunt_stop ends following.",
			inputSchema: { name: z.string(), distance: z.number().min( 1 ).max( 30 ).default( 4 ) }
		},
		guard( ( a: { name: string; distance: number; } ) => {
			const { rt } = requireAlive( ctx );
			// Following replaces whatever the character was walking to.
			const cancelled = rt.cancelTask( "following instead" ) ? " (the running walk stops at its next leg)" : "";
			rt.setFollow( a.name, a.distance );
			return ok( `Following ${a.name} at ${a.distance} units${cancelled}.` );
		} )
	);

	server.registerTool(
		"sro_party",
		{
			title: "Party",
			description:
				"status: members and any pending invitation. invite {name}: invite a player in sight (the game only lets a character of level 5 or more form a party; meet first, the game sends nothing to a player out of sight). allow {name}: accept that player's party invitations at once, as they come (an invitation lapses within seconds). accept / decline: answer an invitation. leave: leave the party.",
			inputSchema: {
				action: z.enum( [ "status", "invite", "allow", "accept", "decline", "leave" ] ).default( "status" ),
				name: z.string().optional()
			}
		},
		guard(
			async ( a: { action: "status" | "invite" | "allow" | "accept" | "decline" | "leave"; name?: string; } ) => {
				const { c, rt } = requireWorld( ctx );
				const social = c.gameplay?.social;
				switch ( a.action ) {
					case "allow":
						if ( !a.name ) return fail( "allow needs a name." );
						c.partners.add( a.name.toLowerCase() );
						return ok(
							`${a.name}'s party invitations are accepted at once from now on (this session). Partners: ${
								[ ...c.partners ].join( ", " )
							}.`
						);
					case "invite": {
						if ( !a.name ) return fail( "invite needs a name." );
						const level = c.gameplay?.progression?.level ?? 0;
						if ( !social?.members.length && level < PARTY_FORM_LEVEL ) {
							return fail(
								`Forming a party needs level ${PARTY_FORM_LEVEL} (you are ${level}). Ask a higher-level player to invite you instead.`
							);
						}
						// The game sends an invitation only to a player in sight, and
						// says nothing otherwise: "Invited" was reported for two AIs
						// a map apart, five times (playtest, 2026-11-30).
						const name = a.name.toLowerCase();
						if ( !c.tracked().some( e => e.kind === "player" && e.name.toLowerCase() === name ) ) {
							return fail(
								`${a.name} is not in sight, and the game sends no invitation then. Meet first (the same town spot, e.g. its Herbalist), then invite; or sro_party allow ${a.name} and let them invite you.`
							);
						}
						c.partners.add( name );
						const noticesBefore = noticeMark( c );
						c.command( {
							kind: "party-invite-named",
							name: a.name,
							options: social?.members.length ? social.options : 0
						} );
						const answered = await c.sleepUntil(
							() =>
								!!c.gameplay?.social?.error ||
								noticeMark( c ) > noticesBefore,
							2000
						);
						const refusal = c.gameplay?.social?.error;
						if ( refusal ) return fail( `The invitation was refused: ${refusal}` );
						if ( !answered ) {
							return fail( `The invitation to ${a.name} did not go out; try again in a moment.` );
						}
						return ok(
							`Invited ${a.name}; it lapses within seconds unless they accept (sro_party allow ${
								social?.localName ?? "<your name>"
							} on their side accepts at once).`
						);
					}
					case "accept":
					case "decline":
						if ( !social?.invitation ) return fail( "There is no pending invitation." );
						// Consent answers whatever invitation is current: only party
						// invitations (types 2 and 3) may be accepted here. A trade
						// (1), guild (5), union (6) or guild war (10) is declined or
						// left to its own tool.
						if ( a.action === "accept" && ![ 2, 3 ].includes( social.invitation.type ) ) {
							return fail(
								`That invitation is not a party invitation (type ${social.invitation.type}); sro_party only accepts parties. Decline it, or ask the player.`
							);
						}
						c.command( { kind: "social-consent", accept: a.action === "accept" } );
						await c.sleepUntil( () => !c.gameplay?.social?.invitation, 3000 );
						return ok( a.action === "accept" ? "Accepted." : "Declined." );
					case "leave":
						c.command( { kind: "party-leave" } );
						return ok( "Left the party." );
					default: {
						const members = social?.members ?? [];
						const invite = social?.invitation ?
							`Pending invitation (type ${social.invitation.type}) from gid ${social.invitation.gid}; answer with accept or decline.` :
							"No pending invitation.";
						const here = c.localPosition()?.point;
						const list = members.map( m => {
							const at = rt.partyMemberAt( m.name );
							const where = at ?
								` at (${at.x.toFixed( 0 )}, ${at.y.toFixed( 0 )}) ${zoneName( m.region ) ?? ""}${
									here && m.name !== social?.localName ?
										`, ${distance( here, at ).toFixed( 0 )}u away` :
										""
								}` :
								"";
							return `- ${m.name} Lv${m.level}${m.id === social?.leader ? " (leader)" : ""}${where}`;
						} ).join( "\n" );
						return ok( `${members.length ? `Party:\n${list}` : "Not in a party."}\n${invite}` );
					}
				}
			}
		)
	);
}
