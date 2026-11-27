---
name: sro-hunter
title: Hunter escort
description: Protect traders and fight thieves for hunter job EXP and a share of trade profit - join the hunters, wear the suit, party with a trader, escort the cargo, kill thieves and thief bandits. Use from level 20 when the player chooses the hunter job or says "hộ tống", "làm thợ săn", "escort".
version: 0.1.0
wave: 4
priority: P3
stages: [T2, T3, T4]
roles: [hunter]
tools: [sro_job, sro_party, sro_follow, sro_look, sro_attack, sro_cast, sro_hunt_start, sro_hunt_stop, sro_wait, sro_status]
benchmark: tools/live/party-check.mjs
---
# Hunter escort

PvP is allowed on this shard. A hunter fights thieves (players wearing the thief suit) and the thief
monsters that ambush caravans; traders are allies.

## Once

1. `sro_job action=join job=hunter alias=<2-12 letters>` at the hunter guild.
2. `sro_job action=suit_on`. Put the suit on before forming the party: traders and hunters may party
   together, unsuited players only with unsuited.

## Escort

1. Party with the trader: the player's own trader AI, or a trader the player named (sro-party).
2. `sro_follow name=<trader> distance=8` on the road.
3. When bandits or a thief appear (`sro_look`: players with the thief job, monsters around the cargo):
   `sro_attack` them; use attack skills with `sro_cast`. Stay within 100 units of the trader to share the
   profit and EXP when the cargo is sold.
4. Do not chase a thief away from the cargo.

## Weekly reward

Hunters earn from a weekly pool; claiming it at the hunter guild is a later step for this tool set.
