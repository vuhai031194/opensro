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
- The co-pilot (`src/copilot.ts`) hands the character between the headless client and the player's window. It
  accepts only the game origin on a loopback Host and only this process's character, and trusts a window only
  after the pairing proof; the pairing code is shown only through the MCP's tools. The window's feed is data.
  It never signs in on its own while a newer login holds the character: only a window that closed hands it back.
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
