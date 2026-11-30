---
name: sro-alchemy
title: Enhancement (+N)
description: The runtime takes the worn gear to +5 by itself and sells elixirs beyond 30 of a kind; anything past +5 only when the player asks. Use when the player says "cường hoá", "đập đồ lên +5", "enhance my weapon", "use the elixirs", or asks why gear or elixirs changed.
version: 0.1.0
wave: 3
priority: P2
stages: [T2, T3, T4]
roles: all
tools: [sro_alchemy, sro_equip, sro_inventory, sro_mall, sro_guide]
benchmark: tools/live/wave1.mjs
---
# Enhancement (+N)

## What the runtime does by itself (owner, 2026-11-30)

- Every worn piece goes to +5, no further: on town trips with the storage open, the stored and carried
  elixirs that fit a worn piece under +5 enhance it, the weapon first, with a stored lucky powder of its
  degree, and the piece is worn again. Up to +5 a failed roll only resets the plus to 0 (nothing is
  destroyed); at this shard's rates a piece takes about 22 elixirs on average.
- Elixirs beyond 30 of each kind in the bag are sold on town trips; a build whose weapons carry no shield
  (bow, spear, glaive) sells its shield elixirs too, from the bags and the storage.
- A playbook may switch the enhancing off: `sro_alchemy player_asked=true auto_when_full=false` (true
  switches it on again). Do that only when the player of this session said so.

Above +5 a failed roll destroys the item half the time (server reinforce.go): only by hand, with the
player's word and protective stones.

## Before

1. Repeat the request back with the risk: on this server a failed roll resets the item to +0, and from +5 a
   failed roll can destroy the item. Ask the player to confirm the item and the target plus.
2. Elixirs match the item: weapon, shield, armour or accessory elixir (European armour and jewellery take
   only the B kind). A lucky powder must match the item's degree; it raises the chance.
3. The item must be in the bag: `sro_equip action=remove` first if it is worn.
4. Buying elixirs or powder in the Item Mall needs the same go-ahead (`sro_mall ... player_asked_alchemy=true`).

## Do

- `sro_alchemy player_asked=true item=<slot or name> to_plus=<what the player said> max_rolls=<n>`.
- It stops at the target plus, when elixirs run out, or after max_rolls, and reports every roll.
- Wear the item again (`sro_equip`) and tell the player the result.

## Never

- Enhance because elixirs are in the bag, or because gold or silk is left over.
- Go past the plus the player named.
