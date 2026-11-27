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
| Sell | white gear below your degree, plain drops, quest leftovers | sell on the next town trip |
| Store | blue (magic) gear, elixirs, stones, event items, gear for later or for another character | `sro_storage action=deposit` |
| Leave | when the pet bag and your bag are both near full | turn off pickup of that kind |

Never sell or drop rare goods (blue items, elixirs, stones) on your own; ask the player.

## Keep space

- Under 5 free slots: next town trip sells and stores (sro-town-trip).
- `sro_command {"kind":"inventory-sort"}` tidies the bag.
- `sro_guide topic=gear` first: a drop may be an upgrade to wear, not to sell.

## Pickup

- With a pick-up pet: `sro_pet action=pickup equipment=false` stops picking up white gear at high level;
  gold and other goods keep coming.
- Without a pet: the hunt loots (`loot=true`); hunt with `loot=false` when the bag is nearly full.

## Storage

- `sro_storage` lists the account storage (shared by the account's characters) at the nearest
  Storage-keeper; `deposit`, `withdraw`, `gold_in`, `gold_out`.
- Some goods cost a small fee to store; withdrawing is free.
