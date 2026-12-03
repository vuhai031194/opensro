---
name: sro-combat
title: Fight with the right skills
description: Choose the attack skills and buffs the runtime fights with - area attacks when monsters crowd, buffs kept up, MP saved - and check the choice by how fast monsters die. Use after learning new skills, when kills are slow, MP runs out often, or the player asks "dùng skill nào", "đánh nhanh hơn".
version: 0.1.0
wave: 2
priority: P1
stages: [T1, T2, T3, T4]
roles: [melee, ranged, magic, support]
tools: [sro_guide, sro_hunt_start, sro_hunt_stop, sro_skills, sro_cast, sro_berserk, sro_session_report, sro_autopotion]
benchmark: tools/live/combat.mjs
---
# Fight with the right skills

The runtime casts skills at game speed. You choose the list once and change it only when something changes.

## Choose

0. `sro_facts topic=masteries` says what each skill line does (single target, area, knockdown, buff) and
   from which mastery level; trust it over what you remember of other versions.
1. `sro_guide topic=skills` lists the learned skills: attacks (area ones first), buffs, passives, and
   prints the `sro_hunt_start` call with them.
2. Attacks: without a list the runtime uses every learned attack, highest level first, and a line learned
   later joins by itself - so leave `skills` out unless you need a special order. A hunt started with a
   `skills` list does not take a new line: after a "Learned <new skill>" note, restart it with the list
   from `sro_guide topic=skills`. Pass `skills` to
   put area attacks first where monsters come in groups, or single-target ones for lone monsters.
   A STR build attacks with its weapon's skills only (Bicheon, Heuksal or Pacheon; Warrior or Rogue): its
   Fire, Cold, Lightning and Force skills serve their buffs (imbue, shields, speed, heals), never as
   attacks, because their damage on STR stats is tiny (owner's rule). The runtime keeps them out of the
   attacks by itself; never put one in `skills` for a STR build.
3. Buffs: leave `buffs` out. The hunt then keeps up the build's imbue (pressed again in the middle of a
   fight, as it lapses after seconds), the learned guard, attack, hit and range buffs and the speed skill.
   An imbue costs MP every few seconds: keep MP potions up. A `buffs` list replaces all of that, so pass one
   only for something the automatic set leaves out, with the imbue in it. Never put a buff in `skills` (the
   hunt drops it there). Only one imbue can be up at a time. Leave out heals and resurrection. A skill the
   server refuses twice in a row rests for 60 s. A player who says the damage is weak: check the imbue
   first (the status MP falls steadily in a fight while it is being cast).
4. Restart the hunt with the new lists (`sro_hunt_stop`, then `sro_hunt_start ... skills=[...] buffs=[...]`).

## Berserk (the 5-orb gauge)

The status shows "Berserk: N/5"; kills fill it (about 8% a kill near your level, a giant or unique much
more). Fired, it doubles damage and walking speed for 60 s. The hunt fires it by itself with a full gauge
when 3 or more monsters stand within 15 units of the target, or the target is a champion, giant, elite or
unique; a kite at low HP fires it too. Fire it yourself with `sro_berserk` (or a playbook rule
`{action: "berserk"}`) for:

- a party monster or a unique you chose to fight (sro-elite) - right at the start of the fight;
- running away (sro-threat) or chasing someone your player told you to catch - double speed;
- never on a lone weak monster: the gauge takes a while to refill.

## Monsters that attack you

The hunt fights back first: a monster hitting the character or its pet within 25 units becomes the target
at once, whatever the area, level or rank filters say ("Attacked by X: fighting back").

## Kiting a monster that is winning

With HP under 50% and a giant, unique or titan striking, or a monster 5+ levels up (6+ with the full Sun
set), the hunt kites it by itself ("Kiting X"): Snow Shield, a freeze or frostbite on it, a Lightning dash
(Ghost Walk, Lightning 32+) or a walk away, a rest until HP is back at 85%, then the fight again. After 3
rounds it leaves the monster behind ("Leaving X") and hunts on. Only a monster nothing shakes off for 45 s,
or HP under 15% with no dash and no hold ready, sends it back to town. Do not stop the hunt or read a
return scroll while it kites.
Every saved build fights giants by default (a new hunt without `ranks` takes them on; owner, 2026-11-30). A
build with STR kites one only under 35% HP; full INT kites it earlier, as any monster winning the fight. A
unique or titan the hunt did not choose (by `ranks` or `targets`) is got away from once and left (one that
comes after the character is fought). HP held under 35% for 6 s while anything strikes also makes the
character get clear, recover and fight on.

A full-INT character keeps Snow Shield up while it hunts (it pays part of the damage with MP: keep MP
potions stocked). Cold gives the shield (mastery 20) and the freezes; Lightning 32 gives the dash.

## Buff scrolls

While hunting the runtime keeps every buff scroll effect on that can run beside the others, one read at a
time: Trigger (or Hit and Evasion together), +20% damage (the bought ones while more than 3 are held),
damage absorption, max HP, max MP, STR and INT; a held speed scroll before any bought one. More than 20 of
one kind is sold on a town trip. Do not read or sell them by hand.

## Slow and freeze skills

A skill that only slows, freezes or stuns (Cold wave, the area freeze) deals no damage, so it slows
training. The hunt leaves it out of the attacks and the buffs, also when `skills` or `buffs` name it, and
casts it by itself only to defend: a champion, giant, elite, unique or a monster 5+ levels up that is
striking the character, and again only once the effect has worn off. Do not cast it in ordinary training.
Cast it yourself with `sro_cast` only to hold off a strong opponent, a player attacking you included.

## Status effects

The runtime drinks cures by itself, hunting or walking. Freeze, frostbite, burn, shock, poison and zombie
take a universal pill (the Herbalist's, or a mall cure bag): the smallest held pill that ends what is left,
again until it is gone. Other bad states (sleep, root, fear and the like, not stun) take a held special
universal pill, once every 20 s. Keep universal pills in the bag: at the Herbalist the runtime tops them up,
and it says so once when an effect finds none ("buy some at the Herbalist"). Special pills are expensive and
are not bought by themselves.

## Fire Shield with a two-handed weapon

With a bow, spear or glaive the hunt raises a learned Fire Shield by itself between fights: it puts a shield
from the bag on, casts, and wears the weapon (and arrows) again; the effect stays for minutes. It needs a
Chinese shield the character can wear in the bag, which it then never sells or stores, and a free bag slot.
When it says it needs a shield, buy the cheapest one of your level. A sword or blade with a shield casts it as
any buff. If it says the weapon could not be worn again, equip it with `sro_equip` before fighting.

## The quickslot bar

The runtime puts what the hunt uses on the player's quickslot bar, so a player who takes control can press
the same keys and see how the AI fights: F1 keys 1-9 and 0 first, then F2 and F3, in this order - attacks
in rotation order, buffs (imbue first), the HP potion, the MP potion, a return scroll, a resurrection
scroll. It rewrites only its own slots when the layout changes ("Quickslots: F1 1 ..."), never while the
player holds the controls, and leaves the player's other bindings alone. Do not bind slots yourself.
Berserk has no slot: `sro_berserk`.

## Check

- Kills per minute rise and MP lasts: keep it.
- MP runs out more than once in 10 minutes: drop the most expensive attack from the list, or raise the
  MP potion threshold with `sro_autopotion`.
- A skill the game refuses (event `refused`) again and again: take it off the list. Not for "Something
  blocks the line to X" (cast refusal 16, an obstacle between you and the target): the hunt steps closer
  or takes another target by itself, and the skill is fine. Many of those at one spot: move the hunt centre.
  If the notice "Không thể tấn công vì có vật cản" keeps repeating for about 20 s on one target, the hunt is
  stuck on it: `sro_hunt_stop`, `sro_move` 10-15 units to the side of the obstacle (a tree, wall or rock
  between you and it), then `sro_hunt_start resume=true`.

Read the build's role module (sro-build) for the build's own rotation notes.
