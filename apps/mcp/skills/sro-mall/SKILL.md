---
name: sro-mall
title: Item Mall
description: Spend the account's silk in the Item Mall on what makes levelling faster - potion bags, arrow quivers, EXP and SP time tickets, return and resurrection scrolls, damage scrolls, a pick-up pet, bag space - and never on enhancement or cosmetics unless asked. Use at session start, after level 5, before a hard fight, or when the player says "mua đồ mall", "dùng silk", "vé x2 exp", "item mall".
version: 0.1.0
wave: 2
priority: P1
stages: [T0, T1, T2, T3]
roles: all
tools: [sro_mall, sro_use_item, sro_inventory, sro_status, sro_pet]
benchmark: tools/live/wave1.mjs
---
# Item Mall

Every account starts with 100,000 silk. The mall opens anywhere (`sro_mall action=list search=<text>`, then
`sro_mall action=buy offer=<#id>`; `action=balance` for the silk). Every effect below was checked against
this server's code; prices are the shard's own. Offer names show in the game's language, so search by
the codename part in the table (`search=` is matched against names and codenames).

## What to buy, best first

| Offer (`search=`) | Silk | What it does here | When |
| --- | --- | --- | --- |
| HP / MP Recovery Potion (`search=SUPERSET`; listed under their local names, Vietnamese "Hồi Huyết Thủy (nhỏ)") | 5-25 | a bag of 1,000 drinks, sized by max HP/MP | at once; the runtime rebuys (sro-play "Potions and arrows from the Item Mall") |
| Arrows (`QUIVER`), Bolt for crossbows (`MALL_BOLT`) | 8 | 10,000 arrows | bow users, at once |
| Premium Gold Time (4 weeks) (`PREMIUM_GOLDTIME`) | 250 | +100% EXP and skill EXP from kills for 3 hours of online play a day, +5% damage and +5% absorb, plus a daily free 100% resurrection, 3 reverse returns and 3 instant returns | the best buy for levelling: the hunt buys and uses it by itself when the status shows "Premium: none" |
| Gold Time Service Ticket 1-day / 4-week (`GOLD_TIME_SERVICE`) | 15 / 130 | +100% EXP and skill EXP from kills, 3 online hours a day | only if Premium is not wanted; a second ticket is refused while one runs (the skill-only Skill Gold Time ticket too) |
| Pick-up pet (`sro_mall action=pets`) | 88 | loots for you, 28-day lease from the first summon | at level 5 (sro-pet) |
| Instant Return Scroll (`RETURN_SCROLL_HIGH_SPEED`) | 3 | back to town at once (1 s cast) | keep 3; instead of walking back |
| Reverse Return Scroll (`REVERSE_RETURN`) | 17 | back to where the last return scroll was used, or where you last died | after a town visit: return scroll to town, shop, reverse return to the hunt |
| 100% / 60% Resurrection Scroll (`RESURRECTION`) | 47 / 23 | revive where you died, full HP and MP, and get back 100% / 60% of the EXP the death cost | the hunt keeps one (unless the premium gives one daily) and reads it on death |
| 20% Damage Increase / Absorption Scroll (`DAMAGE_INC` / `DAMAGE_ABS`) | 15 each (11 a package) | +20% damage dealt / -20% damage taken for 30 minutes of online time | the hunt keeps a package and reads one against giants, uniques and titans |
| Speed scroll +100% / +50% (`MOVE_SPEED_UP`) | 20 / 10 | faster running for 60 minutes | the runtime keeps the +100% one on, hunting included; it comes before a learned speed skill |
| Repair Hammer (`REPAIR_HAMMER`) | 5 | repairs every worn and bag item anywhere; not used up if nothing is worn | when gear wears down far from a Blacksmith |
| Inventory expansion (`INVENTORY_ADDITION`) | 199 | +32 bag slots, once per character | when the bag fills before the hunt ends |
| Storage expansion (`WAREHOUSE_ADDITION`) | 150 | +30 storage slots, twice per account | when storage is full |

## How the EXP tickets work here

- The bonus counts on monster kills only (EXP and skill EXP), after the party share; quest rewards get none.
- The 3 hours start when the ticket is used and run only while you are online. A "day" is 24 hours from
  that moment, not midnight. When the day's hours are spent the bonus is 0 until the next day.
- One premium ticket at a time: a second is refused while one runs. Use the ticket at the start of a long
  hunting session, not before a town trip or a break.
- Report it to the player in one line: "Gold Time on: +100% EXP for the next 3 hours of play."

## Not from the mall

- Movement speed: this shard's mall sells speed scrolls (`search=MOVE_SPEED_UP`): +100% for 20 silk or
  +50% for 10 silk, 60 minutes each. The runtime keeps the +100% one on by itself and buys the next. The accessory shops' speed potions (91,150 / 258,180 gold) are not
  worth it. Berserk doubles speed for 60 s when you must run.
- While the player is signed in beside the AI, the mall buys whatever it would on its own (pets included);
  what silk goes on is still decided by this skill. The control key may spend silk unless the player turned
  that off under Character keys: a refused purchase then says so; tell the player instead of retrying.
- Vehicles (1 silk) triple run speed: the hunt buys and rides one for its long walks by itself.
- Attack pets (wolf, bear, fox, ... 99 silk) fight beside you from level 5: the hunt buys one by itself with 1,000
  silk to spare (sro-pet). Do not buy a second.

## Never, unless the player asks

- Enhancement goods: elixirs, magic stones, lucky powder (sro-alchemy).
- Cosmetics (avatars, dresses, hats, balloons), Magic POP cards, Global chatting, gender or skin changes,
  Devil's Spirit, the Skill Edit Potion (it undoes skills: only for a build change the player chose).
- Magic POP (the gacha) has no tool, and the raw commands it needs are off: never try them on your own. When
  the player asks for it, say that it needs their permission for that one run, and its price (a card costs
  10 silk; a sealed piece may take many).

## Rules

- Say what you bought and the silk it cost, in one line; keep a reserve of at least 1,000 silk for potion
  bags and scrolls.
- Read the offer list before buying: buy by its `#id`, and check the price in the list matches the table.
