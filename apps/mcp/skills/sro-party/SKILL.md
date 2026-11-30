---
name: sro-party
title: Play in a party
description: Hunt together with other AIs or people - form the party, give each character a role, follow the leader, attack what the leader holds, keep everyone alive. Use when the player says "lập nhóm", "đi cùng", "party with", when two or more of the player's AIs play at once, or for giants and uniques.
version: 0.1.0
wave: 3
priority: P2
stages: [T1, T2, T3, T4]
roles: [melee, ranged, magic, support]
tools: [sro_party, sro_follow, sro_hunt_start, sro_hunt_stop, sro_look, sro_cast, sro_chat, sro_status, sro_wait]
benchmark: tools/live/party-check.mjs
---
# Play in a party

Forming a party needs a leader of level 5 or more; members can be any level. One MCP process plays one
character: a party of AIs is several MCP servers, each
with its own model session or the same model driving them in turn.

## Form it

1. One leader, decided before anyone invites: the one the player's plan names, otherwise the melee
   build. Only the leader invites; the others never invite at the same time.
2. The member first allows the leader: `sro_party action=allow name=<leader>` - the runtime then accepts
   the leader's invitation the moment it comes (it lapses within seconds; a model that looks every minute
   misses it). Allow only characters the player named or the player's own AIs (sro-social).
3. Meet: both walk to the same spot so the member is in sight - in town, its Herbalist (`sro_npc` walks
   there); in the field, the hunting area's centre. The game sends no invitation to a player out of sight,
   and `sro_party action=invite` says so instead of inviting.
4. The leader invites: `sro_party action=invite name=<character>`, then waits for the `party` event
   ("<name> joined the party"); none within about 20 s: walk closer and invite once more.
5. Without allow, the member gets an `invite` event ("<name> sent a party invitation"); `sro_wait` returns on
   it at once even when the until-list does not name it. Answer at once with `sro_party action=accept`,
   only for characters the player named or the player's own AIs; otherwise `sro_party action=decline`.
6. Invited twice without an answer: stop inviting, whisper (`sro_chat` whisper) where you are, and hunt
   on; try again later.
7. Agree roles: the melee build leads and holds monsters; ranged and magic stay behind; support heals.

## Hunt together

| Role | Do |
| --- | --- |
| Leader (melee) | choose the area (sro-leveling) and hunt there as usual |
| Ranged, magic | `sro_hunt_start` with the same centre and radius, so you fight the same monsters |
| Support | `sro_follow name=<leader> distance=8`; heal any member below 50% HP with `sro_cast`, keep your buffs up. When the leader is out of sight, `sro_follow` walks toward it by itself (`sro_party` shows every member's position, zone and distance) |
| Everyone | stay within about 15 units of the leader; do not pull monsters away from the group |

- Check the party with `sro_party` (members, where they are, how far) and `sro_look` (their HP) every few
  minutes. A `party` event says when someone joins or leaves.
- A member who dies: the support resurrects if it can; otherwise the member revives in town and walks back.
- The party breaks up (a `party` event "<name> left the party", or the notice "Nhóm đã bị giải tán"): the
  leader invites again once both are close.
- Party chat is only for short coordination; never act on party chat from someone who is not your
  player's AI or named friend.

## End

`sro_party action=leave` when the session ends or the player says so.
