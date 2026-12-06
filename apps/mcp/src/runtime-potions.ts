/*
===========================================================================

runtime-potions.ts - the auto-potion: when to drink, and what

Part of the runtime (runtime.ts). Which drink restores the most, and which
still cools or runs, is actions.ts potionSlot's and runningPotion's; this
owns the lines the drinks are taken at and what is told of them.

===========================================================================
*/
import { potionCount, potionSlot, runningPotion } from "./actions";
import { nameForCodename } from "./names";
import type { Runtime } from "./runtime";
import { restingLine } from "./runtime-control";
import { zombied } from "./runtime-cure";
import { hpLine } from "./runtime-shared";
import { noteDrink } from "./runtime-supplies";

const POTION_GAP_MS = 1500;

/*
================
drinkPotions

A potion whose item cooldown is still running is not pressed: the
client would refuse it and the press would only cost a tick. A zombie
drinks nothing that restores HP.
================
*/
export function drinkPotions( this: Runtime ) {
	const rule = this.potion, me = this.client.localVitals();
	if ( !rule.enabled || !me?.maxHp ) return;
	const now = Date.now();
	const hpPct = ((me.hp ?? me.maxHp) / me.maxHp) * 100;
	// A zombie's HP potion is damage: seven drunk in three seconds killed one
	// (play, 2026-11-29). The pill goes first (cureTick), the potion after.
	const zombie = zombied( this.client );
	const line = Math.max( hpLine( rule.hpBelow, this.client.gameplay?.progression?.level ?? 0 ), restingLine( this ) );
	if ( !zombie && hpPct < line && now - this.lastHpPotionAt > POTION_GAP_MS ) {
		const slot = potionSlot( this.client, "hp", false, s => this.coolingItem( s ) );
		if ( slot !== undefined ) {
			// Only a use the client's lane took is a drink: one it holds back
			// is tried again next tick, and said once (useItem).
			if ( !this.coolingItem( slot ) && this.useItem( slot, false, "hp" ) ) {
				this.lastHpPotionAt = now;
				noteDrink( this, hpPct, now );
				// One line a potion: five vanished in three fights with no
				// trace of where they went (playtest, 2026-11-27).
				const item = this.client.gameplay?.inventory?.find( i => i.slot === slot );
				this.client.note(
					"potion",
					`Drank ${nameForCodename( item?.codename )} at ${Math.round( hpPct )}% HP (${
						Math.max( 0, potionCount( this.client, "hp" ) - 1 )
					} HP potions left)`
				);
			}
			this.warnedNoHpPotion = false;
		} else if ( !this.warnedNoHpPotion && !potionCount( this.client, "hp" ) ) {
			this.client.note( "no-potion", "HP is low and there are no HP potions in the bag" );
			this.warnedNoHpPotion = true;
		}
	}
	if ( me.maxMp ) {
		const mpPct = ((me.mp ?? me.maxMp) / me.maxMp) * 100;
		if ( mpPct < rule.mpBelow && now - this.lastMpPotionAt > POTION_GAP_MS ) {
			const slot = potionSlot( this.client, "mp", zombie, s => this.coolingItem( s ) );
			if ( slot !== undefined && !this.coolingItem( slot ) && this.useItem( slot, false, "mp" ) ) {
				this.lastMpPotionAt = now;
			}
		}
	}
}

export function coolingItem( this: Runtime, slot: number ): boolean {
	const g = this.client.gameplay, item = g?.inventory?.find( i => i.slot === slot );
	if ( !item || runningPotion( this.client, item.codename ?? "" ) ) return !!item;
	const now = this.client.simTimeMs;
	return (g?.itemCooldowns ?? []).some( cd => cd.refObjId === item.refObjId && cd.startedAtMs + cd.durationMs > now );
}
