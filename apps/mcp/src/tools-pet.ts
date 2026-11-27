/*
===========================================================================

tools-pet.ts - the pick-up pet tool

sro_pet brings the grab pet out and turns its pickup on, so drops are
looted while the character keeps fighting; the hunt can then run with
loot=false. Owner, 2026-11-27: the pick-up pet saves the most time while
levelling, so it ships in the first wave. Pets come from the Item Mall
(sro_mall); a character must be level 5 to summon one.

===========================================================================
*/
import { z } from "zod";
import type { CosRecord, InventoryItem } from "@/engine/contracts/gameplay";
import type { HeadlessClient } from "./client";
import { fail, guard, ok, requireWorld, type Ctx } from "./context";
import { nameForCodename, nameForRef } from "./names";
import {
	formatRemaining,
	isPetExtension,
	petBagFill,
	PICKUP_BAND,
	pickupMode,
	pickupOn,
	summonerKind,
	summonerRefusal,
	type PickupChoice
} from "./pets";

const SUMMON_WAIT_MS = 8000;
// The server refuses a summon for 20 s after the last hit given or taken
// (server action/battlestate.go, battleStateMs) and the refusal leaves no
// state the client keeps, so a summon right after a hunt is tried again
// across that window: 3 tries of 8 s, 6 s apart, stay under a tool's 50 s.
const SUMMON_ATTEMPTS = 3;
const SUMMON_RETRY_MS = 6000;
const MODE_WAIT_MS = 4000;
const DEFAULT_CHOICE: PickupChoice = { gold: true, equipment: true, other: true, ownerless: true };

function ownPets( c: HeadlessClient ): CosRecord[] {
	return (c.gameplay?.cosRecords ?? []).filter( r => r.band === PICKUP_BAND );
}

function summoners( c: HeadlessClient ): InventoryItem[] {
	return (c.gameplay?.inventory ?? []).filter( i => summonerKind( i ) === "pickup" );
}

function itemName( item: InventoryItem ): string {
	return item.codename ? nameForCodename( item.codename ) : nameForRef( item.refObjId );
}

/*
================
petStatus
================
*/
export function petStatus( c: HeadlessClient ): string {
	const lines: string[] = [];
	const pets = ownPets( c );
	for ( const p of pets ) {
		const bag = petBagFill( p );
		const mode = p.commandMode ?? 0;
		lines.push(
			`Pick-up pet out: ${p.name || nameForRef( p.refObjId )} (gid ${p.gid}), pickup ${
				pickupOn( mode ) ? "ON" : "OFF"
			} [${
				[ mode & 1 ? "gold" : "", mode & 2 ? "equipment" : "", mode & 4 ? "other" : "" ].filter( Boolean ).join(
					", "
				) ||
				"nothing"
			}], bag ${bag.used}/${bag.size || "?"}${bag.size && bag.used >= bag.size ? " FULL" : ""}`
		);
	}
	for ( const s of summoners( c ) ) {
		lines.push(
			`Summon item in slot ${s.slot}: ${itemName( s )}, ${
				[ "", "never summoned", "out", "put away", "dead" ][s.summon?.state ?? 1] ?? "?"
			}, time left ${formatRemaining( s.summon?.remainingSeconds )}`
		);
	}
	const extensions = (c.gameplay?.inventory ?? []).filter( i => isPetExtension( i.codename ) );
	if ( extensions.length ) {
		lines.push( `Pet extensions in the bag: ${extensions.map( e => `slot ${e.slot}` ).join( ", " )}` );
	}
	if ( !lines.length ) {
		return "No pick-up pet and no pet summon item. Buy one in the Item Mall (sro_mall action=pets), then sro_pet action=summon.";
	}
	return lines.join( "\n" );
}

async function setPickup( c: HeadlessClient, pet: CosRecord, on: boolean, choice: PickupChoice ): Promise<boolean> {
	const mode = pickupMode( pet.commandMode ?? 0, on, choice );
	if ( mode === (pet.commandMode ?? 0) ) return true;
	c.command( { kind: "cos-behavior", gid: pet.gid, mode } );
	return c.sleepUntil(
		() => ownPets( c ).find( p => p.gid === pet.gid )?.commandMode === mode,
		MODE_WAIT_MS
	);
}

export function registerPetTools( ctx: Ctx ) {
	const { server } = ctx;

	server.registerTool(
		"sro_pet",
		{
			title: "Pick-up pet",
			description:
				"The grab pet that loots for you. action=status (default): pet, pickup mode, bag fill, time left. action=summon: bring it out and turn pickup on (needs level 5 and a pet summon item; buy one with sro_mall). action=pickup: turn pickup on or off and choose gold/equipment/other. action=dismiss: put it away. action=renew: add time with a pet extension item. With the pet looting, start hunts with loot=false.",
			inputSchema: {
				action: z.enum( [ "status", "summon", "pickup", "dismiss", "renew" ] ).default( "status" ),
				on: z.boolean().default( true ).describe( "pickup: on or off" ),
				gold: z.boolean().default( true ),
				equipment: z.boolean().default( true ),
				other: z.boolean().default( true ),
				ownerless: z.boolean().default( true ).describe( "Also take drops nobody owns any more" )
			}
		},
		guard( async ( a: {
			action: "status" | "summon" | "pickup" | "dismiss" | "renew";
			on: boolean;
			gold: boolean;
			equipment: boolean;
			other: boolean;
			ownerless: boolean;
		} ) => {
			const { c } = requireWorld( ctx );
			const choice: PickupChoice = {
				gold: a.gold,
				equipment: a.equipment,
				other: a.other,
				ownerless: a.ownerless
			};
			if ( a.action === "status" ) return ok( petStatus( c ) );

			if ( a.action === "summon" ) {
				const out = ownPets( c )[0];
				if ( out ) {
					const done = await setPickup( c, out, true, DEFAULT_CHOICE );
					return done ?
						ok( `The pet is already out; pickup is on.\n${petStatus( c )}` ) :
						fail( "The pet is out but did not take the pickup order." );
				}
				const items = summoners( c );
				if ( !items.length ) return fail( petStatus( c ) );
				const level = c.gameplay?.progression?.level ?? 0;
				if ( level && level < 5 ) return fail( "A pet can be summoned from level 5." );
				const reasons: string[] = [];
				const item = items.find( i => {
					const why = summonerRefusal( i );
					if ( why ) reasons.push( `${itemName( i )}: ${why}` );
					return !why;
				} );
				if ( !item ) return fail( `No summon item can bring a pet out: ${reasons.join( "; " )}.` );
				// The error field keeps the last refusal of anything (a loot pickup, a move):
				// only one that changed after this use belongs to the summon.
				const errorBefore = c.gameplay?.error;
				let came = false;
				for ( let attempt = 0; attempt < SUMMON_ATTEMPTS && !came; attempt++ ) {
					if ( attempt ) await c.sleepUntil( () => ownPets( c ).length > 0, SUMMON_RETRY_MS );
					if ( ownPets( c ).length ) break;
					c.command( { kind: "item-use", slot: item.slot } );
					came = await c.sleepUntil( () => ownPets( c ).length > 0, SUMMON_WAIT_MS );
				}
				came = ownPets( c ).length > 0;
				if ( !came ) {
					const error = c.gameplay?.error;
					return fail(
						`The pet did not come out${
							error && error !== errorBefore ? `: ${String( error )}` : ""
						}. The game refuses a summon for 20 s after the last hit, and while sitting or casting: move away from monsters and try again.`
					);
				}
				const pet = ownPets( c )[0];
				const picking = await setPickup( c, pet, true, DEFAULT_CHOICE );
				return ok(
					`${
						picking ?
							"Pet out, pickup on." :
							"Pet out, but pickup did not switch on yet: try sro_pet action=pickup."
					}\n${petStatus( c )}`
				);
			}

			const pet = ownPets( c )[0];
			if ( a.action === "pickup" ) {
				if ( !pet ) return fail( "No pick-up pet is out. sro_pet action=summon first." );
				const done = await setPickup( c, pet, a.on, choice );
				return done ? ok( petStatus( c ) ) : fail( "The pet did not take the order (too far away?)." );
			}
			if ( a.action === "dismiss" ) {
				if ( !pet ) return fail( "No pick-up pet is out." );
				c.command( { kind: "cos-cancel", gid: pet.gid } );
				const gone = await c.sleepUntil( () => !ownPets( c ).some( p => p.gid === pet.gid ), SUMMON_WAIT_MS );
				return gone ?
					ok( "The pet is put away." ) :
					fail( "The pet did not go (it must be within 100 units)." );
			}
			// renew
			const ext = (c.gameplay?.inventory ?? []).find( i => isPetExtension( i.codename ) );
			const target = summoners( c ).find( i => i.summon && i.summon.state !== 1 );
			if ( !ext ) return fail( "No pet extension item in the bag. Buy one with sro_mall." );
			if ( !target ) return fail( "No summoned pet record to renew." );
			const before = target.summon?.remainingSeconds ?? 0;
			c.command( { kind: "item-use", slot: ext.slot, summonerSlot: target.slot } );
			const renewed = await c.sleepUntil(
				() =>
					((c.gameplay?.inventory ?? []).find( i => i.slot === target.slot )?.summon?.remainingSeconds ?? 0) >
						before + 60,
				SUMMON_WAIT_MS
			);
			return renewed ? ok( `Renewed.\n${petStatus( c )}` ) : fail( "The renewal was not confirmed." );
		} )
	);
}
