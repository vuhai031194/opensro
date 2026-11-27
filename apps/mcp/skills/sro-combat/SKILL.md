---
name: sro-combat
title: Fight with the right skills
description: Choose the attack skills and buffs the runtime fights with - area attacks when monsters crowd, buffs kept up, MP saved - and check the choice by how fast monsters die. Use after learning new skills, when kills are slow, MP runs out often, or the player asks "dùng skill nào", "đánh nhanh hơn".
version: 0.1.0
wave: 2
priority: P1
stages: [T1, T2, T3, T4]
roles: [melee, ranged, magic, support]
tools: [sro_guide, sro_hunt_start, sro_hunt_stop, sro_skills, sro_cast, sro_berserk, sro_session_report, sro_autopotion]
benchmark: tools/live/combat.mjs
---
# Fight with the right skills

The runtime casts skills at game speed. You choose the list once and change it only when something changes.

## Choose

0. `sro_facts topic=masteries` says what each skill line does (single target, area, knockdown, buff) and
   from which mastery level; trust it over what you remember of other versions.
1. `sro_guide topic=skills` lists the learned skills: attacks (area ones first), buffs, passives, and
   prints the `sro_hunt_start` call with them.
2. Attacks: without a list the runtime uses every learned attack, highest level first, and a line learned
   later joins by itself - so leave `skills` out unless you need a special order. A hunt started with a
   `skills` list does not take a new line: after a "Learned <new skill>" note, restart it with the list
   from `sro_guide topic=skills`. Pass `skills` to
   put area attacks first where monsters come in groups, or single-target ones for lone monsters.
3. Buffs: pass every self buff you want kept up (imbue, speed, defence) as `buffs`, never in `skills`
   (the hunt drops a buff or imbue found in `skills`). Only one imbue can be up at a time: name one.
   Leave out heals and resurrection. A skill the server refuses twice in a row rests for 60 s.
4. Restart the hunt with the new lists (`sro_hunt_stop`, then `sro_hunt_start ... skills=[...] buffs=[...]`).

## Berserk (the 5-orb gauge)

The status shows "Berserk: N/5"; kills fill it (about 8% a kill near your level, a giant or unique much
more). Fired, it doubles damage and walking speed for 60 s. The hunt fires it by itself with a full gauge
when 3 or more monsters stand within 15 units of the target, or the target is a champion, giant, elite or
unique; an escape at low HP fires it to run. Fire it yourself with `sro_berserk` (or a playbook rule
`{action: "berserk"}`) for:

- a party monster or a unique you chose to fight (sro-elite) - right at the start of the fight;
- running away (sro-threat) or chasing someone your player told you to catch - double speed;
- never on a lone weak monster: the gauge takes a while to refill.

## Monsters that attack you

The hunt fights back first: a monster hitting the character or its pet within 25 units becomes the target
at once, whatever the area, level or rank filters say ("Attacked by X: fighting back"). Against a giant,
unique or titan, or one 5+ levels up, with HP under 40%, it stops the hunt and gets away (berserk, a return
scroll, or a run to the Herbalist); resume the hunt after.

## The quickslot bar

The runtime puts what the hunt uses on the player's quickslot bar, so a player who takes control can press
the same keys and see how the AI fights: F1 keys 1-9 and 0 first, then F2 and F3, in this order - attacks
in rotation order, buffs (imbue first), the HP potion, the MP potion, a return scroll, a resurrection
scroll. It rewrites only its own slots when the layout changes ("Quickslots: F1 1 ..."), never while the
player holds the controls, and leaves the player's other bindings alone. Do not bind slots yourself.
Berserk has no slot: `sro_berserk`.

## Check

- Kills per minute rise and MP lasts: keep it.
- MP runs out more than once in 10 minutes: drop the most expensive attack from the list, or raise the
  MP potion threshold with `sro_autopotion`.
- A skill the game refuses (event `refused`) again and again: take it off the list. Not for "Something
  blocks the line to X" (cast refusal 16, an obstacle between you and the target): the hunt steps closer
  or takes another target by itself, and the skill is fine. Many of those at one spot: move the hunt centre.
  If the notice "Không thể tấn công vì có vật cản" keeps repeating for about 20 s on one target, the hunt is
  stuck on it: `sro_hunt_stop`, `sro_move` 10-15 units to the side of the obstacle (a tree, wall or rock
  between you and it), then `sro_hunt_start resume=true`.

Read the build's role module (sro-build) for the build's own rotation notes.
