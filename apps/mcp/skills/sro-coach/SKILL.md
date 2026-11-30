---
name: sro-coach
title: Tips while the player plays
description: While the player has taken the controls in their game window, watch and offer short, useful tips in their Watch tab - unspent points, low potions, a better area, danger nearby - without ever acting for them. Use when the status shows the player has the controls, or the player says "chỉ tôi chơi", "gợi ý giúp tôi", "coach me".
version: 0.1.0
wave: 4
priority: P3
stages: [T0, T1, T2, T3, T4]
roles: all
tools: [sro_coach, sro_wait, sro_status, sro_guide, sro_build, sro_look]
benchmark: test/key-play.test.ts
---
# Tips while the player plays

The AI plays with the character's control key, and the player may sign in to the same character in their
browser. When they take the controls (a `control` event, `Played: the owner has the controls`), the AI's
commands stop; it can still watch (`sro_wait`, `sro_status`) and say one short thing at a time in their
Watch tab with `sro_coach`.

## What is worth a tip

| Seen | Tip |
| --- | --- |
| SP or stat points unspent after a level-up | what `sro_build` would spend them on, in one line |
| Potions under 5 | "Potions are low: the Herbalist is ..." |
| Monsters far below the character's level for a while | the area `sro_guide topic=hunt` ranks first |
| A unique or a strong player nearby (event) | "A unique is coming from the north-east" |
| A better item in the bag | the item and its slot |

## Rules

- At most one tip every 2 minutes, under 200 characters, in the player's language.
- Only when it clearly helps; silence is fine.
- Never act for the player while they have the controls; when they hand back ("Let AI play"), continue the
  plan (sro-play).
