---
name: sro-leveling
title: Level up
description: Level the character as fast as is safe - pick an area for its level from the shard's own spawn atlas, prepare, hunt with skills and a pick-up pet, and move on when the area stops paying. Use when the player says "lên cấp", "đi săn", "cày tới cấp N", "level up", "grind".
version: 0.1.0
wave: 1
priority: P0
stages: [T0, T1, T2, T3, T4]
roles: all
tools: [sro_guide, sro_hunt_start, sro_hunt_stop, sro_autopotion, sro_goal, sro_wait, sro_build, sro_pet, sro_session_report, sro_notes, sro_status]
args:
  to_level: The level to reach
benchmark: tools/live/grind.mjs
---
# Level up

## Choose the area

0. Quests first (sro-quest): when a quest you hold names monsters in your level window, hunt at the spawn
   it names (`sro_hunt_start targets=[...]` there): the kills pay twice. Otherwise:
1. The window follows the gear (owner's rule): with the weapon and all six armour pieces Seal of Sun of
   the level's degree (1, 8, 16, 24, 32, 42, 52, 64, 76, 90), monsters from level + 1 to level + 5, best
   around + 4; otherwise level - 2 to level + 2. Two deaths in half an hour put it back near the level.
   Monsters above you pay more EXP a kill, and EXP falls off fast below it. Among areas of the same level
   prefer wide, open ground with higher fields nearby. `sro_guide topic=hunt` ranks areas from the
   shard's spawn atlas for exactly this window (leave `below` and `above` unset), and offers only areas within reach, ranked by the walk there: an area across the
   river or in another town says which ferry or gate it goes by (the hunt takes it itself; its fee is
   paid in gold). It names the areas out of reach. Take the first area unless `sro_notes` says it is
   bad. An area printed "walk not checked yet" may not be walkable: ask the guide again and hunt only
   where a walk is given. The guide also weighs the walk to the nearest Herbalist (printed per area): every
   supply trip pays it.
2. The status line "Farm spots for level L: ..." lists where this character earned the most EXP a minute
   lately ("N EXP/min, K kills/min, monsters Lv M over the last T min"). It leaves out spots whose monsters
   are 3 or more levels below you. Prefer the guide's first area when its monsters are higher in the window;
   never stay on a spot just because its kills a minute are high (playtest: a level 18-19 archer spent
   2 hours on level 10-14 tigers, about 90 minutes a level).
3. Tell the player the area, monster levels and walking time in one line.

## Prepare (before leaving town)

- sro-town-trip checklist: potions for the planned time, 2 return scrolls, repaired gear, free bag slots.
- sro-pet: the pick-up pet out with pickup on; the hunt then leaves the drops to the pet.
- `sro_build action=apply` if there are points to spend.
- `sro_goal kind=level target=<to_level>` so the time is measured.

## Hunt

- Never start a hunt in town or at the revive point: take the centre from `sro_guide topic=hunt`. Start
  with the call `sro_guide` printed, e.g. `sro_hunt_start center_x=... center_y=... radius=... loot=false`.
  Without lists the runtime fights with the learned attack skills and keeps one imbue (again in the middle
  of a fight, as it lapses after seconds) and the other learned buffs up; pass `skills` and `buffs` only to
  override (see sro-build for the build's rotation). A `buffs` list replaces the automatic one: leaving the
  imbue out of it costs most of an INT build's damage.
- A full-INT build farms monsters at or below its level, never above, where a normal one dies to one cast
  (owner, 2026-11-30). The runtime counts the casts per kill and aims 2 levels lower when too many take a
  second one ("Only N of M normal monsters ... died to one cast"), and one level higher again after 3
  level-ups. Take areas from `sro_guide topic=hunt` (it applies the same ceiling) and leave out `stay` so the
  hunt can move.
- Level with the hunt, not with `sro_attack` one monster at a time, above all at levels 1-5: the hunt
  loots, rests between fights and skips a target that stands near a champion or giant it does not fight
  (champions raise no strong-near event, and one 2 levels up kills a level-1 character with no potions).
  `sro_attack` is for a single chosen target; when it warns "Careful: champion ...", pick another.
- `sro_hunt_start` answers "Busy with <task>" while a supply trip or the walk to the area runs; the hunt
  starts by itself when it ends. Do not call it again: `sro_wait` (it returns on task-done / hunt), or
  `sro_hunt_stop` first if you want a different plan.
- `sro_autopotion` at about 50% HP and 30% MP unless the player chose otherwise.
- The hunt widens its own search when monsters are few: "Few monsters here: widening the search to radius R"
  (up to 100), and narrows again with "Monsters are plentiful again". Leave it; do not restart the hunt
  with a bigger radius yourself.
- While the runtime walks ("walk to the hunting area", "walk back to the hunting area"), only `sro_wait`:
  a walk from town takes up to 4 minutes. Never stop it to walk by hand with `sro_move` unless a `stuck`
  event or a task-failed says so (playtest: a cancelled walk was redone by hand to a wrong point).
- A fight on the way to the area ("fighting back on the way to the hunting area") is not the hunt: the
  walk goes on by itself once the attackers are dead.
- Watch with `sro_wait` 45 s. On `level-up`: `sro_build action=apply`, then `sro_guide topic=hunt`; when
  its first area is not this one, move there now (below level 10 a level takes minutes, and an area two
  levels down pays little: 24 EXP a kill on level-1 Ma Rơm at level 3).

## Move on when

- Potions go faster than about 10 a minute (45 herbs gone in 90 s at the level-7 swamp at level 6):
  the area is too strong, move one step lower at once.
- A supply trip's potions last less than about 3 round trips to town (5 a minute with an 8-minute round
  trip). The runtime then hunts on to the last potion and says "N HP potions last under M minutes here
  ... An easier or nearer area would pay better": move to an area nearer town or with weaker monsters.
- The next area is far (over about 600 units) or across stronger monsters: `sro_hunt_stop` first and go
  by town (return scroll, then walk out from town), not straight across; walking a level-7 archer 840
  units east to Ma Bia with the hunt on ended in a death on the way.
- Monsters are 2 or more levels below you (EXP falls off), or the guide ranks another area first. Check
  this at every level-up: the window moves with you, and the area that fit at level 16 is 3-4 levels down
  by level 19.
- `sro_session_report` shows EXP/h in the last 15 minutes below 70% of what this area gave at first.
- The hunt notes "Many targets here stand behind walls: move the hunt centre to open ground", or
  "Cannot attack due to an obstacle" keeps coming: the area is walled - temple and tomb courtyards,
  ledges, stairs. The hunt already prefers monsters it can reach, but a walled area leaves few of them.
  Move to open ground; `sro_guide topic=hunt` says when an area's spawn points are behind walls and ranks
  such areas lower. For a bow, the entrance of the Qin-Shi tomb was one: stuck twice in an afternoon, while the
  grassland west of Jangan ran at 9 kills a minute (level 11, 2026-11-28).
- The hunt says "This area stays thin even at radius 100": it moves to a remembered farm spot, or looks
  for another area a walk reaches, by itself; only when it ends with "choose another area for level L
  (sro_guide topic=hunt)" (a plan with `stay` or `targets`) do that yourself.
- You died twice here in 30 minutes (sro-recovery).
- Other players crowd the area for more than 5 minutes.

It also leaves an area whose EXP fell under half of what it gave ("EXP here fell to N a minute from M"),
and after a walk to an area fails, `sro_hunt_start resume=true` goes back to the area hunted before.

The hunt also leaves an outgrown area by itself: when its monsters average 3 or more levels below you
it notes "Monsters here average level M, you are level L: moving the hunt to ..." and walks there. Let it,
and do not move it back. It stays while a running quest's monsters are there, with `targets` named, or
with `stay=true` (use `stay` only when the player wants this very area, or you hunt it for its drops).

Then `sro_hunt_stop`, `sro_guide topic=hunt` again, and walk to the next area.

## Done

At the target level: `sro_hunt_stop`, report the time from `sro_goal` and the session numbers, save a
`sro_notes tag=hunt` line for areas that paid well.

## Moving on by itself

The hunt changes area by itself: when the monsters are outgrown (3 or more levels under, or at or below the
level with the full Sun set), when kills stop for 4 minutes, after 3 level-ups (otherwise at most every 15
minutes), or when it sticks. Naming `targets` or `stay=true` pins the area: use them only for a purpose,
and drop them afterwards. In a new town it sets the return point at the gate.

