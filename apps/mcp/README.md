# Silkroad MCP (`apps/mcp`)

An MCP server that lets any MCP-capable AI model (Claude Code, Claude Desktop, ...) play OpenSRO as a real
player. Instead of a built-in auto-hunt system, players customise play by talking to their model, which writes
a playbook ("when this holds, do that") that a runtime carries out at game speed.

Local addition on the `vsro-local` branch; not part of the game client or server.

## How it works

```
AI model (any MCP client)
   |  MCP over stdio, 52 tools and 25 play skills (prompts); one process plays one character
apps/mcp (Node)
   ├─ tools-*.ts   the tools: core, act, town, plan, guide, gear, quest, travel, mall, pet, job, social, alchemy, meta
   ├─ guide.ts     knowledge from the shard's own data: hunting areas (spawn atlas), builds (gear.ts, quests.ts, teleports.ts)
   ├─ metrics.ts   session numbers sampled every 10 s (EXP/h, deaths, idle, stuck, tool calls)
   ├─ prompts.ts   the play skills (skills/) as MCP prompts and sro://skills resources
   ├─ runtime.ts   every 300 ms: rules -> goals -> potions -> follow -> hunt (patrols when nothing is in sight)
   ├─ rules.ts     the playbook engine (pure, unit tested)
   ├─ actions.ts   errands: NPCs, shops, buying/selling, repairs, supply trips
   ├─ nav.ts       walking on routes from sro-navquery; clicks of at most 22 units; steps off NPCs
   ├─ policy.ts    house rules: blocked raw commands, chat limits, character name prefix
   ├─ store.ts     per-character playbooks and the goal scoreboard
   ├─ watch.ts     a live page for the player at http://127.0.0.1:7788/
   ├─ copilot.ts   hands the character between the headless client and the player's game window
   ├─ websocket.ts the server side of the co-pilot's loopback WebSocket (RFC 6455, text only)
   ├─ names.ts     English/Vietnamese display names (tcvn3.ts), NPC directory, EXP and SP tables
   └─ client.ts    the client simulation of apps/client-next, unchanged, hosted headless
apps/server/cmd/tools/sro-navquery   the GameWorld's own route planner and player clip, as a helper process
apps/server/cmd/tools/sro-questdump  the quests the shard really runs, dumped at build time to dist/quests.json
OpenSRO Agent (HTTP /api) + GameWorld (WebSocket): unchanged
```

The MCP never decodes packets itself. It bundles `apps/client-next/src/engine/runtime/simulation` (transport,
native packet decoding, entities, inventory, combat, quests, about 120 gameplay commands) through the client's
`@/` alias and plays the part of the page. The AI therefore plays by the same rules, and sees what a player
sees.

Routes come from `sro-navquery`: it loads the same world-authority movement data a GameWorld loads, plans with
`PlanMonsterGlobalRoute` and smooths the route with the player's own click clip (`ClipMovementPathFrom`, heights
from the surface the walker stands on), so every leg is a click the server accepts.

## Build and check

```bash
pnpm --filter @sro/mcp build       # dist/sro-mcp.mjs and dist/sro-navquery(.exe); needs Go
pnpm --filter @sro/mcp typecheck
pnpm --filter @sro/mcp test        # unit tests: TCVN3, policy, rules, coordinates, co-pilot socket and handoff
```

The build asks the repository's owners where things live: the server game-data projection
(`scripts/build/world/paths.mjs`, honouring `SRO_SERVER_GAME_DATA_ROOT`) and the local world
(`scripts/local/worldRoot.mjs`), whose `mcp/` folder keeps the playbooks beside the characters they belong to.
Rebuild after the client changes its release protocol (the Agent answers 426 otherwise).

Live checks need a running stack (`pnpm local`) and a dedicated account in `SRO_ACCOUNT` / `SRO_PASSWORD`:

| Script (`tools/live/`) | What it proves |
| --- | --- |
| `smoke.mjs` | connect, status, look, inventory, skills, a walk, events |
| `combat.mjs [seconds]` | one fight, then a hunt |
| `scenario.mjs [minutes]` | playbook, goal, walk to a field, hunt, watch page, logout |
| `restock-check.mjs` | a rule sends the character to town for potions; it walks back and resumes |
| `grind.mjs [level] [minutes]` | unattended levelling, then learning and using a skill |
| `social-check.mjs`, `party-check.mjs` | two characters (`SRO_ACCOUNT_B` / `SRO_PASSWORD_B`): LAN, party, follow, chat |
| `copilot.mjs [minutes]` | the AI side of a handoff; a person signs in to the same character with "AI co-pilot" on |
| `wave1.mjs [level] [minutes]` | the wave-1 skills without a model: build, hunt guide, level-ups, a pick-up pet bought with silk at level 5 |
| `town-check.mjs` | the town services a VSRO base left empty: priced shop goods, mall silk and pets, teleports, storage, quests |

## Configuration

| Variable | Meaning | Default |
| --- | --- | --- |
| `SRO_ORIGIN` | the client edge (`/api`, `/shards`) | `http://127.0.0.1:5180` |
| `SRO_ACCOUNT`, `SRO_PASSWORD` | the AI's account; never shown to the model | the account saved at `/login` |
| `SRO_CHARACTER_KEY` | a character's control key: play that character without an account (below) | none |
| `SRO_CHARACTER`, `SRO_SERVER` | character and server | the first |
| `SRO_LANG` | `en` or `vi` (names in Vietnamese; searches still match English) | `en` |
| `SRO_MCP_DATA` | playbooks and scoreboard | the local world's `mcp/` |
| `SRO_WATCH_PORT` | live page port, `0` turns it off | `7788` |
| `SRO_AI_NAME_PREFIX` | prefix for characters the AI creates | none |
| `SRO_MCP_ALLOW_RAW` | raw command kinds to allow beyond the built-in list (comma list, or `all`) | none |
| `SRO_TLS_INSECURE` | `1` accepts a self-signed LAN certificate | off |
| `SRO_COPILOT` | `0` refuses the game window's AI co-pilot | on |
| `SRO_COPILOT_ORIGINS` | more page origins the co-pilot may connect from (comma list) | `SRO_ORIGIN` only |
| `SRO_COPILOT_RETURN_S` | seconds a closed window has before the AI signs back in | `15` |
| `SRO_MCP_DEBUG`, `SRO_MCP_NAV_DEBUG` | simulation log, per-leg walk log, on stderr | off |
| `SRO_MCP_PVP` | `0` stops the AI from attacking players (`sro_attack`) | PvP allowed (owner, 2026-11-27) |

Give the AI its own account. Signing in to that account in a browser takes the character from the AI; with
the AI co-pilot on (below) the AI plays on in that window instead.

To play on someone's LAN host, point `SRO_ORIGIN` at it (e.g. `https://192.168.0.2:5181`). Its certificate is
self-signed: prefer `NODE_EXTRA_CA_CERTS=<certificate file>`; `SRO_TLS_INSECURE=1` turns certificate checks off for
the whole MCP process and is for trusted networks only.

For a party of AIs, register one MCP server per account (each with its own `SRO_WATCH_PORT`), then use `sro_party`
and `sro_follow`. Forming a party needs level 5 (the game's rule).

## Character keys

Port-only: the server has them when it runs with `SRO_CHARACTER_KEYS=1`. The character's owner opens
**Character keys** on the character list and creates:

- a **control key** (`SROC-...`) for the AI. Register the MCP with `SRO_CHARACTER_KEY` set to it; no account or
  password is involved, and the AI can do nothing outside that character. The owner can forbid it silk.
- a **view code** (`SROV-...`) for people who may watch. On the title screen, **Watch with a code**. Viewers
  see the world, the character, the bag and the AI's status line, and nothing they do reaches the game.
  Private chat and letters are hidden unless the owner shows them.

**Show** brings an issued key up again for the owner: the server matches keys by their hash and keeps each text only
sealed, under a key in its own file (`character-keys.seal`) beside the database. A key issued before that has no copy
and can only be replaced. The view code's row says how many are watching; **Refresh** reads it again. **Replace** or
**Revoke** ends a key's sessions at once.

The owner may sign in with their own password while the AI plays: they join it instead of replacing it, use
every panel, and move only after **Take the controls** (the AI waits until **Let the AI play**). A password
logout leaves the key sessions playing; a blocked account loses them. The AI co-pilot below is not used with a
control key.

## Watching the AI in the real game (AI co-pilot)

The AI plays headless; the person watches it in the real game window:

1. In the browser, open Experimental settings (Game tab, "AI" section) and turn on **AI co-pilot**. It is
   port-only and off by default.
2. Sign in to the account and the character the AI is playing. The server replaces the AI's session with the
   browser's (one session per character); the AI notices and waits.
3. The first time, the badge at the top asks for the **pairing code**. Ask the AI (`sro_copilot`; `sro_connect`
   also prints it) and paste it there; the browser keeps it for that character.
4. The window finds the MCP on this computer (`ws://127.0.0.1:7788/copilot`, then the next nine ports, so a party
   of AIs works). Both sides prove they hold the code, and only then does the window send its world. The AI
   plays on in that window: the person sees the real game, and the badge says what the AI is doing.
5. **Take control** pauses the AI (its commands are refused in the window and in the MCP) so the person plays;
   **Let AI play** hands the controls back, and the interrupted hunt resumes, walking back to its area first.
6. Closing the window hands the character back: after `SRO_COPILOT_RETURN_S` the AI signs in headless again and
   carries on. Turning the row off instead keeps the character with the person; `sro_connect` takes it back.

Only the game's own origin may open the socket (`SRO_ORIGIN`, plus its other loopback names), only on a
loopback Host, only for the character this MCP plays, and only once the AI no longer holds that character
itself. Then the pairing proof: the MCP keeps one random 128-bit code per character (`copilot/<character>.code`
in the playbook folder); on each connection it proves the code first with an HMAC-SHA-256 over both sides'
nonces, and the window proves it back. The code never crosses the socket, so a process that squats a port or
poses as the page gets neither the game state nor the controls. Every later message, both ways, is sealed with a
sequence number and an HMAC under a key of its direction derived from the code and both nonces; a message that is
changed, inserted, replayed or reordered closes the link. The window leaves the skill catalogue out of what it
sends (megabytes of reference rows the MCP already holds). The code is shown only through the MCP's own
tools (not on the watch page, which any local process can read); `sro_copilot new_code=true` replaces it and
unpairs every browser.

The window rebuilds every command the AI sends from the fields its kind allows (`copilot-commands.ts`): no trades,
drops, mall, stall or GM paths, chat only on the AI's channels, and only party invitations may be accepted.
`sro_status` and the watch page say where the character is played (`Played:`).

## Using it from Claude Code

```bash
claude mcp add silkroad -e SRO_ACCOUNT=<id> -e SRO_PASSWORD=<password> -e SRO_LANG=vi \
  -- node <checkout>/apps/mcp/dist/sro-mcp.mjs
```

Then, for example: "Enter the game, hunt Mangyang outside Jangan's west gate up to level 5. Drink a potion below
40% HP; when fewer than 3 potions are left, buy 20 Vigor Recovery Herbs at the Herbalist and come back. Tell me if
a player comes close."

Without `SRO_ACCOUNT` / `SRO_PASSWORD`, `sro_connect` answers with a link to the watch page's `/login` form
(`src/login.ts`): the player types the game account on their own computer, `src/account.ts` keeps it in
`account.json` in the data folder, and the model only ever sees the link. Credentials in the environment win.

## Other players' computers (the kit)

A player's computer has no checkout, Go or game data. `node tools/pack-kit.mjs --out <dir>` (after a build) packs
everything the MCP reads at run time into one `sro-ai-kit-<version>.tar.gz` plus `kit.json` (size, SHA-256):
this machine's `node.exe`, the bundle with `sro-navquery.exe`, `quests.json` and `knowledge-anchors.json`, the game
data (`textdata`, `world-authority`) under `mcp/game-data/`, and the Agent Skills. About 240 MB; Windows' own
`tar` unpacks it. When a `game-data/` folder sits beside the bundle the MCP runs in kit mode: it reads the game data
there instead of the path baked in at build time, and keeps its data folder at `<kit>/data`.

The installer that downloads the kit, registers the MCP with Claude Code (no password) and copies the skills is
served by the LAN host, outside the repository; the player runs one line from its `/ai` page.

Every kit is a versioned release. `package.json`'s `version` (`MAJOR.MINOR.PATCH`) is the one number: the build puts
it in the MCP, and the kit's version is that number plus the build minute (`0.5.0-20261130-1400`). Releasing:

1. Raise `version` (PATCH for fixes, MINOR for features) and add its section at the top of `CHANGELOG.md`, in
   player words, one short `-` line per change.
2. Build, then `node tools/pack-kit.mjs --out <dir>`. It refuses a version without its `CHANGELOG.md` section, and a
   version already published in `<dir>` (`--same-version` repacks one on purpose).

The section's lines go into `kit.json` (`notes`, with the recent `history`) and into the kit (`CHANGELOG.md`,
`RELEASE.json`): the `/ai` page lists them, the update window and the model's update notice say what is new, and the
first session on a newly installed version tells the player once what it changed.

An installed kit keeps itself current (`src/update.ts`). It reads the host's `/ai/kit.json` at start and every 15
minutes; when a newer kit is published, a window on the player's desktop offers "update now" or "later", and
`sro_connect` and `sro_status` tell the model. Updating downloads the host's installer and runs it in a visible
console; the new version starts when Claude Code is next opened. `sro_update` asks for the same from chat, and for
automatic updates (off until then): the player confirms either one in the window, which the model cannot answer.
`sro_update` turns automatic updates off by itself. With `SRO_TLS_INSECURE=1` the player is asked every time, because
the installer is code from a host whose certificate nobody verified; over plain HTTP from another computer nothing
is installed. A repository build never checks.

## Tools

| Group | Tools |
| --- | --- |
| Session | `sro_connect`, `sro_disconnect` (waits for the logout countdown), `sro_copilot` (pairing code for the game window) |
| Looking | `sro_status`, `sro_look`, `sro_inventory`, `sro_skills`, `sro_quests`, `sro_places`, `sro_wait` |
| Acting | `sro_move`, `sro_attack`, `sro_cast`, `sro_pickup`, `sro_use_item`, `sro_revive` |
| Growing | `sro_train` (masteries, skills, next unlocks), `sro_raise_stat` |
| Town | `sro_npc`, `sro_npc_talk`, `sro_shop_open`, `sro_shop_buy`, `sro_shop_sell`, `sro_npc_close`, `sro_repair`, `sro_restock` |
| Plans | `sro_hunt_start` (level/rank limits, buffs, no contested monsters, `resume`), `sro_hunt_stop`, `sro_autopotion` |
| Playbook | `sro_rules`, `sro_rules_set` |
| Goals | `sro_goal` (stopwatch and scoreboard) |
| Social | `sro_chat` (rate limited), `sro_party`, `sro_follow` |
| Raw | `sro_command`: allowlisted client gameplay commands (pet control, quick slots, quest rewards, ...) |
| Knowledge | `sro_guide` (topics hunt, build, skills, gear, quest), `sro_build` (show/set/apply a build plan) |
| Gear, quests | `sro_equip`, `sro_quest` (list/accept/turn_in/abandon), `sro_alchemy` (only with `player_asked=true`) |
| Travel, storage | `sro_teleport` (list/go), `sro_storage` (list/deposit/withdraw/gold) |
| Mall, pet | `sro_mall` (list/pets/buy/balance; enhancement goods only when the player asked), `sro_pet` (summon/pickup/renew) |
| Jobs, social | `sro_job` (join/suit/leave), `sro_trade` (cart/buy/sell), `sro_guild` (accept only the player's guild), `sro_event` |
| Review | `sro_session_report`, `sro_notes`, `sro_coach` (a tip in the player's badge while they have the controls) |

## Play skills

`skills/<name>/SKILL.md` (plus `roles/<build>.md` modules) is the one source of the AI's play skills: when to
use them, the decision rules, the steps. The build lints them (every tool they name is registered, every skill
they mention exists, every benchmark file exists), bundles them as MCP prompts and `sro://skills/...` resources
for any MCP client, and writes Agent Skill folders for Claude to `dist/skills`
(`node tools/build-skills.mjs --install <project>/.claude/skills` copies them into a project).

| Wave | Skills |
| --- | --- |
| 1 (P0) | sro-play, sro-playbook, sro-recovery, sro-leveling, sro-build (bicheon, pacheon, force), sro-town-trip, sro-pet |
| 2 (P1) | sro-review, sro-combat, sro-gear, sro-quest, sro-mall, sro-inventory, sro-travel, sro-social, sro-threat |
| 3 (P2) | sro-alchemy, sro-budget, sro-party, sro-trader, sro-elite |
| 4 (P3) | sro-coach, sro-guild, sro-hunter, sro-thief, sro-endgame |

`tools/live/wave1.mjs` plays the first wave end to end without a model; `tools/live/bench-session.mjs "<scenario>"`
lets Claude Code play a scenario with the skills and prints the session numbers to compare changes by.

### Playbook vocabulary

Conditions (all must hold): `hp_below`, `hp_above`, `mp_below` (percent); `hp_potions_below`, `mp_potions_below`,
`item_below {name,count}`, `free_slots_below`; `level_at_least`, `gold_at_least`; `players_within`,
`strong_within` (units); `monsters_at_least {count,radius}`; `dead`, `hunting`; `event` (an event kind such as
`death`, `revived`, `level-up`, `chat`).

Actions: `stop_hunt`, `resume_hunt`, `restock {npc,item,quantity}`, `repair {npc}`, `use_item {name}`,
`cast {skill}`, `move {x,y}`, `revive {where}`, `chat {text}`, `notify {text}`, `logout`.

Each rule fires at most once per `cooldown_s` (default 15, chat at least 60). A rule without a condition is
refused.

### House rules (client side only)

- `sro_command` takes only an allowlist of kinds that act on the character itself and its pet (`RAW_ALLOWED` in
  `src/policy.ts`); anything that could trade, give away, destroy or spend, or reach another player is refused
  unless `SRO_MCP_ALLOW_RAW` names it.
- Other players' chat reaches the model quoted, as data; the server instructions tell the model never to act on
  requests found in chat.
- The watch page answers only `127.0.0.1` / `localhost` on its own port (a DNS-rebinding page gets 403) and is
  read only.
- Chat: at least 4 s between lines, at most 120 characters, no verbatim repeat within 60 s.
- Hunts skip monsters another player is fighting, monsters more than 3 levels above the character, and giant,
  unique and elite ranks unless allowed.
- HTTP requests carry the user agent `sro-mcp (AI player; Silkroad MCP)`.
- Server-side marking or limits for AI characters are the shard owner's decision and are not implemented.

## Known limits

- Walking is as slow as a player's (about 5 units a second); long trips run in the background.
- The server shows a character only its neighbouring interest blocks (60 to 100 units); hunts patrol.
- Shops list the open page only; on the VSRO data the Blacksmith and Protector Trader shops are empty.
- Items dropped for other players are refused on pickup; the hunt skips them after two tries.
- A process killed outright can leave the character standing in the field; end sessions with `sro_disconnect`.
- The co-pilot mirrors the world from when the row was turned on: turn it on before entering the world.
- A window that logs out to the character screen counts as closed: the AI signs back in after the grace, which
  ends that title session.
- The co-pilot link is authenticated, not encrypted: a local process that relays a real handshake between the
  window and the MCP can read the game state passing through (it cannot change or add anything).
