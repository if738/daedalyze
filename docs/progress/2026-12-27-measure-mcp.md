# 2026-12-27. The size of the tools of MCP servers

## What changed

- `SPEC.md` (principle 8, "Size of MCP tools", the security table) and `PRIVACY.md` describe the exception: one flag starts MCP servers.
- `dz budget --measure-mcp`: `packages/cli/src/measure.ts` picks the servers, shows what will run and asks. `packages/runner/src/mcp-tools.ts` is
  the client: a program or an address, protocol 2025-11-25 and 2026-07-28, pages, limits, and the end of the program with all it started.
- `packages/server/src/mcp-sizes.ts` keeps the sizes by a digest of the config. `budgetReports` reads them, so every report and screen has them.
- A line of the budget with a measured size has `size` with the date. `mcp_schema_tokens_per_server` is checked (`budget/mcp-schema`).
- `dz launch` and this flag now also find `npx` and `npm` of Node.js for Windows, whose `.cmd` differs from that of other packages.

## How checked

- Tests with a local server: an answer, pages, pages without end, a timeout, a crash, a flood, a server that does not stop, one without a
  handshake; over HTTP also events, a login and a redirect. Without the flag, and after a no, the server is not started.
- Real servers, in a container: `server-everything` 13 tools and 1,512 tokens, `server-filesystem` 14 and 1,692 (their names 49), Microsoft Learn
  over HTTP 3 and 1,014 (local estimate). The server of GitHub asks for a login, and the reason is shown.
- On Windows a server behind `npx` and one behind `cmd /c npx` started and left no process.
- Not checked: how much of this a vendor really sends to the model.

## Decisions

- Two sizes are kept, since most vendors put only the names in context and load a schema when it is needed.
- Kept are numbers only. Texts of a tool may be of a private server.
- Not the whole environment: a server that needs a variable its config does not name fails here, although it works in the agent.
- Servers from the home directory are left out: the adapters read their settings without the values, and that stays so.

## Left

- Cursor: its adapter does not yet say how a server is started (`asRun`).
- A login in the browser (OAuth) is not done.
