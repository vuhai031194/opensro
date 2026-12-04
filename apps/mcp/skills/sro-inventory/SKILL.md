---
name: sro-inventory
title: Bag, loot and storage
description: Keep the bag from ever stopping the hunt - decide what to keep, sell, store or leave, tune what the pet picks up, and use the account storage. Use when free bag slots run low, after a rare drop, on town trips, or when the player says "túi đầy", "cất đồ vào kho", "đừng nhặt đồ trắng".
version: 0.1.0
wave: 2
priority: P1
stages: [T1, T2, T3, T4]
roles: all
tools: [sro_inventory, sro_storage, sro_shop_sell, sro_pet, sro_hunt_start, sro_command, sro_guide]
benchmark: tools/live/wave1.mjs
---
# Bag, loot and storage

## Four kinds of item

| Kind | Examples | Do |
| --- | --- | --- |
| Use | potions, scrolls, arrows, gear you wear or will wear soon | keep in the bag |
| Sell | every normal piece of gear not worn now (plussed and blue ones too) except the best piece for a slot that will beat the worn one at its level, other weapons' ammunition, alchemy materials | the full-bag trip sells them, the pet's too |
| Store | seal gear (Star, Moon, Sun) not worn now, alchemy stones, tablets, powder, elixirs (owner: kept in storage, never left in the bags) | the full-bag trip stores them by itself |
| Leave | nothing that sells: when the bag and the pet bag fill, go to town, sell and repair, then hunt on | sro-town-trip |

Owner's rule (2026-11-28): the only gear worth keeping is Seal of Star, Moon or Sun. Seal gear outgrown
(a lower degree than the worn piece, or never wearable) is sold by the runtime to make storage room
(`sro_storage action=list` names it, `action=clean` sells it now). Never sell elixirs, except shield elixirs for a build that carries no shield
(bow, spear, glaive: the runtime sells them; owner, 2026-11-29). Normal gear is kept "for later" only when it will beat what is worn: the best one for each slot, which the
runtime wears at its level (owner, 2026-11-30). The bag's weak potions and pills (stronger ones held), plain potions once mall bags as strong hold
300 drinks, and arrows above 5,000 are sold on town trips.

## Keep space

- Under 5 free slots: next town trip sells and stores (sro-town-trip). When the bag and the pet bag are
  both full, the hunt goes by itself: town, sell, repair, top up potions, then back to the same hunt
  ("Bag full ...: going to town to sell and repair"; owner's rule).
- `sro_command {"kind":"inventory-sort"}` tidies the bag.
- `sro_guide topic=gear` first: a drop may be an upgrade to wear, not to sell.

## Pickup

- Owner's list (2026-11-27), for the pet and the character: gold, gear, herbs (HP, MP, all-round
  potions), elixirs, and the worn bow's or crossbow's ammunition. The pet also takes the monsters' scraps
  (alchemy materials), sold on the next town trip (2026-12-03). Nothing else is picked up. Gear sells
  in town and is worn at once when it beats the worn piece. Turn gear off with
  `sro_pet action=pickup equipment=false` only when the player asks.
- Without a pet: the hunt loots the same list without the scraps (`loot=true`), plus a held quest's own drops.

## Storage

- `sro_storage` lists the account storage (shared by the account's characters) at the nearest
  Storage-keeper; `deposit`, `withdraw`, `gold_in`, `gold_out`.
- Some goods cost a small fee to store; withdrawing is free.
