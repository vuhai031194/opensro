/*
===========================================================================

tools-job.ts - the job system: trader, hunter, thief

sro_job joins or leaves a job guild, takes the alias the job needs, and
puts the job suit on or off (wearing it turns job PvP on: owner decision
2026-11-27 allows the AI to PvP). sro_trade runs a trader's or thief's
cargo: a transport from the stable, goods bought straight into it at a
specialty trader, sold at another town's (or at the stolen-goods
dealer). The server's rules decide; refusals come back as its notices.

===========================================================================
*/
import { z } from "zod";
import type { CosRecord, InventoryItem } from "@/engine/contracts/gameplay";
import { itemEquipmentOverlay } from "@/engine/foundation/ui/item-equipment-overlay";
import { BAG_FIRST_SLOT, closeNpc, goToNpc, openShop } from "./actions";
import type { HeadlessClient } from "./client";
import { fail, guard, ok, requireWorld, type Ctx, pauseHunt } from "./context";
import { distance, toWorld, type WorldPoint } from "./geo";
import { codenameForRef, nameForCodename, places, text } from "./names";
import { noticeMark, noticesSince } from "./notices";

const JOBS = { trader: 1, thief: 2, hunter: 3 } as const;
type JobName = keyof typeof JOBS;
const JOB_NAMES: Record<number, string> = { 1: "trader", 2: "thief", 3: "hunter" };

const GUILD_NPCS: Record<JobName, readonly string[]> = {
	trader: [ "NPC_CH_DOCTOR", "NPC_WC_DOCTOR", "NPC_KT_DESIGNER", "NPC_CA_MERCHANT", "NPC_EU_MERCHANT" ],
	hunter: [ "NPC_CH_GENARAL_SW", "NPC_WC_GENARAL_SW", "NPC_KT_MINISTER", "NPC_CA_HUNTER", "NPC_EU_HUNTER" ],
	thief: [ "NPC_TD_THIEF_SELL" ]
};
const SPECIALTY_NPCS = [ "NPC_CH_SPECIAL", "NPC_WC_SPECIAL", "NPC_KT_SPECIAL", "NPC_CA_SPECIAL", "NPC_EU_SPECIAL" ];
const STOLEN_GOODS_NPC = "NPC_TD_THIEF_BUY";
const STABLE_NPCS = [ "NPC_CH_HORSE", "NPC_WC_HORSE", "NPC_KT_HORSE", "NPC_CA_HORSE", "NPC_EU_HORSE" ];

const JOB_MIN_LEVEL = 20;
const JOB_FEE_PER_LEVEL = 5000;
const SUIT_SLOT = 8;
const TRANSPORT_BAND = 2;
const GOODS_STACK = 40;
const WAIT_MS = 6000;
const DRESS_WAIT_MS = 15000;

function nearestOf( c: HeadlessClient, codenames: readonly string[] ): string | undefined {
	const here = c.localPosition()?.point;
	const known = places.filter( p => codenames.includes( p.codename ) );
	if ( !known.length ) return undefined;
	if ( !here ) return known[0].codename;
	return known.sort( ( a, b ) =>
		distance( here, toWorld( a.regionId, a.x, a.z ) ) - distance( here, toWorld( b.regionId, b.x, b.z ) )
	)[0].codename;
}

function lastNotice( c: HeadlessClient, from: number ): string {
	const rows = noticesSince( c, from ) as unknown as Record<string, unknown>[];
	const words = rows.map( n => {
		const key = typeof n.key === "string" ? n.key : "";
		return (typeof n.text === "string" && n.text) || (key && (text( key ) ?? key)) || "";
	} ).filter( Boolean );
	return words.at( -1 ) ?? "";
}

function transport( c: HeadlessClient ): CosRecord | undefined {
	return (c.gameplay?.cosRecords ?? []).find( r => r.band === TRANSPORT_BAND && !r.dead );
}

function suitWorn( c: HeadlessClient ): InventoryItem | undefined {
	return (c.gameplay?.inventory ?? []).find( i => i.slot === SUIT_SLOT );
}

function jobText( c: HeadlessClient ): string {
	const j = c.gameplay?.job;
	const t = transport( c );
	const lines = [
		j?.type && JOB_NAMES[j.type] ?
			`Job: ${JOB_NAMES[j.type]} grade ${j.grade}, job EXP ${j.exp}, alias ${j.alias || "(none)"}` :
			"No job.",
		`Suit: ${suitWorn( c ) ? `worn (${nameForCodename( suitWorn( c )!.codename )})` : "not worn"}`,
		t ?
			`Transport out (gid ${t.gid}): ${(t.inventory ?? []).reduce( ( n, i ) => n + i.quantity, 0 )} goods in ${
				t.inventory?.length ?? 0
			}/${t.status || "?"} slots, HP ${t.hp}; danger ${c.gameplay?.tradeStars ?? "?"} star(s)` :
			"No transport out."
	];
	return lines.join( "\n" );
}

// The caravans listed at most, nearest first.
const CARAVANS_SHOWN = 15;
// Why the server shared no caravans (Agent ai_shared.go caravansCode,
// agent/api thief_caravans.go).
const CARAVAN_REFUSALS: Readonly<Record<string, string>> = {
	DISABLED: "this server does not share the caravans",
	AI_SHARED_DISABLED: "this server does not share the caravans",
	NOT_THIEF: "the server does not count this character as a thief",
	NO_SUIT: "the server does not see the thief suit worn",
	NOT_IN_WORLD: "the server does not see this character in the world",
	NO_KEY: "only a session signed in with the character's control key may ask",
	CONTROL_KEY_REQUIRED: "only a session signed in with the character's control key may ask",
	RATE_LIMITED: "asked too often: wait a minute"
};

/*
================
caravansText

The server's trade transport list (Agent /title/ai-shared with caravans),
nearest first from here, in words. The server sends each transport's pose
region-local (agent/api thief_caravans.go), as the monster query does.
================
*/
export function caravansText(
	body: unknown,
	code: string | undefined,
	here: WorldPoint | undefined
): ReturnType<typeof ok> {
	const answer = (body ?? {}) as { caravans?: unknown; caravansCode?: unknown; };
	const refused = typeof answer.caravansCode === "string" ? answer.caravansCode : code;
	if ( !Array.isArray( answer.caravans ) ) {
		return fail( `No caravan list: ${CARAVAN_REFUSALS[refused ?? ""] ?? refused ?? "no answer"}.` );
	}
	const rows = answer.caravans.flatMap( raw => {
		const r = raw as { alias?: unknown; stars?: unknown; regionId?: unknown; x?: unknown; z?: unknown; } | null;
		if ( !r || typeof r.alias !== "string" || ![ r.regionId, r.x, r.z ].every( Number.isFinite ) ) return [];
		return [ {
			alias: r.alias,
			stars: Number( r.stars ) || 0,
			...toWorld( Number( r.regionId ), Number( r.x ), Number( r.z ) )
		} ];
	} );
	if ( !rows.length ) return ok( "No trade transport is out on the map now." );
	const far = ( r: WorldPoint ) => here ? distance( here, r ) : 0;
	rows.sort( ( a, b ) => far( a ) - far( b ) );
	const lines = rows.slice( 0, CARAVANS_SHOWN ).map( r =>
		`${r.alias || "(no alias)"}: ${r.stars} star(s) at (${Math.round( r.x )}, ${Math.round( r.y )})${
			here ? `, ${Math.round( far( r ) )} units off` : ""
		}`
	);
	const head = `${rows.length} trade transport(s) out${
		rows.length > CARAVANS_SHOWN ? `, the ${CARAVANS_SHOWN} nearest` : ""
	}:`;
	return ok( [ head, ...lines ].join( "\n" ) );
}

async function talkReady( ctx: Ctx, c: HeadlessClient, codenames: readonly string[] ): Promise<number> {
	const code = nearestOf( c, codenames );
	if ( !code ) throw new Error( "No such NPC is known on this map." );
	pauseHunt( requireWorld( ctx ).rt );
	const { npc } = await goToNpc( c, ctx.nav, { name: code.toLowerCase() } );
	return npc.gid;
}

async function waitFor( c: HeadlessClient, done: () => boolean, ms = WAIT_MS ): Promise<boolean> {
	return c.sleepUntil( done, ms );
}

export function registerJobTools( ctx: Ctx ) {
	const { server } = ctx;

	server.registerTool(
		"sro_job",
		{
			title: "Job (trader, hunter, thief)",
			description:
				"The job system from level 20. action=status (default). action=join job=trader|hunter|thief alias=<2-12 letters, not a character name>: join at the nearest guild (fee (level-20) x 5000 gold; the thief guild is in the Thieves' Den) and take the alias. action=suit_on: buy (if needed) and wear the job suit; job PvP is on while it is worn, and a party must be of the same kind. action=suit_off: in a town. action=leave: at your guild (thieves and hunters wait 7 days to rejoin). action=caravans (a thief with the suit on, where the server shares them): every loaded trade transport of a trader in the suit, by the trader's job alias, the load's stars and where it is, nearest first.",
			inputSchema: {
				action: z.enum( [ "status", "join", "suit_on", "suit_off", "leave", "caravans" ] ).default( "status" ),
				job: z.enum( [ "trader", "hunter", "thief" ] ).optional(),
				alias: z.string().regex( /^[A-Za-z0-9_]{2,12}$/ ).optional()
			}
		},
		guard(
			async (
				a: {
					action: "status" | "join" | "suit_on" | "suit_off" | "leave" | "caravans";
					job?: JobName;
					alias?: string;
				}
			) => {
				const { c } = requireWorld( ctx );
				const g = () => c.gameplay!;
				if ( a.action === "status" ) return ok( jobText( c ) );
				const current = g().job?.type ?? 0;
				const notices = noticeMark( c );

				if ( a.action === "join" ) {
					if ( !a.job ) return fail( "Name the job: trader, hunter or thief." );
					if ( current && JOB_NAMES[current] ) return fail( `Already a ${JOB_NAMES[current]}.` );
					const level = g().progression?.level ?? 0;
					if ( level < JOB_MIN_LEVEL ) return fail( `A job needs level ${JOB_MIN_LEVEL}.` );
					const fee = (level - JOB_MIN_LEVEL) * JOB_FEE_PER_LEVEL;
					if ( Number( g().progression?.gold ?? 0 ) < fee ) return fail( `Joining costs ${fee} gold.` );
					const alias = a.alias ??
						`${(c.session?.character ?? "AI").replace( /[^A-Za-z0-9_]/g, "" ).slice( 0, 9 )}_${
							JOBS[a.job]
						}J`;
					const gid = await talkReady( ctx, c, GUILD_NPCS[a.job] );
					try {
						c.command( { kind: "job-join", gid, job: JOBS[a.job] } );
						await waitFor(
							c,
							() => g().job?.type === JOBS[a.job!] || noticeMark( c ) > notices
						);
						if ( g().job?.type !== JOBS[a.job] ) {
							return fail(
								`The guild refused: ${lastNotice( c, notices ) || "no answer"}.`
							);
						}
						c.command( { kind: "job-alias", gid, mode: 0, alias } );
						await waitFor(
							c,
							() => g().jobAliasChecked?.alias === alias || noticeMark( c ) > notices + 1
						);
						c.command( { kind: "job-alias", gid, mode: 1, alias } );
						await waitFor( c, () => g().job?.alias === alias );
						return ok(
							`Joined the ${a.job === "thief" ? "thieves" : `${a.job}s`}${
								g().job?.alias === alias ?
									` as ${alias}` :
									`, but the alias "${alias}" was refused (${
										lastNotice( c, notices )
									}); join again with another alias`
							}.\n${jobText( c )}`
						);
					} finally {
						closeNpc( c );
					}
				}

				const job = JOB_NAMES[current] as JobName | undefined;
				if ( !job ) return fail( "No job yet: sro_job action=join first." );

				if ( a.action === "caravans" ) {
					if ( job !== "thief" || !suitWorn( c ) ) {
						return fail( "Only a thief with the suit on sees the caravans: sro_job action=suit_on first." );
					}
					const answer = await c.aiShared( { caravans: true } );
					return caravansText( answer.body, answer.code, c.localPosition()?.point );
				}

				if ( a.action === "suit_on" ) {
					if ( suitWorn( c ) ) return ok( jobText( c ) );
					const suitPattern = new RegExp( `_TRADE_${job.toUpperCase()}_` );
					let suit = (g().inventory ?? []).find( i =>
						i.slot >= BAG_FIRST_SLOT && suitPattern.test( i.codename ?? "" )
					);
					if ( !suit ) {
						await talkReady( ctx, c, GUILD_NPCS[job] );
						await openShop( c );
						const identity = { country: g().guide?.country, sex: g().localSex };
						const offer = (g().shop?.offers ?? []).find( o => {
							const item = o.items?.[0];
							return suitPattern.test( codenameForRef( o.refObjId ) ?? "" ) && !!item &&
								itemEquipmentOverlay(
										item,
										g().progression ?? { masteries: [] },
										identity,
										g().inventory ?? []
									) !== "icon_disable";
						} );
						if ( !offer ) {
							closeNpc( c );
							return fail( "This guild sells no suit you can wear." );
						}
						const gold = g().progression?.gold;
						c.command( { kind: "shop-buy", tab: offer.tab, slot: offer.slot, quantity: 1 } );
						await waitFor( c, () => g().progression?.gold !== gold || !!g().shop?.error );
						closeNpc( c );
						suit = (g().inventory ?? []).find( i =>
							i.slot >= BAG_FIRST_SLOT && suitPattern.test( i.codename ?? "" )
						);
						if ( !suit ) {
							return fail(
								`The suit was not bought${g().shop?.error ? `: ${g().shop!.error}` : ""}.`
							);
						}
					}
					await waitFor( c, () => !g().inventoryPending, 3000 );
					c.command( { kind: "inventory-move", source: suit.slot, destination: SUIT_SLOT, quantity: 1 } );
					// A 10-second dress bar, then the character reloads in place.
					await waitFor( c, () =>
						!!suitWorn( c ) && !g().inventoryPending && c.travelState().settled ||
						noticeMark( c ) > notices, DRESS_WAIT_MS );
					return suitWorn( c ) ?
						ok( `Suit on: job PvP is on.\n${jobText( c )}` ) :
						fail( `The suit did not go on${
							lastNotice( c, notices ) ?
								`: ${lastNotice( c, notices )}` :
								" (do not move during the 10 s dress; no party of another kind)"
						}.` );
				}

				if ( a.action === "suit_off" ) {
					const worn = suitWorn( c );
					if ( !worn ) {
						return ok( "No suit worn." );
					}
					const taken = new Set( (g().inventory ?? []).map( i => i.slot ) );
					let dest = BAG_FIRST_SLOT;
					while ( dest < (g().inventorySlotCount ?? 0) && taken.has( dest ) ) dest++;
					c.command( { kind: "inventory-move", source: SUIT_SLOT, destination: dest, quantity: 1 } );
					await waitFor(
						c,
						() => !suitWorn( c ) && !g().inventoryPending || noticeMark( c ) > notices,
						DRESS_WAIT_MS
					);
					return !suitWorn( c ) ?
						ok( "Suit off." ) :
						fail(
							`The suit stays on: ${
								lastNotice( c, notices ) ||
								"it comes off only in a town, out of battle, with no transport out"
							}.`
						);
				}

				// leave
				if ( suitWorn( c ) ) return fail( "Take the suit off first (sro_job action=suit_off, in a town)." );
				const gid = await talkReady( ctx, c, GUILD_NPCS[job] );
				try {
					c.command( { kind: "job-withdraw", gid } );
					await waitFor( c, () => !g().job?.type || noticeMark( c ) > notices );
					return !g().job?.type ?
						ok( `Left the ${job}s.` ) :
						fail( `Not left: ${lastNotice( c, notices ) || "no answer"}.` );
				} finally {
					closeNpc( c );
				}
			}
		)
	);

	server.registerTool(
		"sro_trade",
		{
			title: "Trade goods (trader or thief)",
			description:
				"Trade runs with the job suit on. action=status (default). action=cart: buy and summon a transport at the nearest stable. action=buy quantity=<n>: buy specialty goods straight into the transport at this town's specialty trader (keep loads modest: more goods mean more bandits). action=sell: sell the cargo at the nearest specialty trader in another town (thieves: at the stolen-goods dealer). action=dismiss: send away an empty transport. Gates and return scrolls refuse a character with a transport: travel by road (sro_move).",
			inputSchema: {
				action: z.enum( [ "status", "cart", "buy", "sell", "dismiss" ] ).default( "status" ),
				quantity: z.number().int().min( 1 ).max( 2000 ).default( 40 )
			}
		},
		guard( async ( a: { action: "status" | "cart" | "buy" | "sell" | "dismiss"; quantity: number; } ) => {
			const { c } = requireWorld( ctx );
			const g = () => c.gameplay!;
			if ( a.action === "status" ) return ok( jobText( c ) );
			const job = g().job?.type;
			if ( a.action !== "dismiss" && (job !== JOBS.trader && job !== JOBS.thief || !suitWorn( c )) ) {
				return fail( "Trade runs need the trader or thief suit on (sro_job)." );
			}
			const notices = noticeMark( c );

			if ( a.action === "cart" ) {
				if ( transport( c ) ) return ok( jobText( c ) );
				let item = (g().inventory ?? []).find( i =>
					i.slot >= BAG_FIRST_SLOT && /^ITEM_COS_T_/.test( i.codename ?? "" )
				);
				if ( !item ) {
					await talkReady( ctx, c, STABLE_NPCS );
					await openShop( c );
					const level = g().progression?.level ?? 0;
					const offers = (g().shop?.offers ?? []).filter( o =>
						/^ITEM_COS_T_/.test( codenameForRef( o.refObjId ) ?? "" )
					)
						.filter( o => (o.items?.[0]?.tooltip?.fields?.requiredLevel ?? 0) <= level )
						.sort( ( x, y ) => Number( y.price ) - Number( x.price ) );
					if ( !offers.length ) {
						closeNpc( c );
						return fail( "The stable sells no transport you can use." );
					}
					const gold = g().progression?.gold;
					c.command( { kind: "shop-buy", tab: offers[0].tab, slot: offers[0].slot, quantity: 1 } );
					await waitFor( c, () => g().progression?.gold !== gold || !!g().shop?.error );
					closeNpc( c );
					item = (g().inventory ?? []).find( i =>
						i.slot >= BAG_FIRST_SLOT && /^ITEM_COS_T_/.test( i.codename ?? "" )
					);
					if ( !item ) {
						return fail( `The transport was not bought${g().shop?.error ? `: ${g().shop!.error}` : ""}.` );
					}
				}
				c.command( { kind: "item-use", slot: item.slot } );
				await waitFor( c, () => !!transport( c ) || noticeMark( c ) > notices, 8000 );
				return transport( c ) ?
					ok( `Transport out.\n${jobText( c )}` ) :
					fail(
						`The transport did not come: ${lastNotice( c, notices ) || "a thief cannot summon in a town"}.`
					);
			}

			const cart = transport( c );
			if ( a.action === "dismiss" ) {
				if ( !cart ) return ok( "No transport out." );
				if ( (cart.inventory ?? []).length ) {
					return fail(
						"The transport still carries goods: sell them first (dismissing drops them on the ground)."
					);
				}
				c.command( { kind: "cos-clean", gid: cart.gid } );
				await waitFor( c, () => !transport( c ) );
				return ok( "Transport dismissed." );
			}
			if ( !cart ) return fail( "No transport out: sro_trade action=cart first." );

			if ( a.action === "buy" ) {
				await talkReady( ctx, c, SPECIALTY_NPCS );
				try {
					await openShop( c );
					await waitFor( c, () => !!g().shop?.specialty && g().shop?.cosGid === cart.gid, 4000 );
					const offer = (g().shop?.offers ?? []).find( o =>
						/^ITEM_ETC_TRADE_/.test( codenameForRef( o.refObjId ) ?? "" )
					);
					if ( !offer ) {
						return fail(
							"This trader sells no specialty goods to you (an outpost may need its quest first)."
						);
					}
					let bought = 0;
					while ( bought < a.quantity ) {
						const n = Math.min( GOODS_STACK, a.quantity - bought );
						const gold = g().progression?.gold;
						await waitFor( c, () => !g().inventoryPending, 3000 );
						c.command( {
							kind: "cos-shop-buy",
							gid: cart.gid,
							tab: offer.tab,
							slot: offer.slot,
							quantity: n
						} );
						const done = await waitFor(
							c,
							() => g().progression?.gold !== gold || noticeMark( c ) > notices
						);
						if ( !done || g().progression?.gold === gold ) break;
						bought += n;
					}
					if ( !bought ) {
						return fail(
							`Nothing bought: ${
								lastNotice( c, notices ) || "no answer (transport within reach? enough gold?)"
							}.`
						);
					}
					return ok(
						`Loaded ${bought} ${nameForCodename( codenameForRef( offer.refObjId ) )}.\n${jobText( c )}`
					);
				} finally {
					closeNpc( c );
				}
			}

			// sell
			await talkReady( ctx, c, job === JOBS.thief ? [ STOLEN_GOODS_NPC ] : SPECIALTY_NPCS );
			try {
				await openShop( c );
				await waitFor( c, () => !!g().shop?.saleQuotes?.some( q => q.cosGid === cart.gid ), 4000 );
				const quotes = (g().shop?.saleQuotes ?? []).filter( q => q.cosGid === cart.gid );
				if ( !quotes.length ) {
					return fail(
						"This dealer buys none of the cargo (goods sell only in another town, at their owner's alias)."
					);
				}
				const start = Number( g().progression?.gold ?? 0 );
				for ( const q of quotes ) {
					const held = (transport( c )?.inventory ?? []).find( i => i.slot === q.slot );
					if ( !held ) continue;
					let left = held.quantity;
					while ( left > 0 ) {
						const n = Math.min( GOODS_STACK, left );
						const gold = g().progression?.gold;
						await waitFor( c, () => !g().inventoryPending, 3000 );
						c.command( { kind: "cos-shop-sell", gid: cart.gid, slot: q.slot, quantity: n } );
						const done = await waitFor(
							c,
							() => g().progression?.gold !== gold || noticeMark( c ) > notices
						);
						if ( !done || g().progression?.gold === gold ) break;
						left -= n;
					}
				}
				const earned = Number( g().progression?.gold ?? 0 ) - start;
				return earned > 0 ?
					ok( `Sold the cargo for ${earned} gold.\n${jobText( c )}` ) :
					fail( `Nothing sold: ${lastNotice( c, notices ) || "no answer"}.` );
			} finally {
				closeNpc( c );
			}
		} )
	);
}
