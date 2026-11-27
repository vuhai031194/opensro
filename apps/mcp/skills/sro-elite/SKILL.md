---
name: sro-elite
title: Elites, giants and uniques
description: Hunt strong monsters that pay well - champions, giants, elites, uniques - only when the character or party can win, and leave in time when it cannot. Use on unique-near, when a party is strong enough, or when the player says "đánh boss", "săn unique", "hunt giants".
version: 0.1.0
wave: 3
priority: P2
stages: [T2, T3, T4]
roles: [melee, ranged, magic, support]
tools: [sro_uniques, sro_look, sro_teleport, sro_move, sro_hunt_start, sro_hunt_stop, sro_attack, sro_cast, sro_berserk, sro_use_item, sro_wait, sro_status, sro_party, sro_notes]
benchmark: tools/live/combat.mjs
---
# Elites, giants and uniques

Ordinary hunts skip giants, elites and uniques. Allow them only on purpose.

## Boss news (uniques)

- `sro_wait` wakes on `unique-spawn` ("<name> (level L) spawned in <zone>") and `unique-killed`
  ("... was killed by <killer> in <zone>"). `sro_uniques` lists the uniques alive now, nearest first, with
  level, zone and walking time, the recent kills, and any unique in sight ("another player is fighting it,
  leave it" means leave it).
- On a spawn, decide in one step and tell the player in one line:
  - go only if the "Size it up" table below allows it (a unique: never alone; a party that kills a giant of
    the same level quickly), the walk is under about 10 minutes, and potions cover the fight and the trip;
  - otherwise say why you stay ("Tiger Girl level 20 spawned at Jangan: too strong alone, hunting on").
- Going: `sro_hunt_stop`, travel there (sro-travel: gates, `sro_teleport`, `sro_move`), `sro_uniques` again on arrival - it may be dead or
  taken. Someone already fighting it: leave it (sro-social); never take a boss another player started.
- With the server's unique feed off, `sro_uniques` says so and only uniques in sight are known; the game's
  own spawn and kill notices still wake `sro_wait`, without a zone.

## Size it up

`sro_look` shows the monster's level, rank and HP. Rough limits:

| Rank | Fight it when |
| --- | --- |
| champion | up to 2 levels above you, alone |
| giant | your level or below alone with full potions; otherwise in a party |
| elite | a party of 3 or more |
| unique | a party that can kill a giant of the same level quickly; never alone |

## Fight

1. Test: attack it (`sro_attack`, or a hunt with `ranks=["giant"]` and `targets=[<name>]`). After 10
   seconds, if your HP is above 70% and the monster's HP dropped clearly, keep going.
2. Use every attack skill; keep buffs up. With a full berserk gauge, `sro_berserk` once the fight is on
   (double damage for 60 s); the hunt reads a 20% damage scroll by itself against giants, uniques and
   titans (sro-mall), and it stacks with berserk.
3. Leave when your HP is under 40% and potions are gone, or the monster heals faster than you hurt it:
   return scroll, then tell the player.
4. In a party: the melee holds it, ranged and magic attack from distance, support heals (sro-party).

## After

Save what happened with `sro_notes tag=danger` (or `tag=hunt` when it paid), then resume the normal hunt.
