---
name: sro-quest
title: Quests
description: Use quests as the big early source of EXP, SP, gold and items - take the ones the server offers at the character's level, do them alongside hunting, hand them in on town trips. Use at session start, after level-ups, in town, or when the player says "làm nhiệm vụ", "nhận quest", "do quests".
version: 0.1.0
wave: 2
priority: P1
stages: [T0, T1, T2]
roles: all
tools: [sro_guide, sro_quest, sro_hunt_start, sro_wait, sro_status]
benchmark: tools/live/wave1.mjs
---
# Quests

Quest counts and rewards come from the server's own definitions (the client's quest text can show other
numbers); only the quests that run on this shard are listed.

## The hunt does quests by itself

Owner, 2026-11-28: automatic quests. Between fights the hunt hands in finished quests, visits the NPC a
talk or delivery stage points at, takes up to 3 new kill or collect quests at the character's level (and the
talk and delivery ones nearby), picks the reward that fits the character, wears what a stage asks for, and
moves the hunt to a quest's monsters ("Quest X: moving the hunt to its monsters"). It never moves only for
champion targets or drops rarer than 20%. A quest whose NPC or monsters no walk reaches (another town,
across the river: it needs the ferry) is left out ("no walk reaches it from here"); tell the player
that much. New quests come only from NPCs of the home town (or beside the character), and the errand
runs before the hunt leaves town; talk stages are followed through in one go. While the status shows
"quests" or "quests before leaving town", wait with `sro_wait` and do not stop it: it ends by itself
(each NPC walk takes up to a few minutes). Do not move the hunt away from a quest area it chose; report its
"quests: ..." task results to the player. `sro_quest action=auto enabled=false` only when the player asks.
The steps below are for what it cannot do or when the player names a quest.

## Pick

1. `sro_guide topic=quest` - quests you can take now, closest to your level first, with the giver, where it
   stands, what it asks, where the monsters spawn and what it pays.
2. Prefer quests whose monsters live where you hunt anyway (sro-leveling), then the highest EXP and SP.
   Monsters above your level drain potions (level-7 swamp monsters cost a level-6 archer about 20 herbs a
   minute): take a quest whose monsters are at or below your level, or wait a level or two for it.
   Skip a quest whose item drops at 3% unless nothing else fits.
3. The starter quest (the tutorial, active from creation) leads through the town's NPCs: follow it first.
   A step it refuses names what is missing in `sro_quest` (for example a ring to wear).
4. A new character's first gold: QNO_CH_CHEF_1 (Jangan's chef, from level 1: 475 gold and 375 EXP for
   fetching an item in town). `sro_guide topic=quest` ranks it first; it pays the first 7 herbs.
5. In Jangan the best early quest is "Đại chiến Chồn Tinh" (level 3: 1,900 EXP and 1,000 gold), worth
   taking as soon as the character reaches level 3.

## The quest loop (the backbone of levels 1-30)

Quests pay far more than the kills they take, and the chain of quests is the game's own guide to where to
go next. Run this loop all session:

1. At session start and after every level-up: `sro_guide topic=quest`. Take every quest it offers at your
   level whose monsters are at or below your level and in the same region (up to about 5 at once).
2. Hunt where those monsters spawn (sro-leveling takes the quest's spawn as its area): every kill counts
   for the quest and for EXP at once. Several quests on one spot are the best area there is.
3. There is no quest-ready event: check `sro_quest` (list) on every level-up and about every 10 minutes.
4. A quest is ready: hand it in now if the giver is within about 2 minutes on foot, otherwise with the
   next town trip. Then `sro_guide topic=quest` again: a handed-in quest often opens the next one.

## Take and track

- `sro_quest action=accept quest=<codename>` walks to the giver and takes it. A long walk can stop at the
  time limit: call it again to continue.
- Hunt the quest's monsters with `sro_hunt_start targets=[<monster name>]` at the spawn the guide names.
- `sro_quest` (list) shows progress with the real counts and says when a quest is ready to hand in.

## Hand in

- `sro_quest action=turn_in quest=<codename>` walks to the NPC the server points at; each call walks up to
  about 45 s, so call it again until it hands in. Do it on the next town trip (sro-town-trip), together
  with selling and buying.
- A quest that asks you to choose a reward item: pass `picks=[item ref id]` (one item of your race and build).
- "Not finished yet" means an objective is missing: read the list again.
- A "talk to" step that does not advance may need an item worn or carried: read the step text in
  `sro_quest` (for example "wear <ring>, then talk to ...") and do that first (`sro_equip` for gear the
  quest gave you), then hand in again. The NPC's dialogue does not say so.

## Rules

- Take the quests of one region together; quests spread across the map pull the character back and
  forth. Leave a far quest for when the hunt moves there.
- `sro_quest action=abandon` only when a quest cannot be done (wrong area, too strong).
