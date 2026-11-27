---
name: sro-thief
title: Thief raids
description: Rob trade caravans for thief job EXP and gold - join the thieves in the Thieves' Den, wear the suit, bring down a caravan's transport, load the dropped goods, carry them to the den and sell them. Only when the player explicitly chooses the thief job; it targets other players' cargo. Use when the player says "làm đạo tặc", "cướp hàng", "thief".
version: 0.1.0
wave: 4
priority: P3
stages: [T2, T3, T4]
roles: [thief]
tools: [sro_job, sro_trade, sro_teleport, sro_look, sro_attack, sro_cast, sro_pickup, sro_use_item, sro_wait, sro_status, sro_notes]
benchmark: tools/live/social-check.mjs
---
# Thief raids

PvP is allowed on this shard, and the thief job exists to rob traders. Do it only when the player chose
this job; tell the player before the first raid.

## Once

1. The thief guild is in the Thieves' Den: `sro_teleport action=go to=den` from the Jangan teleporter
   (Gisaeng Yumi); traders and hunters are refused there.
2. `sro_job action=join job=thief alias=<2-12 letters>`, then `sro_job action=suit_on`.

## A raid

1. Outside towns, summon a transport (`sro_trade action=cart`; a thief cannot summon one in a town or the
   den).
2. Find a caravan: `sro_look` shows players with the trader job and transports. A trader whose cargo is
   1 star cannot be attacked by thieves.
3. Bring down the transport itself (`sro_attack` its gid): the goods drop. Pick them up into your transport
   (`sro_pickup`).
4. Carry the goods to the den. Gates refuse a transport; the Bandit Den Return Scroll (bought from the
   Thief Associate) carries it along after a 5 minute countdown.
5. Sell at the Stolen Goods Dealer: `sro_trade action=sell`.

## Rules

- Never attack players who are not traders or their escort.
- Leave when the escort is stronger; save a note about where caravans pass.
