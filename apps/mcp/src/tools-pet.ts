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
import { attackPet, attackPetLine, setPetWanted, summonAttackPet } from "./attack-pet";
import { fail, guard, ok, requireWorld, type Ctx } from "./context";
import { nameForCodename, nameForRef } from "./names";
import {
	DEFAULT_PICKUP,
	formatRemaining,
	isPetExtension,
	ownPets,
	petBagFill,
	pickupOn,
	setPickup,
	summoners,
	summonPickupPet,
	SUMMON_WAIT_MS,
	type PickupChoice
} from "./pets";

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
	const fighter = attackPetLine( c );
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
		lines.push(
			"No pick-up pet and no pet summon item. Buy one in the Item Mall (sro_mall action=pets), then sro_pet action=summon."
		);
	}
	lines.push( fighter ?? "No attack pet: the hunt buys one by itself with silk to spare (sro_pet pet=attack)." );
	return lines.join( "\n" );
}

export function registerPetTools( ctx: Ctx ) {
	const { server } = ctx;

	server.registerTool(
		"sro_pet",
		{
			title: "Pick-up pet",
			description:
				"The grab pet that loots for you, and the attack pet that fights beside you (pet=attack; the hunt buys, calls, feeds and revives it by itself). action=status (default): the pets, pickup mode, bag fill, time left. action=summon: bring it out and turn pickup on (needs level 5 and a pet summon item; buy one with sro_mall). action=pickup: turn pickup on or off and choose gold/equipment/other. action=dismiss: put it away. action=renew: add time with a pet extension item. With the pet looting, start hunts with loot=false.",
			inputSchema: {
				action: z.enum( [ "status", "summon", "pickup", "dismiss", "renew" ] ).default( "status" ),
				pet: z.enum( [ "pickup", "attack" ] ).default( "pickup" ).describe(
					"summon, dismiss: which pet. attack: the one that fights beside you; dismissed, it stays away until summoned again"
				),
				on: z.boolean().default( true ).describe( "pickup: on or off" ),
				gold: z.boolean().default( true ),
				equipment: z.boolean().default( true ).describe(
					"Gear drops too: on by default; a full bag's town trip sells what the build does not use"
				),
				other: z.boolean().default( true ),
				ownerless: z.boolean().default( true ).describe( "Also take drops nobody owns any more" )
			}
		},
		guard( async ( a: {
			action: "status" | "summon" | "pickup" | "dismiss" | "renew";
			pet: "pickup" | "attack";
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

			if ( a.pet === "attack" && (a.action === "summon" || a.action === "dismiss") ) {
				const rt = ctx.session.runtime;
				if ( rt ) setPetWanted( rt, a.action === "summon" );
				if ( a.action === "summon" ) {
					const r = await summonAttackPet( c );
					return r.ok ?
						ok( `${r.text}
${petStatus( c )}` ) :
						fail( r.text );
				}
				const fighter = attackPet( c );
				if ( !fighter ) return ok( "No attack pet is out, and none will be called." );
				c.command( { kind: "cos-cancel", gid: fighter.gid } );
				const gone = await c.sleepUntil( () => !attackPet( c ), SUMMON_WAIT_MS );
				return gone ?
					ok( "The attack pet is put away and stays away until sro_pet action=summon pet=attack." ) :
					fail( "The pet did not go (it must be within 100 units)." );
			}

			if ( a.action === "summon" ) {
				const r = await summonPickupPet( c );
				return r.ok ?
					ok( `${r.text}
${petStatus( c )}` ) :
					fail( r.text );
			}

			const pet = ownPets( c )[0];
			if ( a.action === "pickup" ) {
				if ( !pet ) return fail( "No pick-up pet is out. sro_pet action=summon first." );
				const done = await setPickup( c, pet, a.on, choice );
				// The model's own choice: the runtime leaves this pet's mode alone.
				ctx.session.runtime?.petPickupChosen( pet.gid );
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
