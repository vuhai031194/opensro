---
name: sro-build
title: Build the character
description: Choose one clear build with the player and follow it - masteries, SP, STR/INT points, which skills to learn and in what order - so points never pile up unspent. Use when creating a character, after level-ups, when SP or stat points are unspent, or when the player asks "nên học gì", "cộng điểm thế nào", "what should I learn".
version: 0.1.0
wave: 1
priority: P0
stages: [T0, T1, T2, T3, T4]
roles: [melee, ranged, magic, support]
tools: [sro_build, sro_guide, sro_train, sro_raise_stat, sro_skills, sro_hunt_start, sro_connect]
args:
  build: bicheon, pacheon, force, heuksal, nuker, warrior or cleric
benchmark: tools/live/grind.mjs
---
# Build the character

## Choose once

0. `sro_facts topic=masteries` - what each mastery's skill lines do here and the mastery level each opens
   at. Pure STR or pure INT scales damage far better than a split (sro_facts topic=combat).
1. `sro_build` shows the saved build, or the list of builds when none is saved.
2. Agree the build with the player. Without a preference, take the build that matches the character's
   weapon and race:
   - melee: `bicheon` (sword/blade, Chinese) or `warrior` (European)
   - ranged: `pacheon` (bow, Chinese); with STR:INT 1:2 points `pacheon-hybrid` (Fire and Lightning full,
     Cold to 30)
   - support: `force` (Chinese) or `cleric` (European) - heals, cures and resurrection, best in a party
   - magic: `nuker` (Heuksal + Fire + Cold, pure INT: the community's spear nuker). Heuksal gives its
     attacks from mastery 5; Fire's imbue and nukes (Flame Wave from 30) carry the damage later.
   Every Chinese build trains three masteries - a weapon mastery and two elements - because the mastery
   total is 300 with each mastery held a few levels under the character (below), so all three keep up. A build saved with
   two masteries gains its third by itself; to change a build's masteries, `sro_build action=set` again.
   The elements' own attacks open late (Fire's Flame Wave at 30, Lightning's Shock Lion Shout at 17,
   Cold Wave at 12): a build without a weapon mastery has nothing to fight with early.
   A new character is created with the build's weapon (`create_weapon`, see sro-play "New character").
3. `sro_build action=set build=<key>`. It is kept across sessions; change it only when the player asks.
   A custom build: `sro_build action=set masteries=[...] stats=str|int|hybrid`.
   A catalogue build with other stats keeps its key (a full INT bow: `build=pacheon stats=int`).

## Spend points (the SP economy of this server)

How the server pays SP (checked in its source, action/reward.go): the "gap" is the character level minus
the HIGHEST mastery level. Each level of gap moves 10% of the kill EXP into skill EXP (EXP 1 - 0.1 x gap,
skill EXP 1 + 0.1 x gap, both kept within 10%-190%); 400 skill EXP make 1 SP. The other masteries do not
count. At no gap, a level's kill SP pays about three mastery levels of that level - so raising all three
masteries every level leaves nothing for skills, and a second or third mastery raised without a skill to
open buys neither EXP nor SP.

At this shard's x100 SP, thousands of SP left over at a mastery cap are normal: every mastery waits for
the character's level, and nothing better is left to buy. Do not chase it with off-build skills.

The hunt runs this plan by itself between fights ("Build: Pacheon 9 -> 10 (N SP)", "Learned X lvN"),
whenever a level-up or new SP pays for its next step; `sro_build action=apply` runs the same plan at
session start or out of a hunt. It spends in this order:

1. stat points by the build's style;
2. new skill lines open now (a first heal, the next attack, the imbue) - the most value per SP;
3. the first mastery up to its cap: the character level up to level 8; then every mastery, weapon and force
   alike, trails the character by 5 below level 64 and by 7 from there (never under 8). The owner's schedule
   (2026-11-29): each level of gap costs 10% of the EXP for 10% more SP. A gap of 5 is the narrowest whose
   kill SP buys three masteries and every skill up to 64, with 40% fewer kills than 7; after 64 the gap of 7
   saves the SP that masteries of 90 take. A mastery already above the cap stays;
4. keeps a reserve: the price of the first mastery's next level, paid when the cap rises at the next
   level-up. A first mastery further above the cap (raised before the rule) keeps no reserve, and the SP
   goes to the steps below;
5. above the reserve: upgrades of known lines (attacks, then buffs), and the other masteries raised only
   as far as the line or tier they open (never past the same cap), learned at once;
6. passives last.

Running speed comes from the mall's scroll (+100% for 20 silk an hour, kept on by the hunt), not from Lightning: its
running buff gives 20% at mastery 12, 47% at 39, and is cast only when no scroll is to be had (no silk). Lightning is
raised for what it does in a fight, as a full mastery of the build, or for the dash below (owner, 2026-12-03).

The STR:INT 1:2 archer (`pacheon-hybrid`): an arrow carries the imbue's magical hit at the skill's own percent, more
than half of that archer's damage. Fire's imbue is the strongest; Lightning's Piercing Force adds 10% to the magical
part from 28 and 15% from 48, with evasion (Concentration), Ghost Walk and Thunderbolts on crowds. The 300 total leaves
Cold 30: the cold guard, Frost Nova and the first Snow Shield. Say `build=pacheon-hybrid`; the 1:2 points come with it.

A full-INT Chinese build without Lightning takes the dash (owner, 2026-11-29): Lightning to 32 and
Ghost Walk (Phantom), which the hunt casts to get away from a monster that is winning (sro-combat), and the
better Grass Walk levels that Lightning opens. The mastery total is 300, so the build's last mastery (Cold
in Pacheon + Fire + Cold) stops at 88 and the other two still reach 90. The plan does both by itself.

- Know the SP ahead, not after the level-up: `sro_build action=forecast` (levels=10 by default, up to 30)
  replays this plan level by level with each level's kill SP - what each level-up buys, what waits, and
  what a skill-EXP ticket or a held gap would change. Run it at session start and every 5 levels, and tell
  the player one line ("SP enough up to level N; from N, X SP of skills wait").
- When it shows skills waiting, add SP without losing EXP first: quests (their skill EXP rewards),
  champions, giants and party monsters when safe (x2 / x15 / x7.5 SP a kill). Premium Gold Time already
  gives +100% skill EXP with its +100% EXP (3 hours of play a day); a skill-only ticket cannot run beside it.
  The owner's gap schedule is already in the plan; do not change it on your own.
- What pays more SP per kill here (checked in the server's reward code; the community's SP guides agree):
  monsters up to 10 levels above you (+3% EXP and SP per level, at most +39%) - but solo stay within +2;
  champions x2, elites x4, giants x15, party monsters x7.5 (hunt them when safe, sro-elite); quests pay
  skill EXP too. Tricks from the guides that do not apply here: dying to lose levels, SP balls, job caves.
- The plan never spends on an older generation of a line once a newer one is open (BOW_CRITICAL_A stops
  rising when BOW_CRITICAL_B opens at mastery 27), nor on a second element's imbue.
- SP sitting at the reserve is right, not waste. Do not spend it by hand on masteries or skills the plan
  left out (`sro_train` / `sro_raise_stat` only when the player asks for something off the plan).
- "Nothing more to spend now" names what the SP is saved for: "Saving for: learn X lv3 (41 SP); SP 15 of 41"
  and, when the gap holds the first mastery, "Pacheon 19 waits for character level 24". Tell the player
  that line; the hunt buys the step by itself once the SP reaches the price.
- "Nothing more to spend now: no further skill or mastery of the build opens at this level" means just that: the SP is
  not being saved for anything. Say which level opens the next thing.
- A player who asks to raise a secondary mastery anyway: raise it with `sro_train` up to the cap, and say
  truthfully what it opens there (`sro_train` lists the next unlocks). A second element's imbue cannot run
  beside the first, and a skill past the cap waits for the character level.
- `sro_train` refuses a mastery raise past the gap ("... is at its cap"). Pass `past_gap=true` only when the
  player asked for exactly that. A free pile of SP is not such a request.
- The gap schedule is the owner's rule; tell the player when it holds a raise back ("Pacheon waits at 15
  until level 23") rather than spending around it by hand.
- `sro_build` (show) lists what it would do; `sro_train` shows every learnable skill.

## Use what you learn

- New attack skills join the hunt's automatic rotation by themselves.
- New buffs join too, when the hunt names no `buffs`; a hunt with a list needs a restart with the new one.
- Read the role module for the build (`build` argument, or the roles folder) for the rotation and the
  points style.

## A new character

`sro_connect create_name=<name>` creates one when the account has none. Pick race and weapon to match the
build. Masteries 0 -> 1 are free: take the build's first mastery at once.

Levels 1-4 have nothing to learn: every Chinese mastery's first skill opens at mastery 5 (Bicheon's
Smash, Heuksal's Pierce, Pacheon's Critical shot, each element's imbue, Force's self heal), and a mastery
cannot pass the character level. Until level 5 the hunt fights with plain weapon hits and `apply` only
raises masteries ("Nothing more to spend now" is expected). At level 5 `apply` learns the first attack (or
the Force's heal); a hunt with no `buffs` list keeps the element's imbue up by itself (sro-combat).
