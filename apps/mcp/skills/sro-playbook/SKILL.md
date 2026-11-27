---
name: sro-playbook
title: Turn the player's words into rules
description: Turn what the player says about how the character should behave into playbook rules the runtime runs at game speed, then read them back. Use when the player says things like "uống bình khi máu dưới 40%", "hết bình thì về mua 20 cái", "có người lạ tới gần thì báo tôi", "drink below half HP", "stop when a player comes close".
version: 0.1.0
wave: 1
priority: P0
stages: [T0, T1, T2, T3, T4]
roles: all
tools: [sro_rules, sro_rules_set, sro_autopotion, sro_hunt_start, sro_places]
benchmark: test/meta.test.ts
---
# Turn the player's words into rules

The runtime checks the playbook several times a second, so behaviour the player describes should become
rules, not something you remember to do.

## Steps

1. `sro_rules` - see the current rules and the vocabulary (conditions and actions).
2. Translate each request. Drinking potions is never a rule: `sro_autopotion` (HP/MP thresholds) drinks at
   game speed, picks the right potion and respects its cooldown; a `use_item` rule does none of that, and
   both drink at once (a drink rule beside auto-potion took a character from 11 potions to 2).
   Everything else goes to rules.
3. Keep the base rules (below) unless the player removes them on purpose.
4. `sro_rules_set` with the whole list (it replaces the playbook). Give each rule a short name.
5. Read the result back in one line per rule, in the player's words, and say which old rule was replaced.

## Base rules every character keeps

| Name | When | Do |
| --- | --- | --- |
| restock | `hp_potions_below: 3` and `gold_at_least: <quantity x price>`; `cooldown_s: 600` | `restock` at the Herbalist, item `hp-potion` (the cheapest HP potion it sells), as many as the gold buys, 20-50 |
| restock-mp | `mp_potions_below: 3`, `mp_below: 50` and `gold_at_least: <quantity x price>`; `cooldown_s: 600`. Only once the character fights with skills that cost MP: a level-6 nuker with full MP and only buffs was sent to town after 3 kills | `restock` at the Herbalist, item `mp-potion`, 20-50 |
| bag-full | `free_slots_below: 3` | `stop_hunt`, then sro-town-trip |

No revive rule: the runtime already revives in town after a death while hunting, walks back, and stays in
town after a second death within 30 minutes. A playbook revive rule overrides that reflex ("revive here,
resume" killed a character twice in 30 s); add one only when the player asks, and then `where: town`.

## Translation examples

| The player says | Rule |
| --- | --- |
| "uống bình máu khi dưới 40%" | `sro_autopotion hp_below=40` |
| "hết bình thì về mua 20 cái" | `{when:{hp_potions_below:1, gold_at_least:1200}, do:{action:"restock", npc:"Herbalist", item:"hp-potion", quantity:20}, cooldown_s:600}` |
| "có người lạ tới gần thì báo tôi" | `{when:{players_within:30}, do:{action:"notify", text:"A player is near"}, cooldown_s:120}` |
| "thấy quái mạnh thì chạy" | `{when:{strong_within:25}, do:{action:"stop_hunt"}}` plus a notify |
| "lên cấp 10 thì thoát" | `{when:{level_at_least:10}, do:{action:"logout"}}` |
| "chết thì hồi sinh ở thành" | nothing to add: the runtime does it (see above) |

## Rules for rules

- A rule always has a condition. Chat rules wait at least 60 s between firings.
- Two rules with the same condition and different actions: ask the player which one they meant.
- Potions: `hp-potion` / `mp-potion` buy the cheapest of that kind the shop sells; a specific potion
  name comes from the bag (`sro_inventory`) or the shop, not from memory.
- NPC names for restock and repair: use `sro_places` to check the town has one.
- The runtime decides when to go for potions (with about 1.5 minutes of them left, at least 2, between fights) and buys
  for about 10 minutes of the measured use, within the gold. A restock rule only names the shop, item and
  quantity for that trip; its condition matters less. Still give it `cooldown_s` of 600 or more (a supply trip is a 3-4 minute round trip;
  one that fails must not fire again at once) and `gold_at_least` = quantity x potion price (Jangan's cheapest HP herb is
  about 60 gold: 20 cost 1,200), so the trip buys the quantity asked rather than a few. The runtime never
  starts a trip whose gold (after the 25% reserve) buys fewer than 10 of the item; it hunts on and rests between
  fights instead. A new character (0 gold) gets the restock rule only once it has the gold; until then it
  hunts the weakest monsters by town, where it needs no potions.
