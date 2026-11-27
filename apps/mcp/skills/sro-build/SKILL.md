---
name: sro-build
title: Build the character
description: Choose one clear build with the player and follow it - masteries, SP, STR/INT points, which skills to learn and in what order - so points never pile up unspent. Use when creating a character, after level-ups, when SP or stat points are unspent, or when the player asks "nên học gì", "cộng điểm thế nào", "what should I learn".
version: 0.1.0
wave: 1
priority: P0
stages: [T0, T1, T2, T3, T4]
roles: [melee, ranged, magic, support]
tools: [sro_build, sro_guide, sro_train, sro_raise_stat, sro_skills, sro_hunt_start, sro_connect]
args:
  build: bicheon, pacheon, force, heuksal, nuker, warrior or cleric
benchmark: tools/live/grind.mjs
---
# Build the character

## Choose once

0. `sro_facts topic=masteries` - what each mastery's skill lines do here and the mastery level each opens
   at. Pure STR or pure INT scales damage far better than a split (sro_facts topic=combat).
1. `sro_build` shows the saved build, or the list of builds when none is saved.
2. Agree the build with the player. Without a preference, take the build that matches the character's
   weapon and race:
   - melee: `bicheon` (sword/blade, Chinese) or `warrior` (European)
   - ranged: `pacheon` (bow, Chinese)
   - support: `force` (Chinese) or `cleric` (European) - heals, cures and resurrection, best in a party
   - magic: `nuker` (Heuksal + Fire + Cold, pure INT: the community's spear nuker). Heuksal gives its
     attacks from mastery 5; Fire's imbue and nukes (Flame Wave from 30) carry the damage later.
   Every Chinese build trains three masteries - a weapon mastery and two elements - because the mastery
   total is 300 with each mastery capped at the character level, so all three keep up. A build saved with
   two masteries gains its third by itself; to change a build's masteries, `sro_build action=set` again.
   The elements' own attacks open late (Fire's Flame Wave at 30, Lightning's Shock Lion Shout at 17,
   Cold Wave at 12): a build without a weapon mastery has nothing to fight with early.
   A new character is created with the build's weapon (`create_weapon`, see sro-play "New character").
3. `sro_build action=set build=<key>`. It is kept across sessions; change it only when the player asks.
   A custom build: `sro_build action=set masteries=[...] stats=str|int|hybrid`.

## Spend points

- After every level-up and at the start of a session: `sro_build action=apply`. It spends stat points by
  the build's style, first learns every new skill line the build's masteries have opened, the first
  mastery's first (a Force's first heal, a fighter's next attack, the second mastery's imbue), then raises the build's masteries (the first up to the character level
  before the next), then learns the rest: attacks first, then buffs, then passives.
- `sro_build` (show) lists what it would do; `sro_train` shows every learnable skill if you want to choose
  yourself.
- SP should never sit above the price of the next step. If `sro_build` says nothing can be spent, that is fine.

## Use what you learn

- New attack skills join the hunt's automatic rotation by themselves.
- New buffs: restart the hunt with `buffs=[...]` so the runtime keeps them up.
- Read the role module for the build (`build` argument, or the roles folder) for the rotation and the
  points style.

## A new character

`sro_connect create_name=<name>` creates one when the account has none. Pick race and weapon to match the
build. Masteries 0 -> 1 are free: take the build's first mastery at once.

Levels 1-4 have nothing to learn: every Chinese mastery's first skill opens at mastery 5 (Bicheon's
Smash, Heuksal's Pierce, Pacheon's Critical shot, each element's imbue, Force's self heal), and a mastery
cannot pass the character level. Until level 5 the hunt fights with plain weapon hits and `apply` only
raises masteries ("Nothing to spend now" is expected). At level 5 `apply` learns the first attack (or
the Force's heal); an element's imbue goes in the hunt's `buffs` (sro-combat).
