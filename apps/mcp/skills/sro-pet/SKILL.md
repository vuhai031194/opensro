---
name: sro-pet
title: Pick-up pet
description: Get a pick-up (grab) pet and keep it looting, so the character never stops fighting to pick things up - the biggest time saver while levelling. Use at level 5 and above when no pet is out, when the pet bag is full or its time runs low, or when the player says "pet nhặt đồ", "mua pet", "pick-up pet".
version: 0.1.0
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
   for 28 days; the attack pets (wolf, fox, bear...) are a different thing. Every account starts with
   100,000 silk, so buying one is always right.
3. `sro_mall action=buy offer=#<package id>`.

## Summon and keep it working

- `sro_pet action=summon` brings it out and turns pickup on (gold, equipment, other). The game refuses a summon
  for 20 s after the last hit; the tool keeps trying across that window, so call it right after `sro_hunt_stop`.
  If it still fails, a monster is still on you: finish it or step away, then summon.
- The pet comes back by itself after a teleport, death or new login; check `sro_pet` at session start.
- With the pet out and pickup on, the hunt leaves the pet's drops (gold too, when its mode takes gold) to the
  pet by itself; `loot=false` is no longer needed.
- Pickup choices: `sro_pet action=pickup equipment=false` if the player does not want white gear.

## Upkeep

| Sign in `sro_pet` | Do |
| --- | --- |
| bag FULL or nearly full | sro-town-trip: sell what the pet carries |
| time left under 1 day | buy a pet extension ("Clock of Reincarnation") in the mall, then `sro_pet action=renew` |
| pickup OFF | `sro_pet action=pickup` |
| pet not out | `sro_pet action=summon` (not while fighting) |
