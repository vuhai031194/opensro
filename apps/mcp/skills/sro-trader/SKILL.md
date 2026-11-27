---
name: sro-trader
title: Trader runs
description: Earn gold and trader job EXP by carrying specialty goods between towns on a transport - join the traders, wear the suit, buy goods into the cart, ride to another town, sell. Use from level 20 when the player chooses the trader job or says "chạy buôn", "đi buôn", "trade run".
version: 0.1.0
wave: 3
priority: P2
stages: [T2, T3, T4]
roles: [trader]
tools: [sro_job, sro_trade, sro_move, sro_status, sro_wait, sro_look, sro_party, sro_notes]
benchmark: tools/live/wave1.mjs
---
# Trader runs

PvP is allowed: while the suit is on, thieves (players) may attack the cargo, and bandit monsters spawn
around it on the road. Traders and hunters are allies.

## Once

1. `sro_job action=join job=trader alias=<2-12 letters>` at the trader guild (fee (level-20) x 5000 gold).
2. `sro_job action=suit_on` buys the suit if needed and wears it (10 s, do not move; not in a party of
   another kind).

## A run

1. In a town: `sro_trade action=cart` (stable keeper), then `sro_trade action=buy quantity=<n>` at the
   specialty trader. Goods go straight into the transport.
2. Keep loads modest: the danger stars (`sro_trade` status) rise with the load and bring more bandits.
   At level 20 with the first horse, up to about 160 goods stays at 1 star, which thieves cannot attack.
3. Ride to another town by road with `sro_move` (wait=false for long trips, then `sro_wait`). Gates and
   return scrolls refuse a character with a transport; ferries are allowed.
4. At the other town's specialty trader: `sro_trade action=sell`. Then buy a return cargo or
   `sro_trade action=dismiss`.

## Routes that pay on this shard

| From -> to | Profit a unit |
| --- | --- |
| Jangan -> Hotan | about 76 gold (best) |
| Jangan, Donwhang, Hotan to each other | about 38 gold |
| European and Samarkand goods | none: their prices are broken on this data, avoid them |

Selling back in the town the goods came from loses money.

## Safety

- A hunter in the party shares the profit and fights for the cargo (sro-party, sro-hunter).
- Bandits attack every 1-2 minutes on open roads; fight them off or keep moving.
- If the transport dies, the goods drop and thieves may take them: save a danger note with the place.
