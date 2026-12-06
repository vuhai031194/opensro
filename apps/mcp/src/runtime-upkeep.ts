/*
===========================================================================

runtime-upkeep.ts - the build, gear and repairs, the pet and bag trips, the quickslots

Part of the runtime (runtime.ts), split by responsibility: each function
runs with the Runtime as its this, and the class binds it by name, so the
runtime's state stays in one place.

===========================================================================
*/
import {
	closeNpc,
	freeBagSlots,
	goToNpc,
	inTown,
	nearestPlace,
	openShop,
	potionBagCount,
	potionCount,
	potionSlot,
	repairAll,
	restock,
	wornLow,
	BAG_FIRST_SLOT
} from "./actions";
import { equippedWeaponKind } from "@/engine/foundation/gameplay/press-admission";
import { openStorage } from "./storage";
import { applyBuild, planFor, savedBuild } from "./growth";
import { lineGeneration } from "./guide";
import { skillGearFits } from "./gear";
import {
	junkNow,
	petSupplies,
	keptGear,
	saleText,
	sellJunk,
	takeFromPet,
	storeAway,
	storeNow,
	unloadPet,
	upgradesNow,
	wearUpgrades
} from "./outfit";
import {
	DEFAULT_PICKUP,
	ownPets,
	PET_SUMMON_LEVEL,
	petBagFill,
	pickupMode,
	PICKUP_SHORT,
	pickupOn,
	setPickup,
	summonerRefusal,
	summoners,
	summonPickupPet
} from "./pets";
import { buyUpgrades, jewelleryDue } from "./shop-gear";
import { stableVisit } from "./attack-pet";
import { controlSkillKind, nameForCodename, nameForSkill } from "./names";
import { pickupFilter } from "./loot";
import { enhanceErrand } from "./runtime-enhance";
import {
	SNOW_SHIELD,
	TRIP_TIMEOUT_MS,
	LEAVE_TOWN_DEFAULT,
	SUPPLY_TRIP_MINUTES,
	SUPPLY_TRIP_MAX,
	SUPPLY_TRIP_ROUNDS,
	SUPPLY_KEEP_GOLD,
	workingPlan
} from "./runtime-shared";
import type { HuntPlan } from "./runtime";
import type { HuntState } from "./runtime-shared";
import type { Runtime } from "./runtime";
import { shopsClosed } from "./shop-gate";

// Gear is repaired in town at this share of durability left, and from the
// field at this one.
const TOWN_REPAIR_SHARE = 0.5;
const FIELD_REPAIR_SHARE = 0.12;
// The quickslots the AI fills (owner, 2026-11-27): what the hunt uses, in
// order - attacks in rotation order, buffs (imbues first), the HP potion
// (a bag first), the MP potion, a return scroll, a resurrection scroll -
// from F1 key 1 on, then F2 and F3 (hotbar slot = page * 10 + key, the
// tenth key being "0"). Only slots that differ are rewritten, only slots
// the AI wrote are ever cleared, and never while the player holds the
// controls (the hunt is held then). Checked every QUICKSLOT_CHECK_MS.
// The pick-up pet (owner, 2026-11-27): a hunt that holds a usable pick-up
// pet summon item and has no pet out summons it and turns its pickup on,
// as sro_pet summon does; the model kept forgetting. Tried at most every
// PET_RETRY_MS, between fights (a summon is refused 20 s after a hit).
const PET_RETRY_MS = 60000;
// The build applied by the hunt (skills session request, 2026-11-27): a
// level-10 character kept a one-level mastery gap (-10% EXP) with the SP
// to close it, because nothing ran sro_build action=apply until the model
// thought of it. Between fights, at most every BUILD_CHECK_MS, the hunt
// spends what the saved build's plan says the points pay for now.
const BUILD_CHECK_MS = 30000;
// The gear the hunt keeps by itself (outfit.ts; owner, 2026-11-27: a level-10
// archer wore its starter bow with a better one in the bag, its pet's bag
// full of wearable gear and 100k gold unspent). Between fights it wears
// upgrades and takes the pet's potions, arrows and scrolls into the bag, at
// most every OUTFIT_CHECK_MS, or OUTFIT_SOON_MS after the bags changed (a
// loot, a purchase).
const OUTFIT_CHECK_MS = 60000;
const OUTFIT_SOON_MS = 5000;
// Town errands sell junk where they are, then look for shop upgrades with
// the gold above the supply reserve plus GEAR_KEEP_GOLD: each gear shop
// once per character level (a new level opens a new degree's goods).
const GEAR_KEEP_GOLD = 20000;
const GEAR_SHOPS = [ "Blacksmith", "Protector Trader" ];
// Jewellery comes from its own shop, asked only when a worn piece is behind
// (shop-gear.ts jewelleryDue): a level-70 bow wore a degree 4 necklace and
// rings with 18 million gold (play, 2026-12-03).
const JEWELLERY_SHOP = "Accessory Trader";
const QUICKSLOT_PAGES = 3;
const QUICKSLOT_KEYS = 10;
const QUICKSLOT_EMPTY = 0;
const QUICKSLOT_ITEM = 0x46;
const QUICKSLOT_SKILL = 0x49;
const QUICKSLOT_CHECK_MS = 5000;
const IMBUE_SKILL = /_GIGONGTA_/;
// The Chinese lines worth keeping up when a plan names no buff (codename
// families): the imbues, the ice and fire guards, the attack, shield, hit and
// range buffs, the Bicheon and Heuksal defences. No heal, detection, wall or
// teleport; the speed line is speedSkill's. Snow Shield pays damage with MP:
// only a full-INT build keeps it up (owner, 2026-11-29).
const AUTO_BUFF =
	/^SKILL_CH_(?:(?:COLD|LIGHTNING|FIRE)_GIGONGTA|(?:COLD|FIRE)_GANGGI|FIRE_(?:GONGUP|SHIELD)|LIGHTNING_(?:GWANTONG|JIPJUNG)|SWORD_SHIELD(?:PD)?|SPEAR_SPIN|BOW_(?:CALL|NORMAL))_[A-Z]_/;
const RETURN_SCROLL_ITEM = /^(ITEM_ETC_SCROLL_RETURN_(0[0-9]|NEWBIE_[0-9]+)|ITEM_MALL_RETURN_SCROLL_HIGH_SPEED)$/;
const RESURRECTION_ITEM = /RESURRECTION/;
const REPAIR_GAP_MS = 10 * 60000;
// A full bag (owner, 2026-11-27: "Khi đầy thùng đồ thì về thành bán đồ và
// sửa đồ xong sau đó mới ra farm tiếp"). Between fights, every
// BAG_CHECK_MS: a pick-up pet whose bag is full while the character's
// has more than BAG_TRIP_FREE free slots hands up to PET_HANDOVER_MAX
// items over, so it picks on. With BAG_TRIP_FREE free or fewer, whatever
// the pet's bag holds, the hunt goes to BAG_TRIP_SHOP (owner, 2026-11-27: a
// nearly full bag waited for the pet's bag to fill too). It:
// sells what is not kept (outfit.ts junkNow), repairs, tops up
// the HP potions, buys gear upgrades, and walks back to its area. Fewer
// than BAG_TRIP_MIN_SALE things to sell, or a trip that left the bag
// nearly full, is said once and not walked again for BAG_TRIP_RETRY_MS.
const BAG_CHECK_MS = 5000;
const BAG_TRIP_FREE = 5;
const BAG_TRIP_MIN_SALE = 3;
const BAG_TRIP_RETRY_MS = 30 * 60000;
const BAG_TRIP_SHOP = "Blacksmith";
const PET_HANDOVER_MAX = 10;
// How long the game's full-bag refusal of the pet is believed.
const PET_REFUSAL_MS = 2 * 60000;
// How long a storage seen full is believed full: the player may clear it.
const STORAGE_FULL_MS = 60 * 60000;
// Kept pieces an errand names, with why.
const KEPT_TOLD = 4;

/*
================
buildTick

Between fights, at most every BUILD_CHECK_MS: when the saved build's
plan has a step the points pay for (a level-up brought SP or stat
points, or the SP grew to the next price), spend them as sro_build
action=apply does, each change in a note. A run that spent nothing is
not tried again until the level or the points change. The player
taking the controls ends a run between steps.
================
*/
export function buildTick( this: Runtime, now: number ) {
	const c = this.client, p = c.gameplay?.progression;
	if ( this.building || !p || now < this.buildCheckAt || this.held() ) return;
	this.buildCheckAt = now + BUILD_CHECK_MS;
	const key = `${p.level}:${p.skillPoints}:${p.statPoints}`;
	if ( key === this.buildStuckAt ) return;
	const build = savedBuild( this.deps.store, this.deps.character );
	if ( !build || !planFor( c, build ).length ) return;
	this.building = true;
	void applyBuild( c, build, () => this.held() || !c.inWorld() || c.isDead() ).then( result => {
		for ( const change of result.changes ) {
			c.note( "hunt", change.kind === "skill" ? change.text : `Build: ${change.text}` );
		}
		if ( result.refused ) c.note( "hunt", `Build: stopped, ${result.refused}` );
		const after = c.gameplay?.progression;
		this.buildStuckAt = result.changes.length || !after ?
			"" :
			`${after.level}:${after.skillPoints}:${after.statPoints}`;
	} ).catch( () => {
		// Out of the world mid-run: the next check starts over.
	} ).finally( () => {
		this.building = false;
	} );
}

/*
================
bagsKey

A cheap fingerprint of the bag and the pets' bags: it changes with a
loot, a purchase or a move.
================
*/
export function bagsKey( this: Runtime ): string {
	const c = this.client;
	const rows = [
		...(c.gameplay?.inventory ?? []),
		...(c.gameplay?.cosRecords ?? []).flatMap( pet => pet.inventory ?? [] )
	];
	return `${rows.length}:${rows.reduce( ( sum, i ) => (sum * 31 + i.refObjId + i.slot * 7 + i.quantity) % 1e9, 0 )}`;
}

/*
================
outfitTick

Between fights: wear the upgrades the bag or a pick-up pet's bag holds
and take the pet's supplies into the bag (outfit.ts), each in a note.
Not while the player holds the controls.
================
*/
export function outfitTick( this: Runtime, now: number ) {
	const c = this.client;
	if ( this.outfitting || this.held() ) return;
	const key = this.bagsKey();
	const changed = key !== this.outfitKey;
	if ( !changed && now < this.outfitCheckAt ) return;
	if ( changed && now - this.outfitAt < OUTFIT_SOON_MS ) return;
	this.outfitKey = key;
	this.outfitAt = now;
	this.outfitCheckAt = now + OUTFIT_CHECK_MS;
	const level = c.gameplay?.progression?.level ?? 0;
	if ( level !== this.outfitLevel ) {
		this.outfitFailed.clear();
		this.outfitLevel = level;
	}
	const build = savedBuild( this.deps.store, this.deps.character );
	const wear = upgradesNow( c, build, true, this.outfitFailed ).length > 0;
	if ( !wear && !petSupplies( c, build ).length ) return;
	this.outfitting = true;
	const stop = () => this.held() || !c.inWorld() || c.isDead();
	void (async () => {
		for ( const note of await wearUpgrades( c, build, true, this.outfitFailed, stop ) ) c.note( "hunt", note );
		const taken = await unloadPet( c, stop, build );
		if ( taken.length ) c.note( "hunt", taken.join( "; " ) );
	})().catch( () => {
		// Out of the world mid-run: the next check starts over.
	} ).finally( () => {
		this.outfitting = false;
		this.outfitKey = this.bagsKey();
	} );
}

/*
================
townOutfit

The gear part of a town errand, run after its own business: sell the
junk (outfit.ts junkNow) at the NPC just visited, then, with gold above
the supply reserve plus GEAR_KEEP_GOLD, buy each gear shop's upgrades,
wear them and sell what they replaced. Each town's gear shops are looked at
once per character level. Never fails the errand: a refusal is a note.
================
*/
export async function townOutfit( this: Runtime, at: string | undefined ): Promise<string[]> {
	const c = this.client;
	const build = savedBuild( this.deps.store, this.deps.character );
	const notes: string[] = [];
	const visit = async ( npc: string ) => {
		await goToNpc( c, this.deps.nav, { name: npc }, TRIP_TIMEOUT_MS, () => this.taskAborted );
		await openShop( c );
	};
	const sellHere = async () => {
		const sold = await sellJunk( c, build, true );
		if ( sold.count ) notes.push( `${saleText( sold )}.` );
		if ( sold.refused ) notes.push( `Not sold: ${sold.refused}.` );
		const left = junkNow( c, build, true );
		if ( left.length ) {
			const pets = left.filter( x => x.pet ).length;
			notes.push( `${left.length} junk items left unsold (${pets} in a pet bag).` );
		}
	};
	try {
		if ( at && junkNow( c, build, true ).length ) {
			await visit( at );
			await sellHere();
			closeNpc( c );
		}
		const kept = at ? keptGear( c, build ) : [];
		if ( kept.length ) notes.push( `Kept in the bag: ${kept.slice( 0, KEPT_TOLD ).join( ", " )}.` );
		const gold = Number( c.gameplay?.progression?.gold ?? 0 );
		const keep = Math.floor( gold * SUPPLY_KEEP_GOLD ) + GEAR_KEEP_GOLD;
		const level = c.gameplay?.progression?.level ?? 0;
		const shops = jewelleryDue( c.gameplay?.inventory ?? [], level ) ?
			[ ...GEAR_SHOPS, JEWELLERY_SHOP ] :
			GEAR_SHOPS;
		for ( const npc of build?.shopGear === false ? [] : shops ) {
			if ( this.taskAborted || Number( c.gameplay?.progression?.gold ?? 0 ) <= keep ) break;
			// Each town's own: Donwhang's goods end two degrees under Hotan's, and
			// having looked there a level-41 bow walked past Hotan's with a
			// degree 1 cap on and 780,000 gold (play, 2026-12-04).
			const at = nearestPlace( c, npc )?.at,
				shop = at ? `${npc} ${Math.round( at.x )},${Math.round( at.y )}` : npc;
			if ( this.gearShopLevel.get( shop ) === level ) continue;
			this.gearShopLevel.set( shop, level );
			await visit( npc );
			const bought = await buyUpgrades( c, build, keep, () => this.taskAborted );
			notes.push( ...bought.map( line => `${line}.` ) );
			if ( bought.length ) await sellHere();
			closeNpc( c );
		}
	} catch ( error ) {
		closeNpc( c );
		notes.push( `Gear errand stopped: ${error instanceof Error ? error.message : String( error )}` );
	}
	notes.push( ...await enhanceErrand( this ), ...await stableVisit( this, TRIP_TIMEOUT_MS ) );
	for ( const line of notes ) c.note( "task", line );
	return notes;
}

/*
================
petTick

Between fights with no pick-up pet out: summon one the bag can bring
out, pickup on for everything. With one out: petModeTick.
================
*/
export function petTick( this: Runtime ) {
	const c = this.client, now = Date.now();
	// The pet picks the owner's list only (loot.ts pickupFilter): the
	// worn weapon names the ammunition.
	c.petPickupFilter( pickupFilter( equippedWeaponKind( c.gameplay?.inventory ?? [] ), true ) );
	if ( this.petSummoning ) return;
	const out = ownPets( c )[0];
	if ( out ) {
		this.petModeTick( out.gid, out.commandMode ?? 0 );
		return;
	}
	if ( now - this.petTriedAt < PET_RETRY_MS ) return;
	if ( (c.gameplay?.progression?.level ?? 0) < PET_SUMMON_LEVEL ) return;
	if ( !summoners( c ).some( i => !summonerRefusal( i ) ) || this.attackers().size ) return;
	this.petTriedAt = now;
	this.petSummoning = true;
	void summonPickupPet( c )
		.then( r => {
			if ( r.ok ) c.note( "hunt", "Summoned the pick-up pet (pickup on)" );
		} )
		.catch( () => undefined )
		.finally( () => {
			this.petSummoning = false;
		} );
}

/*
================
petModeTick

A pick-up pet out with its pickup on but not taking all that
DEFAULT_PICKUP names (one summoned under the earlier default keeps its
mode) is set to it, once per pet: a pet whose pickup is off, or whose
mode the model chose (petPickupChosen), is left as it is.
================
*/
export function petModeTick( this: Runtime, gid: number, mode: number ) {
	if ( this.petModeSeen.has( gid ) || this.held() ) return;
	this.petModeSeen.add( gid );
	if ( !pickupOn( mode ) || pickupMode( mode, true, DEFAULT_PICKUP ) === mode ) return;
	const c = this.client, pet = ownPets( c ).find( p => p.gid === gid );
	if ( !pet ) return;
	this.petSummoning = true;
	void setPickup( c, pet, true, DEFAULT_PICKUP )
		.then( done => {
			if ( done ) c.note( "hunt", `The pet now picks up ${PICKUP_SHORT}` );
		} )
		.catch( () => undefined )
		.finally( () => {
			this.petSummoning = false;
		} );
}

/*
================
bagTick

A full bag between fights (BAG_TRIP_FREE): first the pet's load into
the character's bag while it has room (handOver), then the town trip
(bagTrip), or, with nothing to sell, a word once. True when the trip
took the hunt over.
================
*/
export function bagTick( this: Runtime, h: HuntState, now: number ): boolean {
	const c = this.client;
	if ( h.returnTo || this.handingOver || this.held() || now < this.bagCheckAt ) return false;
	this.bagCheckAt = now + BAG_CHECK_MS;
	const free = freeBagSlots( c );
	if ( free === undefined ) return false;
	const pets = ownPets( c ).filter( p => pickupOn( p.commandMode ) );
	// The game's own refusal counts too: it called a bag full at 138 of 140
	// (play, 2026-11-30).
	const refused = now - (c.petBagRefusedAt ?? 0) < PET_REFUSAL_MS;
	const petFull = pets.length > 0 && (refused || pets.every( p => {
		const fill = petBagFill( p );
		return fill.size > 0 && fill.used >= fill.size;
	} ));
	if ( petFull && free > BAG_TRIP_FREE ) {
		c.petBagRefusedAt = 0;
		this.handOver( pets[0].gid );
		return false;
	}
	if ( free > BAG_TRIP_FREE || now < this.bagTripBlockedUntil ) return false;
	const state = `${free} free${petFull ? ", pet bag full" : ""}`;
	const build = savedBuild( this.deps.store, this.deps.character );
	// A storage that was full takes nothing: its goods are no reason to go
	// (play, 2026-11-29: a trip of five minutes sold and stored nothing).
	// Unless it holds outgrown gear, which the trip sells.
	const full = !this.storedOutgrown && this.storageFullAt > 0 && now - this.storageFullAt < STORAGE_FULL_MS;
	const clear = junkNow( c, build, true ).length + (full ? 0 : storeNow( c, build ).length);
	if ( clear < BAG_TRIP_MIN_SALE ) {
		this.bagTripBlockedUntil = now + BAG_TRIP_RETRY_MS;
		c.note(
			"hunt",
			`Bag full (${state}) with nothing to sell or store: everything in it is in use; the hunt goes on, picking nothing up`
		);
		return false;
	}
	c.note( "task", `Bag full (${state}): going to town to sell and repair` );
	return this.runTask( "bag full: sell and repair", () => this.bagTrip( workingPlan( h ) ) );
}

/*
================
handOver

The pick-up pet's bag is full while the character's has room: take up
to PET_HANDOVER_MAX of its items into the bag, keeping BAG_TRIP_FREE
free, so the pet picks on. Runs beside the hunt; one note.
================
*/
export function handOver( this: Runtime, gid: number ) {
	const c = this.client;
	this.handingOver = true;
	void (async () => {
		let moved = 0;
		for ( let i = 0; i < PET_HANDOVER_MAX; i++ ) {
			const pet = ownPets( c ).find( p => p.gid === gid ), item = pet?.inventory?.[0];
			if ( !pet || !item || this.held() || !c.inWorld() || (freeBagSlots( c ) ?? 0) <= BAG_TRIP_FREE ) break;
			if ( await takeFromPet( c, pet, item ) === undefined ) break;
			moved++;
		}
		if ( moved ) c.note( "hunt", `The pet bag was full: took ${moved} items into the bag so the pet picks on` );
	})().catch( () => undefined ).finally( () => {
		this.handingOver = false;
	} );
}

/*
================
bagTrip

The full bag's errand: at BAG_TRIP_SHOP (a return scroll first when
far, goToNpc), sell what is not kept from the bag and the pet's
(junkNow), repair, then the HP potions short of a hunt's worth
(topUpStock) and the gear shops' upgrades (townOutfit). The walk back
is runTask's. A bag still nearly full is said, and no trip follows for
BAG_TRIP_RETRY_MS.
================
*/
export async function bagTrip( this: Runtime, plan: HuntPlan ): Promise<string> {
	const c = this.client, build = savedBuild( this.deps.store, this.deps.character );
	const done: string[] = [];
	const why = ( error: unknown ) => error instanceof Error ? error.message : String( error );
	await goToNpc( c, this.deps.nav, { name: BAG_TRIP_SHOP }, TRIP_TIMEOUT_MS, () => this.taskAborted );
	await openShop( c );
	// Wear what is better first: the sale takes every other piece.
	for ( const note of await wearUpgrades( c, build, true, this.outfitFailed, () => this.taskAborted ) ) {
		done.push( note );
	}
	const sold = await sellJunk( c, build, true );
	done.push( sold.count ? saleText( sold ) : "Sold nothing" );
	if ( sold.refused ) done.push( `not sold: ${sold.refused}` );
	const kept = keptGear( c, build );
	if ( kept.length ) done.push( `kept ${kept.slice( 0, KEPT_TOLD ).join( ", " )}` );
	try {
		const cost = await repairAll( c );
		done.push( cost ? `repaired for ${cost} gold` : "nothing to repair" );
	} catch ( error ) {
		done.push( `no repair (${why( error )})` );
	}
	closeNpc( c );
	if ( !this.taskAborted && (storeNow( c, build ).length || this.storedOutgrown) ) {
		try {
			await openStorage( c, this.deps.nav, () => this.taskAborted );
			this.rememberStorage();
			const kept = await storeAway( c, build, () => this.taskAborted );
			if ( /full/i.test( kept.refused ?? "" ) ) this.storageFullAt = Date.now();
			done.push( `stored ${kept.count} items${kept.refused ? ` (then ${kept.refused})` : ""}` );
			done.push( ...await this.enhanceFromStorage() );
			closeNpc( c );
			if ( this.storedOutgrown && !this.taskAborted ) done.push( await this.cleanStorage() );
		} catch ( error ) {
			done.push( `nothing stored (${why( error )})` );
		}
		closeNpc( c );
	}
	const stock = this.taskAborted ? null : this.topUpStock();
	if ( stock ) {
		const gold = Number( c.gameplay?.progression?.gold ?? 0 );
		try {
			done.push(
				await restock(
					c,
					this.deps.nav,
					stock.npc,
					stock.item,
					stock.quantity,
					TRIP_TIMEOUT_MS,
					() => this.taskAborted,
					Math.floor( gold * SUPPLY_KEEP_GOLD )
				)
			);
		} catch ( error ) {
			done.push( `no potions bought (${why( error )})` );
		}
	}
	if ( !this.taskAborted ) done.push( ...await this.townOutfit( undefined ) );
	const free = freeBagSlots( c ) ?? 0;
	if ( free <= BAG_TRIP_FREE ) {
		this.bagTripBlockedUntil = Date.now() + BAG_TRIP_RETRY_MS;
		done.push(
			`The bag is still nearly full (${free} free): what is left is in use`
		);
	}
	done.push( `back to (${plan.center.x.toFixed( 0 )}, ${plan.center.y.toFixed( 0 )})` );
	return done.join( "; " );
}

/*
================
topUpStock

The HP potions a full bag's trip buys: up to what a supply trip would
(supplyTick's quantity), so another trip does not follow minutes later.
Nothing with a mall potion bag, enough already, or a purse that buys
none.
================
*/
export function topUpStock( this: Runtime ): { npc: string; item: string; quantity: number; } | null {
	const c = this.client;
	if ( potionBagCount( c, "hp" ) > 0 ) return null;
	const own = this.rules.find( r => r.enabled !== false && r.do.action === "restock" )?.do;
	const stock = own?.action === "restock" ?
		{ npc: own.npc, item: own.item, quantity: own.quantity } :
		{ ...LEAVE_TOWN_DEFAULT };
	const want = Math.min(
		SUPPLY_TRIP_MAX,
		Math.max(
			stock.quantity,
			Math.ceil(
				this.burnPerMinute() * (SUPPLY_TRIP_MINUTES + SUPPLY_TRIP_ROUNDS * this.lastSupplyTripMs / 60000)
			)
		)
	);
	const left = potionCount( c, "hp" );
	if ( left >= want || this.restockAffordable( stock.item ) ) return null;
	return { ...stock, quantity: want - left };
}

/*
================
autoBuffs

The learned buffs a plan that names none keeps up: the newest generation of
each AUTO_BUFF line and one imbue (oneImbue). Every hunt of a day was
started without a list, and an INT archer fought it with no imbue (play,
2026-11-28). Rebuilt only when the learned skills change.
================
*/
export function autoBuffs( this: Runtime, plan: HuntPlan ): readonly number[] {
	const g = this.client.gameplay, learned = g?.skills ?? [];
	const key = learned.join( "," );
	if ( key === this.autoBuffKey ) return this.autoBuffList;
	// Snow Shield for full INT, and for the hybrid beside it in the trial.
	const stats = savedBuild( this.deps.store, this.deps.character )?.stats;
	const warded = stats === "int" || stats === "hybrid";
	const known = new Set( learned );
	const lines = new Map<string, { readonly id: number; readonly name: string; }>();
	for ( const row of g?.skillCatalog ?? [] ) {
		const wanted = AUTO_BUFF.test( row.name ) || warded && SNOW_SHIELD.test( row.name );
		if ( !known.has( row.id ) || row.passive || !wanted ) continue;
		const family = lineGeneration( row.name )?.family ?? row.name;
		const had = lines.get( family );
		// The later letter and level of a line sort later by codename.
		if ( !had || row.name > had.name ) lines.set( family, row );
	}
	this.autoBuffKey = key;
	this.autoBuffList = this.oneImbue( { ...plan, buffs: [ ...lines.values() ].map( row => row.id ) } ).buffs;
	return this.autoBuffList;
}

/*
================
usableBuffs

The plan's buffs, or the learned ones when it names none (autoBuffs), at
the levels learned, less those the worn gear cannot
cast (gear.ts skillGearFits: a shield buff beside a bow). Read afresh
each round, since the gear changes; each skipped buff is noted once per
plan.
================
*/
export function usableBuffs( this: Runtime, plan: HuntPlan ): number[] {
	const g = this.client.gameplay, inventory = g?.inventory ?? [];
	const row = ( id: number ) => g?.skillCatalog?.find( s => s.id === id );
	const out: number[] = [];
	const wanted = plan.buffs.length ? plan.buffs.map( b => this.currentSkill( b ) ) : this.autoBuffs( plan );
	// An area freeze named as a buff would hold nothing but the training.
	for ( const id of wanted.filter( b => !controlSkillKind( b ) ) ) {
		if ( skillGearFits( row( id ), inventory ) ) {
			out.push( id );
			continue;
		}
		// A two-handed weapon raises the Fire Shield with a borrowed shield.
		if ( this.borrowedFireShield( [ id ] ) !== undefined ) continue;
		const key = `${plan.buffs.join( "," )}|${id}`;
		if ( this.gearSkipped.has( key ) ) continue;
		this.gearSkipped.add( key );
		this.client.note(
			"hunt",
			`Skipping ${
				nameForSkill( row( id )?.name ) || `skill ${id}`
			}: the worn gear cannot cast it (a shield buff needs a shield)`
		);
	}
	// The learned speed skill is kept up like a buff of the plan (owner,
	// 2026-11-27: the speed ran out and the character never cast it).
	const speed = this.speedSkill();
	if ( speed !== undefined && !out.includes( speed ) ) out.push( speed );
	return out;
}

/*
================
quickslotLayout

What the AI's quickslots should hold for plan, each with its hotbar
slot (F1 key 1 on) and a label for the note.
================
*/
export function quickslotLayout(
	this: Runtime,
	plan: HuntPlan
): { slot: number; kind: number; payload: number; label: string; }[] {
	const c = this.client, g = c.gameplay, inventory = g?.inventory ?? [];
	const wanted: { kind: number; payload: number; label: string; }[] = [];
	const add = ( kind: number, payload: number, label: string ) => {
		if ( !wanted.some( w => w.kind === kind && w.payload === payload ) ) {
			wanted.push( { kind, payload, label } );
		}
	};
	const row = ( id: number ) => g?.skillCatalog?.find( s => s.id === id );
	const skill = ( id: number ) => add( QUICKSLOT_SKILL, id, nameForSkill( row( id )?.name ) || `skill ${id}` );
	const item = ( slot: number | undefined ) => {
		const held = slot === undefined ? undefined : inventory.find( i => i.slot === slot );
		if ( held ) add( QUICKSLOT_ITEM, held.slot - BAG_FIRST_SLOT, nameForCodename( held.codename ) );
	};
	for ( const id of this.attackSkills( plan ) ) skill( id );
	// The self-defence holds too, for the owner taking the controls.
	for ( const id of this.controlSkills() ) skill( id );
	const buffs = this.usableBuffs( plan );
	const imbue = ( id: number ) => IMBUE_SKILL.test( row( id )?.name ?? "" ) ? 0 : 1;
	for ( const id of [ ...buffs ].sort( ( a, b ) => imbue( a ) - imbue( b ) ) ) skill( id );
	item( potionSlot( c, "hp" ) );
	item( potionSlot( c, "mp" ) );
	const bag = ( pattern: RegExp ) =>
		inventory.find( i => i.slot >= BAG_FIRST_SLOT && i.quantity > 0 && pattern.test( i.codename ?? "" ) )?.slot;
	// The mall's Instant Return first: the quickest.
	item( bag( /^ITEM_MALL_RETURN_SCROLL_HIGH_SPEED$/ ) ?? bag( RETURN_SCROLL_ITEM ) );
	item( bag( RESURRECTION_ITEM ) );
	return wanted.slice( 0, QUICKSLOT_PAGES * QUICKSLOT_KEYS ).map( ( w, i ) => ({
		...w,
		slot: Math.floor( i / QUICKSLOT_KEYS ) * QUICKSLOT_KEYS + (i % QUICKSLOT_KEYS) + 1
	}) );
}

/*
================
syncQuickslots

Write the layout's slots that differ from the bar, clear the slots the
AI wrote before and no longer needs, and note the layout when it
changed. The player's own bindings elsewhere are never touched.
================
*/
export function syncQuickslots( this: Runtime, plan: HuntPlan, force = false ) {
	const c = this.client, now = Date.now();
	if ( !force && now - this.quickslotsAt < QUICKSLOT_CHECK_MS ) return;
	this.quickslotsAt = now;
	const layout = this.quickslotLayout( plan );
	const key = layout.map( w => `${w.slot}:${w.kind}:${w.payload}` ).join( ";" );
	if ( key === this.quickslotKey ) return;
	const bar = new Map( (c.gameplay?.quickSlots ?? []).map( q => [ q.slot, q ] ) );
	for ( const w of layout ) {
		const have = bar.get( w.slot );
		if ( !have || have.kind !== w.kind || have.payload !== w.payload ) {
			c.command( { kind: "quickslot-set", binding: { slot: w.slot, kind: w.kind, payload: w.payload } } );
		}
		this.quickslotsOwned.add( w.slot );
	}
	for ( const slot of [ ...this.quickslotsOwned ] ) {
		if ( layout.some( w => w.slot === slot ) ) continue;
		c.command( { kind: "quickslot-set", binding: { slot, kind: QUICKSLOT_EMPTY, payload: 0 } } );
		this.quickslotsOwned.delete( slot );
	}
	this.quickslotKey = key;
	if ( !layout.length ) return;
	const pages: string[] = [];
	for ( let page = 0; page < QUICKSLOT_PAGES; page++ ) {
		const keys = layout.filter( w => Math.floor( (w.slot - 1) / QUICKSLOT_KEYS ) === page ).map( w =>
			`${
				(w.slot - 1) % QUICKSLOT_KEYS === QUICKSLOT_KEYS - 1 ?
					0 :
					(w.slot - 1) % QUICKSLOT_KEYS + 1
			} ${w.label}`
		);
		if ( keys.length ) pages.push( `F${page + 1} ${keys.join( ", " )}` );
	}
	c.note( "hunt", `Quickslots: ${pages.join( "; " )}` );
}

/*
================
repairBeforeLeaving / wearTick

Gear worn to TOWN_REPAIR_SHARE is repaired while the hunt is still in
town; worn to FIELD_REPAIR_SHARE out hunting, a repair trip goes before
it breaks. A weapon broke five minutes into a hunt that left town
without a look at it (playtest, 2026-11-28).
================
*/
export async function repairBeforeLeaving( this: Runtime ) {
	const c = this.client;
	if ( !inTown( c ) || !wornLow( c, TOWN_REPAIR_SHARE ) ) return;
	try {
		c.note( "task", await this.repairErrand( "Blacksmith" ) );
	} catch ( error ) {
		c.note( "task", `Leaving without repairs: ${error instanceof Error ? error.message : String( error )}` );
	}
}

export function wearTick( this: Runtime, now: number ): boolean {
	if ( now - this.repairAskedAt < REPAIR_GAP_MS || !wornLow( this.client, FIELD_REPAIR_SHARE ) ) return false;
	this.repairAskedAt = now;
	this.client.note( "hunt", "Gear is nearly broken: going to the Blacksmith before it breaks" );
	return this.runTask( "repair worn gear", () => this.repairErrand( "Blacksmith" ) );
}

/*
================
weaponBroken

A cast refused for a broken weapon: a repair errand at the Blacksmith,
at most once per REPAIR_GAP_MS; the hunt resumes after it.
================
*/
export function weaponBroken( this: Runtime, now: number ) {
	if ( this.task || now - this.repairAskedAt < REPAIR_GAP_MS ) return;
	this.repairAskedAt = now;
	this.client.note( "hunt", "The weapon is broken: going to the Blacksmith for a repair" );
	this.runTask( "repair the broken weapon", () => this.repairErrand( "Blacksmith" ) );
}

/*
================
repairErrand

Walk to npc, repair everything worn, then the gear errand there
(townOutfit). The repair rule, a broken weapon and sro_repair send it.
================
*/
export async function repairErrand( this: Runtime, npcName: string ): Promise<string> {
	const c = this.client;
	// A co-operator's smith answers another window: no walk for nothing.
	const closed = shopsClosed( this );
	if ( closed ) throw new Error( closed );
	const { npc } = await goToNpc( c, this.deps.nav, { name: npcName }, TRIP_TIMEOUT_MS );
	// A repair that failed does not end the errand: two trips in a row sold and
	// enhanced nothing for it (play, 2026-12-04).
	let repaired: string;
	try {
		const cost = await repairAll( c );
		repaired = cost ?
			`${npc.name} repaired everything for ${cost} gold.` :
			`Nothing was worn down, so ${npc.name} had nothing to repair.`;
	} catch ( error ) {
		repaired = error instanceof Error ? error.message : String( error );
	}
	closeNpc( c );
	return [ repaired, ...await this.townOutfit( npcName ) ].join( " " );
}
