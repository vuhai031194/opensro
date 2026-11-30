# AGENTS.md - Silkroad MCP

Area rules for `apps/mcp/`. The repository rules in [`../../AGENTS.md`](../../AGENTS.md), including the id
Software code style and the dprint layout, apply here too. What the app is and how to run it:
[README.md](README.md).

## Rules

- The MCP is a client of the game, never a second implementation of it. Game state comes from the client
  simulation it hosts (`src/client.ts`); actions go through the same gameplay commands the UI sends. Do not decode
  packets or call server internals from here.
- Routes come only from `apps/server/cmd/tools/sro-navquery`, which uses the server's movement authority. Do not
  add path geometry to the MCP.
- Paths are asked of their owners at build time (`tools/build.mjs`): the server game-data root and the local world
  root. Never spell a `.generated` path or read the root variables in `src/`.
- Every tool answers in words through `ok` / `fail` / `guard` (`src/context.ts`), stays under 50 s (MCP clients
  time requests out at 60 s), and moves anything longer into a runtime task with an event at its end.
- Behaviour that could annoy other players (chat, raw commands, contested monsters) goes through `src/policy.ts`
  or the hunt's filters, never around them.
- People share a character through the server's character keys, never through this process: `sro_connect`
  reads (or makes) the character's control key under the account and plays with it (`src/tools-core.ts`
  controlKeyFor), and `src/key-play.ts` sends the status line and waits while the owner holds the controls.
  The account's sign-in that read the key is dropped, never logged out: a logout ends every sign-in of the
  account, the player's browser included. The old pairing co-pilot is gone (owner, 2026-11-30).
- Pure logic (rules, policy, text decoding, coordinates) is unit tested in `test/`; game behaviour is proved with
  the live scripts in `tools/live/` against a running stack.

## Verification

```
pnpm --filter @sro/mcp typecheck
pnpm --filter @sro/mcp test
pnpm exec dprint check "apps/mcp/**/*"
```

After a change to `sro-navquery`, run the server rules for it (`gofmt`, `go vet`, golangci-lint on
`./cmd/tools/sro-navquery/...`). Report which live scripts ran; they need a running stack and test accounts.
