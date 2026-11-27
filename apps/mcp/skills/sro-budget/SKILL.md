---
name: sro-budget
title: Gold and silk budget
description: Keep enough gold for potions, scrolls and repairs, spend the rest on upgrades, and spend silk on what saves time. Use before buying gear or mall goods, when gold per hour turns negative, or when the player asks "tiêu tiền thế nào", "còn bao nhiêu vàng", "silk dùng vào đâu".
version: 0.1.0
wave: 3
priority: P2
stages: [T2, T3, T4]
roles: all
tools: [sro_status, sro_session_report, sro_mall, sro_inventory, sro_goal]
benchmark: tools/live/bench-session.mjs
---
# Gold and silk budget

## Gold

1. Keep a reserve: the cost of two full restock trips (potions, arrows, scrolls) plus one full repair.
   Never spend below it. The runtime's own supply trips (restock rule, potion and arrow reflexes) already
   keep a quarter of the gold for travel and repairs; buying by hand does not.
2. Above the reserve, spend in this order: gear upgrades (sro-gear), then skills that cost gold, then
   anything else the player wants.
3. `sro_session_report` gold per hour: if it is negative for 30 minutes, tell the player. Usual causes are
   too many potions for the area (hunt lower) or unsold drops (sell on every town trip).

## Silk (every account started with 100,000)

Spend silk on what saves playing time (sro-mall has the full list with what each item does here),
roughly in this order:

| Buy | Why |
| --- | --- |
| Potion bags (HP, and MP for skill builds) and, for a bow, Arrows quivers | 1,000 drinks or 10,000 arrows for 5-25 silk, and no town trips (sro-play "Potions and arrows from the Item Mall") |
| A pick-up pet, and its extension before it runs out | the biggest time saver (sro-pet) |
| Instant return scrolls | no walking back to town |
| Inventory and storage expansions | fewer town trips |
| Resurrection scrolls | for hard areas and parties |
| Premium Gold Time (4 weeks, 250 silk) | +100% EXP and skill EXP for 3 hours of play a day: the best levelling buy (sro-mall) |

- Enhancement goods (magic stones, elixirs, lucky powder): only when the player asked for enhancing.
- Say what you bought and what it cost, in one line.
