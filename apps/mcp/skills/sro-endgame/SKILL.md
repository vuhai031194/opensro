---
name: sro-endgame
title: Events and end game
description: Take part in the shard's events - the daily Capture the Flag, fortress war with the guild, seasonal events when they run - following each event's rules and schedule. Use when the player asks about events, "flag war", "công thành", "sự kiện", or when an event notice arrives.
version: 0.1.0
wave: 4
priority: P3
stages: [T4]
roles: all
tools: [sro_event, sro_guild, sro_wait, sro_hunt_start, sro_npc, sro_npc_talk, sro_status, sro_notes]
benchmark: test/meta.test.ts
---
# Events and end game

`sro_event` says what runs and when on this shard.

| Event | How | Notes |
| --- | --- | --- |
| Capture the Flag | `sro_event action=flagwar` during sign-up (19:50-20:00 UTC daily), level 20+ | needs 4 players or it is cancelled; PvP inside, allowed |
| Fortress war | the guild master applies Sun-Tue; war Wednesday 20:00-22:00 | guild level 3+, 7+ members; only with the player's go-ahead |
| Seasonal events (Christmas snow slaves, Halloween boxes) | hunting during the event window; trade the drops at So-ok | switched off on this local server for now |
| So-ok survival arena | talk to Event So-ok | switched off on this local server for now |

## Rules

- Events with PvP against real players are allowed, but ask the player before signing up.
- During a seasonal event, normal hunting (sro-leveling) already collects its drops; hand them in on town
  trips.
- After an event, save what worked with `sro_notes`.
