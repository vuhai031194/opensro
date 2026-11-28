---
name: sro-travel
title: Travel far
description: Cross the map fast and safely - town gates, ferries and soldier hops for a fee, return scrolls back to town, walking only for short trips. Use when a hunting area or quest is in another region, to get back to town from far away, or when the player says "đi Đôn Hoàng", "về thành", "dịch chuyển", "travel to".
version: 0.1.0
wave: 2
priority: P1
stages: [T1, T2, T3, T4]
roles: all
tools: [sro_teleport, sro_move, sro_use_item, sro_mall, sro_places, sro_status, sro_wait, sro_guide]
benchmark: tools/live/wave1.mjs
---
# Travel far

| Trip | Use |
| --- | --- |
| Under about 2 minutes on foot | `sro_move` (or let the hunt walk there) |
| To another town or region | `sro_teleport`: the town's Dimensional Gate, a ferry or a soldier hop |
| Back to town from the field | a return scroll (`sro_use_item name=return`), not a long walk |
| Back to the field after a town errand | a Reverse Return Scroll (17 silk) to where the return scroll was read, instead of walking back (sro-mall) |
| A long walk anyway (over about 400 units) | a speed scroll first: the runtime uses or buys one (+100%, 60 min) |

## The hunt crosses by itself

Walks of the hunt, of its errands and to NPCs take a ferry or a town gate on the way when the goal lies
across it ("Going by China East Ferry to Western China East Ferry (500 gold)"). Do not take it by hand
first: only wait. `sro_teleport` is for trips the player names.

## Teleports

1. `sro_teleport` lists the teleport points near you and where each goes, with fee and level band.
2. `sro_teleport action=go to=<name or #id>` walks to the nearest point that goes there and travels.
   A long walk can stop at the call's time limit: call again.
3. The server is the judge: a refused trip says why (gold, level, a transport animal out).
4. Gates refuse a character with a summoned transport (trade runs go on the road).
5. The way back costs the same fare (Jangan to Donwhang is 5,000 gold each way). Go only with twice the
   fare plus the potions you will need there (about 12,000 gold for Donwhang), or with a return scroll for
   the way home. A character that cannot afford it keeps levelling near its town; at level 6 potions cost
   about 60 gold each, so that is usually well past level 10.

## Return scrolls

- Keep 2-3. The instant scrolls from the Item Mall cost a few silk (`sro_mall search=return`).
- Using one takes a few seconds to tens of seconds; moving does not cancel it, a death does.
- It takes you to the town gate of your recall point (your race's main town until you set another).

## New region

After arriving, `sro_guide topic=hunt` from the new town finds areas there; `sro_places` finds its NPCs.
