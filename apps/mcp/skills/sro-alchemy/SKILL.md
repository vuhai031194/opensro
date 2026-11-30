---
name: sro-alchemy
title: Enhancement (+N), only when asked
description: Reinforce gear with elixirs and lucky powder, but only when the player explicitly asks for it, never on the AI's own initiative. Use when the player says "cường hoá", "đập đồ lên +5", "enhance my weapon", "use the elixirs".
version: 0.1.0
wave: 3
priority: P2
stages: [T2, T3, T4]
roles: all
tools: [sro_alchemy, sro_equip, sro_inventory, sro_mall, sro_guide]
benchmark: tools/live/wave1.mjs
---
# Enhancement (+N), only when asked

Owner rule: the AI enhances nothing unless the player asks. Elixirs that drop go to storage (sro-inventory)
until then.

## When the storage runs full

Elixirs are kept, with one exception (owner, 2026-11-29): a build whose weapons carry no shield (bow,
spear, glaive) sells its shield elixirs, from the bags and the storage. The player may allow them to be used up instead: with the storage at 15 free slots
or fewer, or 20 or more elixirs of one family stored, town trips then enhance each worn piece under +5, the
weapon first, with a stored lucky powder of its degree, and wear it again (rolls up to +5 only reset the
plus on failure; nothing is destroyed). Above +5 a failed roll can destroy the item: only by hand, with the
player's word and protective stones. It is off until switched on:
`sro_alchemy player_asked=true auto_when_full=true` (false switches it off). Switch it on only when the
player of this session said so.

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
