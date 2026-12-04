/*
===========================================================================

quest-duty.ts - the hunt takes, does and hands in quests by itself

Owner, 2026-11-28: "làm luôn phần nhiệm vụ tự động", every kind. The
server offered hundreds of quests and the AI took only the tutorial.
Between fights the runtime asks what the quests want now (questPlan):
hand in the finished ones, visit the NPC a talk or delivery stage points
at, take the best new ones for the character's level, and hunt where the
running ones' monsters spawn. The errand talks to the NPCs as sro_quest
does (quest-talk.ts), wears what a stage asks for and picks the reward
that fits the character. The hunt never moves only for champions or for
drops rarer than MIN_DROP_CHANCE; those are done when their monsters are
already in the hunting area (owner's limits).

===========================================================================
*/
import type { QuestRecord } from "@/engine/contracts/gameplay";
import type { Walks } from "./areas";
import { BAG_FIRST_SLOT, buy, closeNpc, goToNpc, inTown, openShop } from "./actions";
import type { HeadlessClient } from "./client";
import { distance, toWorld, type WorldPoint } from "./geo";
import type { AtlasEntry } from "./guide";
import { lootJunk } from "./loot";
import { codenameForRef, nameForCodename, places, priceForCodename, refForCodename, text } from "./names";
import type { NavQuery } from "./nav";
import { lootContext, moveAndWait } from "./outfit";
import { savedBuild } from "./growth";
import { acceptQuest, questTitle, turnInQuest, who } from "./quest-talk";
import {
	admissionLevel,
	availableQuests,
	type QuestCatalog,
	type QuestCharacter,
	type QuestDef,
	questMonsters
} from "./quests";
import type { Store } from "./store";
import { loadAtlas } from "./tools-guide";

// Kill and collect quests held at once.
export const AUTO_MAX = 3;
// A collect quest whose drop is rarer than this takes too long to move for.
const MIN_DROP_CHANCE = 20;
// Monsters at most this far above the character.
const LEVEL_ABOVE = 1;
// The hunt is not moved to, or held at, monsters further below the character
// than this: their EXP is not worth the walk (playtest, 2026-11-29: a
// level-20 archer walked back to level-1 monsters for a 20% drop; owner,
// 2026-12-03: "level 11 and still hitting level 1 monsters").
const FARM_BELOW = 2;
// Quests more than this many levels below the character pay too little.
const LEVEL_BELOW = 8;
// The farthest NPC or spawn a new quest may need.
const MAX_FAR = 3000;
// A new quest's NPCs stand in the home town, this close to its Blacksmith,
// or this close to the character: a walk out to a lone NPC and back costs
// more than its quest pays (playtest, 2026-11-28: ten minutes to the ferry).
const TOWN_NPC_RANGE = 800;
const NEAR_NPC = 300;
// Talk stages one errand follows through.
const MAX_STAGES = 6;
// Spawn points this close make one hunting area.
// A thin field of a quest's monsters is left out this long.
const THIN_KEPT_MS = 30 * 60000;
const AREA_SPAN = 80;
export const AREA_RADIUS = 80;
// How often new quests are looked for without another reason to go to town.
const TAKE_EVERY_MS = 20 * 60000;
// A quest an NPC refused is left alone this long; one whose NPC was not
// reached, this long.
const REFUSED_MS = 30 * 60000;
const UNREACHED_MS = 5 * 60000;
// A quest no walk reaches is left alone this long; so is one whose NPC was
// not reached this many times.
const UNREACHED_TRIES = 2;
const NO_ROUTE_MS = 2 * 60 * 60000;
// A quest's stop farther than this lies by another town (reaches): the
// towns stand about 3,000 apart (Jangan to Donwhang).
const QUEST_STOP_FAR = 2500;
// Replans while a plan keeps naming unreachable places.
const REACH_ROUNDS = 3;
// One NPC walk of an errand: town crossings take minutes.
const NPC_WALK_MS = 4 * 60000;

const OBJECTIVE_COLLECT = 1;
const OBJECTIVE_KILL = 2;

export interface QuestFacts {
	readonly atlas: readonly AtlasEntry[];
	readonly refForCodename: ( codename: string ) => number | undefined;
	readonly codenameForRef: ( refId: number ) => string | undefined;
	readonly npcAt: ( codename: string ) => WorldPoint | undefined;
	// The Blacksmiths: one a town.
	readonly towns: readonly WorldPoint[];
	// Whether a record's current stage counts kills or items: nothing to say
	// to its NPC until it is full.
	readonly counting: ( record: QuestRecord ) => boolean;
}

/*
================
inHomeTown

Whether at stands in the town nearest from (the one a return scroll and a
walk back reach).
================
*/
export function inHomeTown( facts: QuestFacts, at: WorldPoint, from: WorldPoint ): boolean {
	let home: WorldPoint | undefined;
	for ( const town of facts.towns ) {
		if ( !home || distance( from, town ) < distance( from, home ) ) home = town;
	}
	return !!home && distance( at, home ) <= TOWN_NPC_RANGE;
}

function hunting( q: QuestDef ): boolean {
	return q.objectives.some( o =>
		o.kind === OBJECTIVE_KILL && !!o.kill?.length ||
		o.kind === OBJECTIVE_COLLECT && (!!o.drop?.monsters?.length || !!o.drop?.any)
	);
}

// Drops from any monster: the hunt fills it wherever it is. Read as a talk
// quest, it asked for its unfinished reward at every check (playtest,
// 2026-11-28: the resuscitation potion).
function anywhere( q: QuestDef ): boolean {
	return hunting( q ) && !questMonsters( q ).length;
}

function champions( q: QuestDef ): boolean {
	return q.objectives.some( o => (o.killRanks ?? []).some( r => r > 0 ) );
}

function rareDrop( q: QuestDef ): boolean {
	return q.objectives.some( o => o.kind === OBJECTIVE_COLLECT && !!o.drop && o.drop.chance < MIN_DROP_CHANCE );
}

// The kills the objectives take, a collect counted by its drop chance.
export function effort( q: QuestDef ): number {
	return q.objectives.reduce( ( sum, o ) => {
		if ( o.kind === OBJECTIVE_KILL ) return sum + (o.killCount ?? 1) * ((o.killRanks?.[0] ?? 0) > 0 ? 20 : 1);
		if ( o.kind === OBJECTIVE_COLLECT && o.drop ) {
			return sum + (o.collectCount ?? 1) * 100 / Math.max( o.drop.chance, 1 );
		}
		return sum + 1;
	}, 0 );
}

// Spawn points of the quest's monsters that are within the character's reach,
// none under level least.
function spawnPoints( facts: QuestFacts, q: QuestDef, level: number, least = 0 ): WorldPoint[] {
	const refs = new Set(
		questMonsters( q ).map( facts.refForCodename ).filter( ( r ): r is number => r !== undefined )
	);
	return facts.atlas.filter( e => refs.has( e.refObjId ) && e.level >= least && e.level <= level + LEVEL_ABOVE )
		.flatMap( e => e.points.map( p => toWorld( p.regionId, p.x, p.z ) ) );
}

function covers( facts: QuestFacts, q: QuestDef, level: number, center: WorldPoint, least = 0 ): boolean {
	return spawnPoints( facts, q, level, least ).some( p => distance( p, center ) <= AREA_RADIUS );
}

/*
================
questArea

The nearest spawn of the quest's monsters the character can fight, centred on
the spawn points around it; none by the fields found thin.
================
*/
export function questArea(
	facts: QuestFacts,
	q: QuestDef,
	level: number,
	from: WorldPoint,
	least = 0,
	thin: readonly WorldPoint[] = []
): WorldPoint | undefined {
	const points = spawnPoints( facts, q, level, least ).filter( p =>
		thin.every( t => distance( p, t ) > AREA_RADIUS + AREA_SPAN )
	);
	let seed: WorldPoint | undefined;
	for ( const p of points ) {
		if ( !seed || distance( from, p ) < distance( from, seed ) ) seed = p;
	}
	if ( !seed ) return undefined;
	const near = points.filter( p => distance( p, seed ) <= AREA_SPAN );
	return {
		x: near.reduce( ( s, p ) => s + p.x, 0 ) / near.length,
		y: near.reduce( ( s, p ) => s + p.y, 0 ) / near.length,
		dungeon: seed.dungeon
	};
}

export interface QuestWorld {
	readonly cat: QuestCatalog;
	readonly facts: QuestFacts;
	readonly who: QuestCharacter;
	readonly records: readonly QuestRecord[];
	readonly from: WorldPoint;
	// The running hunt's centre.
	readonly center: WorldPoint;
	// Quests an NPC refused lately.
	readonly skip: ReadonlySet<number>;
	// Out in the field a quest that pays nothing waits for the next town.
	readonly inTown: boolean;
	// Fields of quest monsters found thin lately.
	readonly thin?: readonly WorldPoint[];
}

export interface QuestPlan {
	// Finished quests to hand in.
	readonly handIn: readonly QuestRecord[];
	// Talk and delivery stages whose NPC the server points at.
	readonly visit: readonly QuestRecord[];
	// New quests to take.
	readonly take: readonly QuestDef[];
	// Where to hunt for the running quests when the hunt covers none.
	readonly area?: { readonly center: WorldPoint; readonly quest: string; readonly id: number; };
	// A running quest asks for champions: fight those met in the area.
	readonly champion: boolean;
}

export function readyToHandIn( r: QuestRecord ): boolean {
	return r.contents.length > 0 && r.contents.every( x => x.kind === 0 || x.kind === 2 );
}

/*
================
worthTaking

A new quest the hunt can finish from here: reachable NPCs, monsters the
character can fight, and for champions or rare drops only when they
already spawn in the hunting area.
================
*/
function worthTaking( w: QuestWorld, q: QuestDef ): boolean {
	if ( w.skip.has( q.id ) || admissionLevel( q ) < w.who.level - LEVEL_BELOW ) return false;
	const near = ( code: string ) => {
		const at = w.facts.npcAt( code );
		return !!at && (distance( w.from, at ) <= NEAR_NPC || inHomeTown( w.facts, at, w.from ));
	};
	if ( !near( q.start ) ) return false;
	if ( !hunting( q ) || anywhere( q ) ) return near( q.end );
	if ( champions( q ) || rareDrop( q ) ) return covers( w.facts, q, w.who.level, w.center );
	const area = questArea( w.facts, q, w.who.level, w.from );
	return !!area && distance( w.from, area ) <= MAX_FAR;
}

// Whether finishing q gives anything.
function pays( q: QuestDef ): boolean {
	return q.exp > 0 || q.sp > 0 || q.gold > 0 || !!q.items?.length || !!q.selectionCount;
}

// A stage that waits for a talk with the NPC the server points at.
function talking( facts: QuestFacts, q: QuestDef, r: QuestRecord ): boolean {
	return (!hunting( q ) || !!q.staged) && !!r.targetIds[0] && !facts.counting( r );
}

// A quest that may move the hunt to its monsters, and keeps it there. One
// that pays nothing never does: the tutorial's kill stage took a level-21
// hunt back across the river to level-1 monsters (playtest, 2026-11-28).
function movesHunt( q: QuestDef ): boolean {
	return pays( q ) && hunting( q ) && !champions( q ) && !rareDrop( q );
}

/*
================
questPlan

What the quests ask for now; mayTake allows new quests.
================
*/
export function questPlan( w: QuestWorld, mayTake: boolean ): QuestPlan {
	const active = w.records.flatMap( r => {
		const q = w.cat.byId.get( r.refId );
		return q && !w.skip.has( r.refId ) ? [ { r, q } ] : [];
	} );
	// A trip from the field is made only for pay: the tutorial's stages sent
	// a level-20 hunter back to town again and again (playtest, 2026-11-28).
	const worthTrip = ( q: QuestDef ) => w.inTown || pays( q );
	const handIn = active.filter( x => readyToHandIn( x.r ) && worthTrip( x.q ) ).map( x => x.r );
	const open = active.filter( x => !readyToHandIn( x.r ) );
	const talks = open.filter( x => talking( w.facts, x.q, x.r ) );
	const visit = talks.filter( x => worthTrip( x.q ) ).map( x => x.r );
	const running = open.filter( x => hunting( x.q ) && !talks.includes( x ) ).map( x => x.q );
	// A quest filled anywhere takes none of the hunting room.
	let room = AUTO_MAX - running.filter( q => !anywhere( q ) ).length;
	const take: QuestDef[] = [];
	if ( mayTake ) {
		const pay = ( q: QuestDef ) => (q.exp + q.gold) / Math.max( effort( q ), 1 );
		const fits = availableQuests( w.cat, w.who ).filter( q => worthTaking( w, q ) )
			.sort( ( a, b ) => pay( b ) - pay( a ) );
		for ( const q of fits ) {
			// Talk and delivery quests take no hunting room, but stay few.
			const roomed = hunting( q ) && !anywhere( q );
			const others = () => take.filter( t => !hunting( t ) || anywhere( t ) ).length;
			if ( roomed ? room <= 0 : others() >= AUTO_MAX ) continue;
			if ( roomed ) room--;
			take.push( q );
		}
	}
	const next = [ ...running, ...take.filter( hunting ) ];
	const movable = next.filter( movesHunt );
	let area: QuestPlan["area"];
	const least = w.who.level - FARM_BELOW;
	if ( !next.some( q => covers( w.facts, q, w.who.level, w.center, least ) ) ) {
		for ( const q of movable ) {
			const at = questArea( w.facts, q, w.who.level, w.from, least, w.thin );
			if ( at && (!area || distance( w.from, at ) < distance( w.from, area.center )) ) {
				area = { center: at, quest: q.codename, id: q.id };
			}
		}
	}
	return { handIn, visit, take, area, champion: next.some( champions ) };
}

// A spot a plan sends the character to, and the quest it is for.
export interface QuestStop {
	readonly quest: number;
	readonly at: WorldPoint;
}

// An NPC of the home town is reached through the town (a return scroll,
// then streets): asked from a field behind a mountain, the route service
// found no way to a trader in town (playtest, 2026-11-28).

/*
================
questStops

Where a plan walks: the NPC of each hand-in, visit and new quest, and the
hunting area.
================
*/
export function questStops( w: QuestWorld, plan: QuestPlan ): QuestStop[] {
	const stops: QuestStop[] = [];
	const npc = ( quest: number, code: string | undefined ) => {
		const at = code ? w.facts.npcAt( code ) : undefined;
		if ( at ) stops.push( { quest, at } );
	};
	for ( const r of [ ...plan.handIn, ...plan.visit ] ) {
		// The reward window needs no walk.
		if ( r.u10 === 2 ) continue;
		const target = r.targetIds[0] ? w.facts.codenameForRef( r.targetIds[0] ) : undefined;
		npc( r.refId, target ?? w.cat.byId.get( r.refId )?.end );
	}
	for ( const q of plan.take ) {
		npc( q.id, q.start );
		if ( !hunting( q ) ) npc( q.id, q.end );
	}
	const area = plan.area;
	if ( area ) stops.push( { quest: area.id, at: area.center } );
	return stops;
}

/*
================
reachablePlan

questPlan without the quests whose NPC or area no walk reaches (another
town needs a ferry or a gate): they are named in unreached, and others
take their place.
================
*/
export async function reachablePlan(
	w: QuestWorld,
	mayTake: boolean,
	reaches: ( at: WorldPoint ) => Promise<boolean>
): Promise<{ plan: QuestPlan; unreached: number[]; }> {
	const skip = new Set( w.skip ), unreached: number[] = [];
	for ( let round = 0;; round++ ) {
		const world = { ...w, skip };
		const plan = questPlan( world, mayTake );
		let blocked = false;
		for ( const stop of questStops( world, plan ) ) {
			if ( skip.has( stop.quest ) || inHomeTown( w.facts, stop.at, w.from ) ) continue;
			if ( await reaches( stop.at ) ) continue;
			skip.add( stop.quest );
			unreached.push( stop.quest );
			blocked = true;
		}
		if ( !blocked ) return { plan, unreached };
		// Still finding unreachable ones: nothing this time, the next check
		// starts with all of them skipped.
		if ( round >= REACH_ROUNDS ) {
			return { plan: { handIn: [], visit: [], take: [], champion: false }, unreached };
		}
	}
}

/*
================
nextStage

The record's next talk when it names an NPC of the home town: another
NPC's stage, or a reward the talk just made ready (a second trip for it,
playtest, 2026-11-28). Undefined when the quest is finished, unchanged,
still hunting, or the NPC is far.
================
*/
export function nextStage( w: QuestWorld, was: QuestRecord, records: readonly QuestRecord[] ): QuestRecord | undefined {
	const now = records.find( r => r.refId === was.refId ), q = w.cat.byId.get( was.refId );
	const target = now?.targetIds[0];
	if ( !now || !q || !target ) return undefined;
	const claim = readyToHandIn( now ) && JSON.stringify( now ) !== JSON.stringify( was );
	if ( !claim && (target === was.targetIds[0] || (hunting( q ) && !q.staged)) ) return undefined;
	const code = w.facts.codenameForRef( target ), at = code ? w.facts.npcAt( code ) : undefined;
	return at && inHomeTown( w.facts, at, w.from ) ? now : undefined;
}

/*
================
unreachedWait

How long a quest waits after its NPC was not reached, by the count of such
failures: the same four-minute walk to a ferry's ticket seller was walked
again five minutes later (playtest, 2026-11-30).
================
*/
export function unreachedWait( failures: number ): number {
	return failures < UNREACHED_TRIES ? UNREACHED_MS : NO_ROUTE_MS;
}

/*
================
questMayMove

Whether the quests may take this hunt elsewhere: not when its place or its
monsters were chosen.
================
*/
export function questMayMove( plan: { readonly targets: readonly string[]; readonly stay?: boolean; } ): boolean {
	return !plan.stay && !plan.targets.length;
}

/*
================
questHunt

The running hunt moved to a quest's monsters (every ordinary target), and
with champions among its ranks when a quest asks for them. A hunt told to
stay, or given targets, is never moved: the quests took such a hunt away
three times in ten minutes (playtest, 2026-11-29).
================
*/
export function questHunt<
	P extends {
		readonly center: WorldPoint;
		readonly radius: number;
		readonly targets: readonly string[];
		readonly ranks: readonly string[];
		readonly stay?: boolean;
	}
>( plan: P, center: WorldPoint | undefined, champion: boolean ): P {
	return {
		...plan,
		...(center && questMayMove( plan ) ? { center, radius: AREA_RADIUS, targets: [] } : {}),
		ranks: champion && !plan.ranks.includes( "champion" ) ? [ ...plan.ranks, "champion" ] : plan.ranks
	};
}

// The player's or model's switch (sro_quest action=auto); on by default.
export function autoQuests( store: Store | null, character: string ): boolean {
	return store?.loadRecord<{ auto?: boolean; }>( "quests", character )?.auto !== false;
}

/*
================
rewardPicks

The reward window's choice: items that fit the character first, then the
most valuable. Undefined when the quest asks for none.
================
*/
export function rewardPicks(
	q: QuestDef,
	fits: ( codename: string ) => boolean,
	price: ( codename: string ) => number
): number[] | undefined {
	if ( !q.selectionCount ) return undefined;
	const value = ( codename: string, count: number ) => (fits( codename ) ? 1e12 : 0) + price( codename ) * count;
	return (q.choices ?? []).flat()
		.sort( ( a, b ) => value( b.codename, b.count ) - value( a.codename, a.count ) )
		.slice( 0, q.selectionCount )
		.map( i => refForCodename( i.codename ) )
		.filter( ( r ): r is number => r !== undefined );
}

export interface QuestStepPlan {
	// The NPC errand, when there is one.
	readonly errand?: ( abort: () => boolean ) => Promise<string>;
	readonly area?: { readonly center: WorldPoint; readonly quest: string; };
	readonly champion: boolean;
}

/*
================
QuestDuty

One character's quest errands: what to do now (step), remembering the
refusals and when new quests were last looked for.
================
*/
export class QuestDuty {
	private readonly refused = new Map<number, number>();
	private readonly unreached = new Map<number, number>();
	private takeAt = 0;
	private thin: { readonly at: WorldPoint; readonly until: number; }[] = [];

	constructor(
		private readonly client: HeadlessClient,
		// The walks' route service, and the walk lengths the reach checks ask.
		private readonly routes: { readonly walk: NavQuery | null; readonly reach: Pick<Walks, "length">; },
		private readonly store: Store | null,
		private readonly character: string
	) {}

	async step( cat: QuestCatalog, center: WorldPoint, now: number ): Promise<QuestStepPlan | undefined> {
		const c = this.client, from = c.localPosition()?.point;
		if ( !from || c.isDead() ) return undefined;
		const facts = await this.facts();
		const skip = new Set( [ ...this.refused ].filter( ( [, until] ) => until > now ).map( ( [id] ) => id ) );
		const world: QuestWorld = {
			cat,
			facts,
			who: who( c ),
			records: c.gameplay?.quests ?? [],
			from,
			center,
			skip,
			inTown: inTown( c ),
			thin: this.thin.filter( t => t.until > now ).map( t => t.at )
		};
		const due = questPlan( world, false );
		const mayTake = due.handIn.length > 0 || due.visit.length > 0 || now >= this.takeAt;
		const { plan, unreached } = await reachablePlan( world, mayTake, at => this.reaches( at ) );
		if ( mayTake ) this.takeAt = now + TAKE_EVERY_MS;
		for ( const id of unreached ) {
			this.refused.set( id, now + NO_ROUTE_MS );
			c.note( "task", `Quest ${cat.byId.get( id )?.codename ?? id}: no walk reaches it from here; left out` );
		}
		const errand = plan.handIn.length || plan.visit.length || plan.take.length ?
			( abort: () => boolean ) => this.errand( world, plan, abort ) :
			undefined;
		return { errand, area: plan.area, champion: plan.champion };
	}

	// Whether a walk from here reaches a spot; true without a route service.
	// A stop by another town is out of a quest's reach: two characters paid
	// 10,000 to 15,000 gold in gate fees going to and fro for a tutorial step
	// that was not finished when they got there (playtest, 2026-11-30).
	private async reaches( at: WorldPoint ): Promise<boolean> {
		const from = this.client.localPosition()?.point;
		if ( from && distance( from, at ) > QUEST_STOP_FAR ) return false;
		return !from || await this.routes.reach.length( from, at ) !== null;
	}

	private async facts(): Promise<QuestFacts> {
		return {
			towns: places.filter( p => /Blacksmith/.test( p.name ) ).map( p => toWorld( p.regionId, p.x, p.z ) ),
			atlas: await loadAtlas( this.client ),
			refForCodename,
			codenameForRef,
			counting: r => r.contents.some( x => (text( x.description ) ?? x.description).includes( "%d" ) ),
			npcAt: code => {
				const p = places.find( x => x.codename === code );
				return p ? toWorld( p.regionId, p.x, p.z ) : undefined;
			}
		};
	}

	/*
	================
	holds

	Whether a running quest's monsters keep the hunt at center: the quests
	that may move it there (questPlan) and are not yet full.
	================
	*/
	async holds( cat: QuestCatalog, center: WorldPoint ): Promise<boolean> {
		const level = this.client.gameplay?.progression?.level ?? 1;
		const facts = await this.facts();
		return (this.client.gameplay?.quests ?? []).some( r => {
			const q = cat.byId.get( r.refId );
			return !!q && !readyToHandIn( r ) && !talking( facts, q, r ) && movesHunt( q ) &&
				covers( facts, q, level, center, level - FARM_BELOW );
		} );
	}

	/*
	================
	nextField

	The field around center is too thin: another field of the running quest
	whose monsters it holds, that a walk reaches. Undefined when no quest keeps
	the hunt here or it has no other.
	================
	*/
	async nextField(
		cat: QuestCatalog,
		center: WorldPoint
	): Promise<{ readonly center: WorldPoint; readonly quest: string; } | undefined> {
		const c = this.client, level = c.gameplay?.progression?.level ?? 1, now = Date.now();
		const facts = await this.facts(), least = level - FARM_BELOW;
		this.thin = [ ...this.thin.filter( t => t.until > now ), { at: center, until: now + THIN_KEPT_MS } ];
		const thin = this.thin.map( t => t.at );
		for ( const r of c.gameplay?.quests ?? [] ) {
			const q = cat.byId.get( r.refId );
			if ( !q || readyToHandIn( r ) || talking( facts, q, r ) || !movesHunt( q ) ) continue;
			if ( !covers( facts, q, level, center, least ) ) continue;
			const next = questArea( facts, q, level, center, least, thin );
			if ( next && await this.reaches( next ) ) return { center: next, quest: q.codename };
		}
		return undefined;
	}

	private async errand( w: QuestWorld, plan: QuestPlan, abort: () => boolean ): Promise<string> {
		const c = this.client, cat = w.cat, done: string[] = [];
		const walk = { abort, timeoutMs: NPC_WALK_MS };
		// Each step is told as it happens: a silent errand of several NPCs read
		// as no progress and was cancelled (playtest, 2026-11-28).
		const say = ( text: string ) => {
			done.push( text );
			c.note( "task", `Quest step: ${text}` );
		};
		const run = async ( id: number, work: () => Promise<{ ok: boolean; text: string; }> ) => {
			const q = cat.byId.get( id );
			c.note( "task", `Quest step: going to the NPC for ${q ? questTitle( q ) : id}` );
			try {
				const step = await work();
				say( step.text );
				if ( !step.ok ) this.refused.set( id, Date.now() + REFUSED_MS );
			} catch ( error ) {
				const failed = (this.unreached.get( id ) ?? 0) + 1;
				this.unreached.set( id, failed );
				this.refused.set( id, Date.now() + unreachedWait( failed ) );
				say( error instanceof Error ? error.message : String( error ) );
			}
		};
		for ( const first of [ ...plan.handIn, ...plan.visit ] ) {
			const q = cat.byId.get( first.refId );
			// A talk stage that names another NPC of the town is followed at
			// once, not on the next trip.
			let record: QuestRecord | undefined = first;
			for ( let stage = 0; record && stage < MAX_STAGES && !abort(); stage++ ) {
				const current: QuestRecord = record;
				await run( current.refId, async () => {
					if ( q ) await this.wearForStage( q, current );
					return turnInQuest( c, this.routes.walk, cat, current, q ? this.picks( q ) : undefined, walk );
				} );
				record = nextStage( w, current, c.gameplay?.quests ?? [] );
			}
		}
		for ( const q of plan.take ) {
			if ( abort() ) break;
			await run( q.id, () => acceptQuest( c, this.routes.walk, cat, q, walk ) );
		}
		return done.length ? `${done.length} step(s), told above` : "nothing done";
	}

	private picks( q: QuestDef ): number[] | undefined {
		const ctx = lootContext( this.client, savedBuild( this.store, this.character ) );
		return rewardPicks( q, code => !lootJunk( code, ctx ), code => priceForCodename( code ) ?? 0 );
	}

	private async buyFrom( npc: string, codename: string ) {
		const c = this.client;
		await goToNpc( c, this.routes.walk, { name: npc.toLowerCase() }, NPC_WALK_MS );
		try {
			await openShop( c );
			const offer = c.gameplay?.shop?.offers.find( x => codenameForRef( x.refObjId ) === codename );
			if ( offer ) await buy( c, { tab: offer.tab, slot: offer.slot }, 1 );
		} finally {
			closeNpc( c );
		}
	}

	// A stage that wants an item worn when its NPC is spoken to.
	private async wearForStage( q: QuestDef, record: QuestRecord ) {
		const c = this.client;
		const npc = (record.targetIds[0] ? codenameForRef( record.targetIds[0] ) : undefined) ?? q.end;
		for ( const o of q.objectives ) {
			if ( !o.wear || o.end !== npc ) continue;
			const inventory = c.gameplay?.inventory ?? [];
			if ( inventory.some( i => i.slot < BAG_FIRST_SLOT && i.codename === o.wear ) ) continue;
			const carried = () => c.gameplay?.inventory?.find( i => i.slot >= BAG_FIRST_SLOT && i.codename === o.wear );
			// Sold as outgrown gear, or never bought: the stage's NPC sells it.
			if ( !carried() ) await this.buyFrom( npc, o.wear );
			const item = carried();
			if ( item && await moveAndWait( c, item.slot ) === undefined ) {
				c.note( "task", `Wore ${nameForCodename( o.wear )} for the quest` );
			}
		}
	}
}
