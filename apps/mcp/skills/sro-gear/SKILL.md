---
name: sro-gear
title: Wear the best gear
description: Keep the character in the best gear its level and gold allow - compare worn gear with the bag and the shops, buy and wear upgrades at each new degree, keep durability up. Use after level-ups that open a new degree, when a drop looks better, when gold piles up, or when the player says "đổi đồ", "mua vũ khí", "mặc đồ tốt hơn".
version: 0.1.0
wave: 2
priority: P1
stages: [T1, T2, T3, T4]
roles: [melee, ranged, magic, support]
tools: [sro_guide, sro_equip, sro_shop_open, sro_shop_buy, sro_shop_sell, sro_npc, sro_places, sro_repair, sro_inventory, sro_status, sro_build]
benchmark: tools/live/wave1.mjs
---
# Wear the best gear

The game decides what the character may wear (level, mastery, gender, race, armour class); the tools use
the client's own rules and numbers, so trust them over memory.

## What the runtime does by itself

Between fights and on every town errand (supply, ammo, repair trips), on its own or in the player's
co-pilot window alike:

- it wears any upgrade it finds in the bag or the pick-up pet's bag - the build's weapon kind, the worn
  armour class, only what the character can wear now ("Equipped X instead of Y");
- it moves potions, arrows and scrolls the pet picked up into the bag;
- it sells junk at the NPC it visits (plain gear that would never beat the worn piece; never quest items,
  elixirs, stones, blue or rare gear, ammo, potions or scrolls) - "Sold N items for G gold";
- once per character level it visits the Blacksmith and the Protector Trader and buys the upgrades the
  character can wear now, weapon first, keeping 25% of the gold plus 20,000 ("Bought and equipped X").

So use the steps below by hand only for what the runtime does not do: a class switch, a build change, or a
buy the player asked for.

## Compare

1. `sro_guide topic=gear` - worn items with a score, better items already in the bag, and, when a shop is
   open, better goods for sale with their price.
2. Wear bag upgrades at once: the guide prints the `sro_equip slot=...` call.
3. In town, open the shops that matter and run the guide again:
   - weapons and shields: the Blacksmith (`sro_shop_open` there, after `sro_npc`)
   - armour: the Protector Trader
   - jewellery: the accessory seller

## Buy

- Keep the gold reserve for potions and repairs (sro-budget); buy the biggest gain first, usually the
  weapon, then chest and legs.
- Buy gear only from what `sro_guide topic=gear` (with the shop open) offers as an upgrade you can wear
  now. The shops sell the next degree too: `sro_shop_open` marks it "needs level N" and `sro_shop_buy`
  refuses it (`ahead=true` buys it anyway: only when that level is minutes away). Gender, race and
  armour class show only when wearing, and the guide checks them. Then `sro_shop_buy tab=.. slot=..`,
  `sro_equip` the new item, and sell the old one (`sro_shop_sell`).
- Armour pieces must all be one class: "cannot mix heavy armour, light armour and clothes" means change
  every piece together, or stay with the class you wear.
- A new degree opens every few levels: when `sro_guide topic=gear` shows shop items you can now wear, it is
  time for a round of upgrades.

## The build's first weapon

A character holding a weapon its build cannot use (a new character made before `create_weapon`, or a
changed build) buys the right one first; nothing else pays as much.

- Jangan Blacksmith, degree 1 (prices on this shard): sword or blade 890 gold; bow, spear or glaive 990;
  shield 495; arrows 2 gold each.
- Raise the gold: sell to the Blacksmith the spare gear and rings the bag holds (keep only what the
  build will wear), and hand in finished quests (sro-quest).
- Buy when the gold covers the weapon plus the trip's potions; for a bow also arrows for the hunt: about
  4 a kill at low level (96 arrows lasted 25 kills), so 300-500 for a 40-minute hunt (2 gold each). The
  runtime reloads them from the bag during a hunt.
- Wear it at once (`sro_equip`), then restart the hunt so the build's skills join the rotation.
- Gear has a level requirement, and some gear a mastery requirement too: the next degree needs a higher
  level (degree 2 from about level 8). "Không thể trang bị đồ vật vì cấp độ hoặc cấp độ tuyệt kỹ ... còn
  thấp" means one of them is short: buy only what the character can wear now, or raise the weapon's
  mastery first (`sro_build action=apply`). Each skill also needs its own weapon kind: a spear skill is
  refused while a glaive is worn (the hunt skips such skills by itself).

## Rules

- Weapons stay the build's kind (sro-build): the guide only offers those.
- Armour class does not mix: clothes, light and heavy armour cannot be worn together. To switch class, take
  off every body piece of the old class first (`sro_equip action=remove`).
- Repair at the Blacksmith or Protector Trader when an item shows "needs repair".
- No enhancement (+N with elixirs) unless the player asked for it.
