---
name: sro-pet
title: Pets: pick-up and attack
description: Get a pick-up (grab) pet and keep it looting, so the character never stops fighting to pick things up - the biggest time saver while levelling - and know the attack pet that fights beside it. Use at level 5 and above when no pet is out, when the pet bag is full or its time runs low, or when the player says "pet nhặt đồ", "mua pet", "thú chiến đấu", "cho thú đánh cùng", "pick-up pet", "attack pet".
version: 0.2.0
wave: 1
priority: P0
stages: [T1, T2, T3, T4]
roles: all
tools: [sro_pet, sro_mall, sro_hunt_start, sro_inventory, sro_status]
benchmark: tools/live/wave1.mjs
---
# Pick-up pet

A grab pet walks to drops and loots them for you while you keep fighting; gold goes straight to you,
items into the pet's bag. It never hungers and monsters ignore it. It needs level 5 to summon.

## Get one (once)

1. `sro_pet` - if a pet summon item is already in the bag, skip to Summon.
2. `sro_mall action=pets` - the pick-up pets (rabbit, squirrel, monkey, cat, glider...) are about 88 silk
   for 28 days; the attack pets (wolf, fox, bear...) are another thing (below). Every account starts with
   100,000 silk, so buying one is always right.
3. `sro_mall action=buy offer=#<package id>`.

## Summon and keep it working

- `sro_pet action=summon` brings it out and turns pickup on. The owner's list (2026-11-27), for the pet and
  the character alike: gold, gear, herbs (HP, MP and all-round potions), elixirs, and the worn bow's or
  crossbow's ammunition; the pet also takes the monsters' scraps (alchemy materials), sold on the next town trip
  (owner, 2026-12-03) - nothing else (no cures, lucky powder, stones or tablets). An older pet is switched
  to it once by itself ("The pet now picks up gold, gear, herbs, elixirs, scraps and the worn bow's ammunition").
  In the player's window the same list applies while you play ("AI pet pickup: gold, gear, herbs, elixirs,
  scraps, arrows"); when the player takes the controls, their own pickup settings come back.
  The game refuses a summon
  for 20 s after the last hit; the tool keeps trying across that window, so call it right after `sro_hunt_stop`.
  If it still fails, a monster is still on you: finish it or step away, then summon.
- The pet comes back by itself after a teleport, death or new login; check `sro_pet` at session start.
- With the pet out and pickup on, the hunt leaves the pet's drops (gold too, when its mode takes gold) to the
  pet by itself; `loot=false` is no longer needed.
- Pickup choices: `sro_pet action=pickup equipment=false` only when the player asks to leave gear on the
  ground; a mode you set yourself is left alone afterwards.
- Gear the pet brings in is checked between fights and worn at once when it fits the build and beats the
  worn piece ("Wore ..."); the rest sells on the full-bag trip.

## "The pet picks up junk" / "the pet picks nothing up"

- Scraps are picked up to be sold, 250 to a slot, and plain gear the pet brings is sold on the full-bag trip. Tell
  the player that first.
- Switch gear pickup off only when they say they want no gear picked up at all, and say what it costs: rare
  drops stay on the ground too. Switching it off for a "junk" complaint made the player report that the pet
  had stopped picking up (2026-11-28).
- "Picks nothing up": `sro_pet` shows the mode; `equipment` off or pickup OFF is the usual cause
  (`sro_pet action=pickup equipment=true`).

## Upkeep

| Sign in `sro_pet` | Do |
| --- | --- |
| bag FULL or nearly full | nothing: the hunt moves pet items into your bag ("The pet bag was full: took N items into the bag"), and when both are full it goes to town by itself (sro-town-trip) |
| time left under 1 day | buy a pet extension ("Clock of Reincarnation") in the mall, then `sro_pet action=renew` |
| pickup OFF | `sro_pet action=pickup` |
| pet not out | `sro_pet action=summon` (not while fighting) |

## The attack pet (wolf, fox, bear, crow, penguin, kangaroo)

A second pet that fights beside you; both can be out at once. The hunt does all of it by itself from level 5:

- buys one in the Item Mall (99 silk, the kind differs by character) when 1,000 silk are there, and calls it at the
  field. The game refuses a summon for 20 s after the last hit, so the hunt may stop for that long once ("A moment
  without fighting, to call the attack pet"): that is no idling;
- lets it follow at first: it starts at level 1 and grows on your kills, fighting or not (level 21 after a minute at
  this shard's EXP). It is sent at your target once that is at most 3 levels over it. Grown, it has 3 to 5 times your
  HP and takes hits for you;
- feeds it under 40% (it loses half its strength under 30% and dies at 0; a full one lasts 8 hours) and heals it under
  half HP, with what the bag holds. A town errand stops at the Stable-Keeper for a Grass of Life (25,000 gold, revives a
  dead pet), food (1,000), pills (81) and kits, for at most 30% of the gold;
- cures it: a poison on the pet ticks on after the fight down to 1 HP, and only the pet's own pills
  (`ITEM_COS_P_CURE_ALL_*`) end it, not yours. The runtime gives them, on a ride too.

`sro_pet` and the status show it: level, HP, food, or dead. The player does not want it: `sro_pet action=dismiss
pet=attack` puts it away for good, `sro_pet action=summon pet=attack` brings it back. Its summon item is a switch: one
use calls the pet, a second puts it away, so never use it twice with `sro_use_item`.
