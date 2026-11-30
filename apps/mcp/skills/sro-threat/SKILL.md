---
name: sro-threat
title: Danger and PvP
description: Survive danger - player killers, strong monsters and uniques passing by, being surrounded - and fight other players only when it pays (PvP is allowed on this shard). Use on player-near, strong-near, unique-near, low-hp, when attacked by a player, or when the player says "đánh nó", "chạy đi", "có PK".
version: 0.1.0
wave: 2
priority: P1
stages: [T1, T2, T3, T4]
roles: all
tools: [sro_look, sro_wait, sro_attack, sro_cast, sro_berserk, sro_use_item, sro_hunt_stop, sro_hunt_start, sro_rules_set, sro_notes, sro_status]
benchmark: tools/live/social-check.mjs
---
# Danger and PvP

PvP is allowed on this shard (owner decision). The game's own PK rules decide who may hit whom and what it
costs; fighting players is a choice, never a habit.

## Read the danger

`sro_look` shows players, monsters (level, rank, HP) and distance. Compare levels and HP with yours.

| Situation | Do |
| --- | --- |
| A unique or a giant walks into your area | not hunting it: `sro_hunt_stop`, step away 40+ units, resume when it is gone |
| HP drops fast against a strong monster while hunting | wait: the hunt kites it itself (Snow Shield, freeze, dash or walk away; rest and fight again only if the hunt chose it, else leave it; sro-combat) |
| HP drops more than half in a few seconds by hand | freeze it (`sro_cast`), dash or walk away, potions; a return scroll (`sro_use_item name=return`) only when nothing else works |
| Surrounded by more monsters than you can kill | a full berserk gauge (`sro_berserk`) and fight, or retreat to the area's edge and let the runtime take them one by one |
| A player attacks you and is clearly weaker (lower level, low HP) | fight back: `sro_attack` the player, your attack skills with `sro_cast` |
| A player attacks you and is stronger or in a group | return scroll, tell your player, save a danger note |
| Your player says to attack someone | attack only that character; stop when told |

## Never

- Start a fight with a player on your own initiative.
- Chase a fleeing player into an unknown area.
- Fight while the player has taken the controls.

## Rules to keep

Offer the player these playbook rules (sro-playbook): notify when a player comes within 30 units; stop
hunting when a strong monster comes within 25.
