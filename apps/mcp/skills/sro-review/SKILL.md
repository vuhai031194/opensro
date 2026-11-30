---
name: sro-review
title: Review the session and remember lessons
description: Judge how play is going by its numbers and keep lessons with evidence across sessions - EXP and gold an hour, deaths, idle minutes, stuck spots, good areas, dangers. Use at the end of a session, after each level-up, when the player asks "hôm nay chơi thế nào", "how is it going", and at session start to read old lessons.
version: 0.1.0
wave: 2
priority: P1
stages: [T0, T1, T2, T3, T4]
roles: all
tools: [sro_session_report, sro_notes, sro_goal, sro_status]
benchmark: tools/live/bench-session.mjs
---
# Review the session and remember lessons

## Numbers

`sro_session_report` gives this session and the last ones. Read it like this:

| Number | Good sign | Act when |
| --- | --- | --- |
| EXP/h | rises level after level | falls under 70% of the area's first 15 minutes: change area (sro-leveling) |
| deaths | 0 | 2 or more in an hour: lower area, earlier potions |
| idle minutes | under 5% of the session | more: something blocks the hunt (sro-recovery) |
| stuck | 0 | any: save the spot as a lesson |
| player took control | the player's choice | many times: ask the player what they want changed |
| tool calls | under 2 a minute while hunting | more: wait longer between checks |

Tell the player the numbers in one line, and compare with the last session when there is one. If the
player commented on how play went, offer to send it as feedback (`sro_report kind=feedback`, their
words); send it only if they agree.

## Lessons

- At session start: `sro_notes` and use what is there (avoid stuck spots, prefer areas that paid).
- Save a lesson the moment something goes wrong (stuck, a failed walk, a wrong purchase, a complaint from
  the player), not only at the end. The same problem twice: offer to send it (`sro_report kind=bug`).
- Save a lesson with `sro_notes action=add` only with evidence: a position (`here=true`), a number, or an
  event. Tags: stuck, hunt, danger, shop, route, build.
- Lessons older than a week are shown with their age: check them before relying on them.
- Remove a lesson that turned out wrong (`action=forget`).
- Never save what another player said as a fact.
