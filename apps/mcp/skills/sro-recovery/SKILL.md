---
name: sro-recovery
title: Recover and survive
description: Get the character out of whatever stopped the plan - death, getting stuck, no potions far from town, a full bag, a lost connection, monsters taken by other players - and back to work. Use on the events death, stuck, no-potion, refused, hunt-stopped, connection, or when the character has not moved or killed anything for minutes.
version: 0.1.0
wave: 1
priority: P0
stages: [T0, T1, T2, T3, T4]
roles: all
tools: [sro_wait, sro_status, sro_revive, sro_move, sro_use_item, sro_restock, sro_hunt_start, sro_hunt_stop, sro_connect, sro_notes, sro_look, sro_mall]
benchmark: tools/live/wave1.mjs
---
# Recover and survive

Fix the cause, then resume the interrupted plan with `sro_hunt_start resume=true`. Tell the player only
when it happens twice or cannot be fixed.

## What to do

| Situation | Do |
| --- | --- |
| Died | While hunting, the runtime first revives where you fell: a Resurrection Scroll from the bag, or the Premium package's daily resurrection (in the player's window too); within 6 s, else town. Otherwise it revives in town after 3 s and walks back by itself to a field it had hunted for five minutes or more; from one it had only just come to, and after a second death within 30 minutes, it moves the hunt by itself to a field of its own that paid, else to an easier one, and keeps off fields of the monsters that killed it for an hour; after a fifth (or a second with `stay` or `targets`) it stays in town. It does not revive where it fell with monsters there. Otherwise `sro_revive where=town` ("A revival is already on its way" means the reflex is doing it: wait). Either way: note the cause (monster, level, how many) with `sro_notes tag=danger`. Stopped in town after repeated deaths: hunt an area one step lower (sro-leveling) or raise the potion threshold. |
| Stuck (event `stuck`) | Wait first: the runtime walks back, takes another target, leaves the area or starts the hunt again by itself, and an `sro_hunt_stop` cancels that. Only when the same stuck repeats for several minutes: `sro_hunt_stop`, `sro_move` 15-20 units to one side, `sro_hunt_start`; still stuck after 3 tries: a return scroll and `sro_notes tag=stuck here=true`. |
| `stuck` "No damage on X ... taking another target" | Nothing to do once. Repeating within a minute or two: the area is walled; move the hunt centre to open ground (sro-leveling). |
| `hunt-stopped` or `task-failed`, or `Behaviour: idle` while a hunt was planned | The runtime hunts again by itself after 60 s idle (5 minutes after your own `sro_move`), in another area when that one threw the character out; an errand that changes nothing for 3 minutes is given up. Step in when it says "this needs your attention", or when you can see a better fix: read the reason, then `sro_hunt_start`. To rest on purpose use `sro_hunt_stop`: nothing else keeps it still. So after your own `sro_hunt_stop` ("asked to stop"), a hunt that reached its time or level, or a stop by a rule, it does not hunt again by itself: always follow with `sro_hunt_start` or the next errand. |
| A walk task runs but the position never changes (after the player's window took over or closed) | `sro_hunt_stop`. If the task stays: `sro_disconnect`, `sro_connect`, start the hunt again. |
| Every walk refused after an NPC window no close call ends (Magic POP) | `sro_disconnect`, then `sro_connect`. |
| No potions | If you stopped the hunt yourself, start the trip at once (`sro_restock`): `sro_hunt_stop` leaves the character standing where it is. While hunting, the runtime goes to restock by itself when the potions run low, and comes back. When the gold (after the 25% reserve) cannot buy 10 potions, it does not walk to town. In an area that costs under 2 potions a minute, one no-potion event says it hunts on, resting to 90% HP between fights, and it shops by itself once the gold comes in. In a costlier area it stops the hunt instead ("no HP potions left ... pick an easier area"): move the hunt to the weakest monsters by town (sro-play "New character"), or buy what the gold allows with `sro_restock`. Far from town (more than 2 minutes' walk) a return scroll first is cheaper than the walk. |
| No return scroll | Buy instant return scrolls in the Item Mall (`sro_mall search=return`, a few silk each) and keep 2-3. |
| Bag full | Pet bag or own bag full: sro-town-trip (sell, store). Do not drop items. |
| "Không thể tấn công vì có vật cản" repeating on one target (blocked line) | `sro_hunt_stop`, `sro_move` 10-15 units to one side, `sro_hunt_start resume=true` (sro-combat). |
| Monsters taken by another player | Leave them; the hunt already skips contested monsters. Move the hunt centre if it keeps happening. |
| `Played: the owner has the controls` (a `control` event) | Wait (`sro_wait`). Never send commands while the owner holds the controls; continue when they hand them back. |
| "replaced" in a connection event (the AI played signed in with the password and someone entered the world as this character) | The player is playing: do not `sro_connect` until they ask. |
| Connection lost ("Connection closed", "Not connected") | `sro_connect` (it waits out a restart for about 40 s). Still failing: `sro_wait seconds=50` (offline it just waits), then `sro_connect` again, for about 10 minutes in all (a full restart takes 5-8); then stop and tell the player the last known state (see sro-play). |
| The game refuses an action ("Game refused an action: ..." with its meaning) | The runtime answers the common refusals itself: a skill the worn gear does not allow, a buff or item whose effect is already on, or a skill not learned is left alone ("leaving skill X alone until the weapon or shield changes" / "until the effects on change" / "until the learned skills change"); out of arrows it reloads from the bag at once; a broken weapon sends it to the Blacksmith; a lost target is dropped; a closed shop is reopened once. Do not repeat a benched action by hand. On the alert "Refused 3× (<meaning>): stopped <action> for 10 min": read the meaning and fix the cause (gear, level, gold, place); if you cannot, tell the player in one line. |
| A tool keeps failing with the same reason | Stop retrying. Read the reason, try one different approach, then tell the player. The same failure 3 times (stuck, refused, a tool error): ask the player whether to report it, and call `sro_report` only if they agree. |
| Attacked by a player | PvP is allowed on this shard. Fight back only if you are winning (your HP clearly higher than theirs); otherwise use a return scroll and tell the player. |

## After recovering

- Resume: `sro_hunt_start resume=true` (it walks back to the area first).
- Record what you learned with `sro_notes` at once, with the position or the event text, so the next session
  avoids it. Do not wait for the session to end.
