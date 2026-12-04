---
name: sro-gear
title: Wear the best gear
description: Keep the character in the best gear its level and gold allow - compare worn gear with the bag and the shops, buy and wear upgrades at each new degree, keep durability up. Use after level-ups that open a new degree, when a drop looks better, when gold piles up, or when the player says "đổi đồ", "mua vũ khí", "mặc đồ tốt hơn".
version: 0.1.0
wave: 2
priority: P1
stages: [T1, T2, T3, T4]
roles: [melee, ranged, magic, support]
tools: [sro_gacha, sro_storage, sro_guide, sro_equip, sro_shop_open, sro_shop_buy, sro_shop_sell, sro_npc, sro_places, sro_repair, sro_inventory, sro_status, sro_build]
benchmark: tools/live/wave1.mjs
---
# Wear the best gear

The game decides what the character may wear (level, mastery, gender, race, armour class); the tools use
the client's own rules and numbers, so trust them over memory.

## What the runtime does by itself

Between fights and on every town errand (supply, ammo, repair trips), whether or not the player is
signed in beside it:

- it wears any upgrade it finds in the bag or the pick-up pet's bag - the build's weapon kind, light or heavy
  armour whichever is stronger (never clothes beside armour), only what the character can wear now
  ("Equipped X instead of Y");
- it moves potions, arrows and scrolls the pet picked up into the bag;
- it sells junk at the NPC it visits (plain and blue gear that would never beat the worn piece; seal gear
  only once it is outgrown: of a lower degree than the worn piece, or never wearable; never quest items,
  elixirs or stones; buff scrolls above 20 of one kind, weak potions and pills when stronger ones are held, plain
  potions once mall bags as strong hold 300 drinks,
  arrows above 5,000) - "Sold N items for G gold";
- stored Sun pieces are taken out and worn once the level allows them ("wear stored gear": a new weapon,
  three or more pieces, or any piece while in town); what comes off goes into the storage;
- once per character level it visits the Blacksmith and the Protector Trader, and the Accessory Trader when a
  ring, earring or necklace is behind the level, and buys the upgrades the character can wear now, weapon
  first, keeping 25% of the gold plus 20,000 ("Bought and equipped X"). Nothing but a weapon is bought when
  the next degree opens within four levels.

When the player wants armour from drops only, `sro_build action=set shopGear=false` stops the shop buys
(`shopGear=true` turns them on again).

So use the steps below by hand only for what the runtime does not do: a class switch, a build change, or a
buy the player asked for.

## Seal of Sun from the Magic POP (owner's rule)

Gear decides how fast you level, so these draws need no question to the player (`sro_gacha`):

- right after a character is created, before the first hunt: the full degree-1 set (`degree=1`), then the
  weapons of degrees 2, 3 and 4 (`degree=2`, `degree=3`, `degree=4`, one after another; about 260 silk for
  a bow). At x100 EXP level 24 is ten minutes away, and each later draw is a trip to town. They wait in the
  bag and the runtime wears each at its level (8, 16, 24);
- after that, the weapon when your level can wear a new degree's: 32 for degree 5, 42 for 6, 52 for 7,
  64 for 8 (its odds are a tenth). `degree=N` draws the weapon, and with a sword or a blade the shield too.
  Come to town, draw it, go back to the farm.

Armour and jewellery come from better monster drops (and the shop buys below, unless the player
turned them off). Keep 15 bag slots free before a draw. The tool skips pieces already held. Any other draw
needs the player's word.

## Gear kept for later levels

For every character the runtime keeps, for each slot, the best plain piece that will beat the worn one once
its level is reached, and sells the other plain gear (owner, 2026-11-30); do not sell a kept piece by hand.
A town trip with a tight bag puts the kept pieces still waiting for their level into the storage, and the
runtime takes stored gear out again once the level allows it ("wear stored gear"). It wears bag and pet-bag
gear when its level comes.

## Compare

1. `sro_guide topic=gear` - worn items with a score, better items already in the bag, and, when a shop is
   open, better goods for sale with their price.
2. Wear bag upgrades at once: the guide prints the `sro_equip slot=...` call.
3. In town, open the shops that matter and run the guide again:
   - weapons and shields: the Blacksmith (`sro_shop_open` there, after `sro_npc`)
   - armour: the Protector Trader
   - jewellery: the Accessory Trader (`sro_npc name="accessory trader"`; degrees 1-3 in Jangan, 3-5 in
     Donwhang, 5-9 in Hotan)

## Buy

- Keep the gold reserve for potions and repairs (sro-budget); buy the biggest gain first, usually the
  weapon, then chest and legs.
- Buy gear only from what `sro_guide topic=gear` (with the shop open) offers as an upgrade you can wear
  now. The shops sell the next degree too: `sro_shop_open` marks it "needs level N" and `sro_shop_buy`
  refuses it (`ahead=true` buys it anyway: only when that level is minutes away). Gender, race and
  armour class show only when wearing, and the guide checks them. Then `sro_shop_buy tab=.. slot=..`,
  `sro_equip` the new item, and sell the old one (`sro_shop_sell`).
- Light and heavy armour mix freely: take the stronger piece in each slot (owner, 2026-11-27). Only clothes
  refuse to mix with armour.
- Seal gear is worth levels: Seal of Sun counts as 15 levels above plain gear of its own degree, and each
  +1 as about one more (`sro_facts`). A D1 Sun piece at +3 or +4 beats plain D3; plain gear passes a worn
  Sun piece only about 16 levels on. Never buy plain armour for a slot that wears Sun: the hunt puts the
  Sun piece back at once, and the gold is lost.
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
- Clothes and armour (light or heavy) cannot be worn together. To switch between them, take off every body
  piece first (`sro_equip action=remove`).
- Repair at the Blacksmith or Protector Trader when an item shows "needs repair".
- No enhancement (+N with elixirs) unless the player asked for it.
