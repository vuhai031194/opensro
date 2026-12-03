---
name: sro-town-trip
title: Town trip and leaving town ready
description: Do everything a town visit needs in one pass - sell, repair, buy potions and scrolls, empty the pet bag, learn skills - and never leave town short of potions. Use before heading out to hunt, when potions run low, the bag or pet bag fills, gear wears down, or the player says "về thành", "mua bình", "đi sửa đồ".
version: 0.1.0
wave: 1
priority: P0
stages: [T0, T1, T2, T3, T4]
roles: all
tools: [sro_places, sro_npc, sro_shop_open, sro_shop_buy, sro_shop_sell, sro_npc_close, sro_repair, sro_restock, sro_inventory, sro_status, sro_build, sro_pet, sro_mall, sro_use_item]
benchmark: tools/live/restock-check.mjs
---
# Town trip and leaving town ready

## Before leaving town (checklist)

With silk, potions come from the Item Mall as bags of 1,000 (sro-play "Potions and arrows from the Item
Mall"): a town trip is then for selling, repairs and gear, and the potion rows below apply only without
silk.

| Item | How much |
| --- | --- |
| HP potions | potions used per minute (from the last session, or 1 a minute at low level) x planned minutes + 30%. Herbs (Hồi Huyết Thảo, 60 gold) heal too little from about level 6: buy the next tier (Hồi Huyết Thủy (nhỏ), 110 gold) when the gold allows |
| MP potions | the same for MP; INT builds that fight with skills empty a full MP bar in about a minute, so they need as many MP potions as HP. "Vạn Linh Dược" is the universal cure pill (status cures), not an HP or MP potion |
| Return scrolls | at least 2 (Item Mall instant return scrolls cost a few silk: `sro_mall search=return`) |
| Arrows | bow users: about 4 a kill, 300-500 for a 40-minute hunt. In town buy them at the Blacksmith (2 gold each); in the field the runtime buys a mall quiver (10,000 for 8 silk) when none are left |
| Gear durability | repair anything below 30% |
| Free bag slots | at least 8 |
| Pick-up pet | out, pickup on, pet bag not full (`sro_pet`) |

## Full bag: the hunt goes by itself

Owner's rule (2026-11-27): when the bag is full, go to town, sell and repair, then go back out to farm.
The hunt does this on its own between fights when the bag has 5 or fewer free slots, whatever the pet bag
holds: "Bag full (2 free): going to town to sell and repair" (", pet bag full" when it is too), then
the task "bag full: sell and repair" - Blacksmith (a return scroll when far), sell from the bag and the pet
bag, repair all, top up HP potions, gear-shop upgrades once a level, and back to the same hunt. It ends with
"Sold N items for G gold; repaired for R gold; ...; back to (x, y)". Do not start a second trip meanwhile:
`sro_wait` until task-done. It wears what is better first, then sells every other normal piece of gear (plussed and blue too; it keeps, per slot, the best one that will
beat the worn piece once its level is reached),
other weapons' ammunition and alchemy materials - the pet's items too, moved into the bag one by one - then
walks to the Storage-keeper and stores the alchemy (stones, tablets, lucky powder, elixirs) and seal gear
(Star, Moon, Sun) ("stored N items"), then takes the outgrown seal gear out of the storage and sells it
("Cleared N outgrown pieces"). With a bow, spear or glaive build it also sells the shield elixirs, stored ones
included (owner, 2026-11-29). It keeps mall, event and rented gear, quest items, summoners, elixirs and
what is still useful; it sells buff scrolls above 20 of one kind, weak potions and pills once stronger ones
are held, and arrows above 5,000. "Bag full ... with nothing to sell or store" or "The bag is still nearly full": what is
left is in use.

## Back to the farm by reverse return

With silk to spare (1,000 or more) the hunt keeps up to 5 Reverse Return Scrolls from the Item Mall. A town
errand that read a return scroll at the farm ends with "Reverse return ... back to the hunting spot" instead of
the walk (the premium package's daily uses go first). When the recall point is elsewhere but the character
last died near the farm (more than 10 minutes ago), it goes "by where the character last died". Nothing to do by
hand. By hand, say where it goes: `sro_use_item name=reverse reverse=recall` (where the last return scroll was
read) or `reverse=death` (where the character last died).

## In town, in this order

1. Sell: `sro_repair` and `sro_restock` already sell the junk (with the surplus potions, pills, arrows and scrolls). By hand: keep only seal gear (Star, Moon,
   Sun), alchemy and quest goods; every plain or blue piece that is not an upgrade is sold (owner's rule).
   Elixirs are never sold, but for shield elixirs of a build with no shield. Never sell starter gear (names ending "(Tân khách)"): shops pay 0 for it.
2. Pet bag: if `sro_pet` shows the pet bag filling up, sell what the pet carries in the same visit.
3. Repair: `sro_repair` at the Blacksmith or Protector Trader.
4. Budget before buying: when a gear upgrade is due (sro-gear) or the session's goal is gear, set its
   price aside first, then spend on potions only what the planned hunt needs above that. A bow user pays
   for arrows first (without them it cannot fight: about 800 gold for a 40-minute hunt), a skill build for
   MP potions next, and HP potions get the rest - not 40 herbs (2,400 gold) out of 2,800.
5. Buy: `sro_restock item=hp-potion` (and `mp-potion`) at the Herbalist, or `sro_shop_buy` for a
   specific potion; arrows; mall goods with `sro_mall`. Buy for the whole planned hunt in one trip, with
   `quantity=` set (the default is 20): potions a minute x planned minutes + 30%. A skill build burns MP
   fast (20 MP potions lasted a level-7 archer 6 minutes), so 60-100 MP potions for a 40-minute hunt.
   Every trip back costs 3-8 minutes of hunting.
6. Learn: `sro_build action=apply` if points wait.
7. `sro_npc_close`, then back to the plan.

Jangan's grocer opens this shard's alchemy shop ("OpenSRO Alchemy - Jangan"): accessories, return scrolls
and alchemy goods. Potions are the Herbalist's.

While the runtime is on a supply trip of its own (status "restock ..."), let it finish: `sro_hunt_stop`
cancels the trip.

`sro_shop_buy` and `sro_shop_sell` open the selected merchant's shop themselves. A refused purchase
gives the game's reason with the free slots and gold: fix that (buy fewer, free slots) and never repeat
the same buy unchanged. Still no potions: do not walk back to a far area. Hunt the weakest monsters by
town (they need no potions) until the gold or the shop allows, then come back.

`sro_places` finds NPCs in this town; `sro_npc` walks there (closing the NPC you had open). A long walk
stops part way with "call again to continue": call `sro_npc` again with the same name.

## Rules

- One trip covers everything: do not walk out and come back for something forgotten.
- Far from town with no potions: use a return scroll rather than walking (sro-recovery).
- Spend gold on potions and repairs before anything else.
