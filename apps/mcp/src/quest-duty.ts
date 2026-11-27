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
import { BAG_FIRST_SLOT } from "./actions";
import type { HeadlessClient } from "./client";
import { distance, toWorld, type WorldPoint } from "./geo";
import type { AtlasEntry } from "./guide";
import { lootJunk } from "./loot";
import { codenameForRef, nameForCodename, places, priceForCodename, refForCodename } from "./names";
import type { NavQuery } from "./nav";
import { lootContext, moveAndWait } from "./outfit";
import { savedBuild } from "./growth";
import { acceptQuest, turnInQuest, who } from "./quest-talk";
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
// Quests more than this many levels below the character pay too little.
const LEVEL_BELOW = 8;
// The farthest NPC or spawn a new quest may need.
const MAX_FAR = 3000;
// Spawn points this close make one hunting area.
const AREA_SPAN = 80;
export const AREA_RADIUS = 80;
// How often new quests are looked for without another reason to go to town.
const TAKE_EVERY_MS = 20 * 60000;
// A quest an NPC refused is left alone this long; one whose NPC was not
// reached, this long.
const REFUSED_MS = 30 * 60000;
const UNREACHED_MS = 5 * 60000;
// One NPC walk of an errand: town crossings take minutes.
const NPC_WALK_MS = 4 * 60000;

const OBJECTIVE_COLLECT = 1;
const OBJECTIVE_KILL = 2;

export interface QuestFacts {
	readonly atlas: readonly AtlasEntry[];
	readonly refForCodename: ( codename: string ) => number | undefined;
	readonly npcAt: ( codename: string ) => WorldPoint | undefined;
}

function hunting( q: QuestDef ): boolean {
	return q.objectives.some( o =>
		o.kind === OBJECTIVE_KILL && !!o.kill?.length || o.kind === OBJECTIVE_COLLECT && !!o.drop?.monsters?.length
	);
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

// Spawn points of the quest's monsters that are within the character's reach.
function spawnPoints( facts: QuestFacts, q: QuestDef, level: number ): WorldPoint[] {
	const refs = new Set(
		questMonsters( q ).map( facts.refForCodename ).filter( ( r ): r is number => r !== undefined )
	);
	return facts.atlas.filter( e => refs.has( e.refObjId ) && e.level <= level + LEVEL_ABOVE )
		.flatMap( e => e.points.map( p => toWorld( p.regionId, p.x, p.z ) ) );
}

function covers( facts: QuestFacts, q: QuestDef, level: number, center: WorldPoint ): boolean {
	return spawnPoints( facts, q, level ).some( p => distance( p, center ) <= AREA_RADIUS );
}

/*
================
questArea

The nearest spawn of the quest's monsters the character can fight,
centred on the spawn points around it.
================
*/
export function questArea( facts: QuestFacts, q: QuestDef, level: number, from: WorldPoint ): WorldPoint | undefined {
	const points = spawnPoints( facts, q, level );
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
}

export interface QuestPlan {
	// Finished quests to hand in.
	readonly handIn: readonly QuestRecord[];
	// Talk and delivery stages whose NPC the server points at.
	readonly visit: readonly QuestRecord[];
	// New quests to take.
	readonly take: readonly QuestDef[];
	// Where to hunt for the running quests when the hunt covers none.
	readonly area?: { readonly center: WorldPoint; readonly quest: string; };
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
		return !!at && distance( w.from, at ) <= MAX_FAR;
	};
	if ( !near( q.start ) ) return false;
	if ( !hunting( q ) ) return near( q.end );
	if ( champions( q ) || rareDrop( q ) ) return covers( w.facts, q, w.who.level, w.center );
	const area = questArea( w.facts, q, w.who.level, w.from );
	return !!area && distance( w.from, area ) <= MAX_FAR;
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
	const handIn = active.filter( x => readyToHandIn( x.r ) ).map( x => x.r );
	const open = active.filter( x => !readyToHandIn( x.r ) );
	const visit = open.filter( x => (!hunting( x.q ) || x.q.staged) && !!x.r.targetIds[0] ).map( x => x.r );
	const running = open.filter( x => hunting( x.q ) && !visit.includes( x.r ) ).map( x => x.q );
	let room = AUTO_MAX - running.length;
	const take: QuestDef[] = [];
	if ( mayTake ) {
		const pay = ( q: QuestDef ) => (q.exp + q.gold) / Math.max( effort( q ), 1 );
		const fits = availableQuests( w.cat, w.who ).filter( q => worthTaking( w, q ) )
			.sort( ( a, b ) => pay( b ) - pay( a ) );
		for ( const q of fits ) {
			// Talk and delivery quests take no hunting room, but stay few.
			if ( hunting( q ) ? room <= 0 : take.filter( t => !hunting( t ) ).length >= AUTO_MAX ) continue;
			if ( hunting( q ) ) room--;
			take.push( q );
		}
	}
	const next = [ ...running, ...take.filter( hunting ) ];
	const movable = next.filter( q => !champions( q ) && !rareDrop( q ) );
	let area: QuestPlan["area"];
	if ( !next.some( q => covers( w.facts, q, w.who.level, w.center ) ) ) {
		for ( const q of movable ) {
			const at = questArea( w.facts, q, w.who.level, w.from );
			if ( at && (!area || distance( w.from, at ) < distance( w.from, area.center )) ) {
				area = { center: at, quest: q.codename };
			}
		}
	}
	return { handIn, visit, take, area, champion: next.some( champions ) };
}

/*
================
questHunt

The running hunt moved to a quest's monsters (every ordinary target), and
with champions among its ranks when a quest asks for them.
================
*/
export function questHunt<
	P extends {
		readonly center: WorldPoint;
		readonly radius: number;
		readonly targets: readonly string[];
		readonly ranks: readonly string[];
	}
>( plan: P, center: WorldPoint | undefined, champion: boolean ): P {
	return {
		...plan,
		...(center ? { center, radius: AREA_RADIUS, targets: [] } : {}),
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
	private takeAt = 0;

	constructor(
		private readonly client: HeadlessClient,
		private readonly nav: NavQuery | null,
		private readonly store: Store | null,
		private readonly character: string
	) {}

	async step( cat: QuestCatalog, center: WorldPoint, now: number ): Promise<QuestStepPlan | undefined> {
		const c = this.client, from = c.localPosition()?.point;
		if ( !from || c.isDead() ) return undefined;
		const atlas = await loadAtlas( c );
		const facts: QuestFacts = {
			atlas,
			refForCodename,
			npcAt: code => {
				const p = places.find( x => x.codename === code );
				return p ? toWorld( p.regionId, p.x, p.z ) : undefined;
			}
		};
		const skip = new Set( [ ...this.refused ].filter( ( [, until] ) => until > now ).map( ( [id] ) => id ) );
		const world: QuestWorld = {
			cat,
			facts,
			who: who( c ),
			records: c.gameplay?.quests ?? [],
			from,
			center,
			skip
		};
		const due = questPlan( world, false );
		const mayTake = due.handIn.length > 0 || due.visit.length > 0 || now >= this.takeAt;
		const plan = mayTake ? questPlan( world, true ) : due;
		if ( mayTake ) this.takeAt = now + TAKE_EVERY_MS;
		const errand = plan.handIn.length || plan.visit.length || plan.take.length ?
			( abort: () => boolean ) => this.errand( cat, plan, abort ) :
			undefined;
		return { errand, area: plan.area, champion: plan.champion };
	}

	private async errand( cat: QuestCatalog, plan: QuestPlan, abort: () => boolean ): Promise<string> {
		const c = this.client, done: string[] = [];
		const walk = { abort, timeoutMs: NPC_WALK_MS };
		const run = async ( id: number, work: () => Promise<{ ok: boolean; text: string; }> ) => {
			try {
				const step = await work();
				done.push( step.text );
				if ( !step.ok ) this.refused.set( id, Date.now() + REFUSED_MS );
			} catch ( error ) {
				this.refused.set( id, Date.now() + UNREACHED_MS );
				done.push( error instanceof Error ? error.message : String( error ) );
			}
		};
		for ( const record of [ ...plan.handIn, ...plan.visit ] ) {
			if ( abort() ) break;
			const q = cat.byId.get( record.refId );
			await run( record.refId, async () => {
				if ( q ) await this.wearForStage( q, record );
				return turnInQuest( c, this.nav, cat, record, q ? this.picks( q ) : undefined, walk );
			} );
		}
		for ( const q of plan.take ) {
			if ( abort() ) break;
			await run( q.id, () => acceptQuest( c, this.nav, cat, q, walk ) );
		}
		return done.join( "; " ) || "nothing done";
	}

	private picks( q: QuestDef ): number[] | undefined {
		const ctx = lootContext( this.client, savedBuild( this.store, this.character ) );
		return rewardPicks( q, code => !lootJunk( code, ctx ), code => priceForCodename( code ) ?? 0 );
	}

	// A stage that wants an item worn when its NPC is spoken to.
	private async wearForStage( q: QuestDef, record: QuestRecord ) {
		const c = this.client;
		const npc = (record.targetIds[0] ? codenameForRef( record.targetIds[0] ) : undefined) ?? q.end;
		for ( const o of q.objectives ) {
			if ( !o.wear || o.end !== npc ) continue;
			const inventory = c.gameplay?.inventory ?? [];
			if ( inventory.some( i => i.slot < BAG_FIRST_SLOT && i.codename === o.wear ) ) continue;
			const item = inventory.find( i => i.slot >= BAG_FIRST_SLOT && i.codename === o.wear );
			if ( item && await moveAndWait( c, item.slot ) === undefined ) {
				c.note( "task", `Wore ${nameForCodename( o.wear )} for the quest` );
			}
		}
	}
}
