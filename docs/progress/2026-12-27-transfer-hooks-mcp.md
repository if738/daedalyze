# 2026-12-27: transfer of hooks and MCP servers (I1)

`dz drift` compared hooks and MCP servers, but only text could be carried over.

## What changed

- `HarnessAdapter.asRun` (optional) gives a hook or an MCP server of the vendor in the words of a `create` operation, and names what does not
  fit. Claude Code, Codex and Copilot CLI have it. The parts they share are in `packages/adapter-kit/src/shared-runs.ts`.
- `transferPlan` takes the kinds `hook` and `mcpServer`. It uses the rules of D3 for all that is written: `refusedRun`, `newRuns`, the stop by
  security findings. `dz transfer` has `--insist` for that stop.
- A patch may remove a server and create one of the same name.
- `dz drift` leaves out a component in a file that is passed over, if the vendor loads one of the same name from another file.
- The Vendors screen offers **Copy to** for both kinds. The dialog needed nothing new but a sentence for a server that is replaced.

## How checked

- Tests carry a hook, a server with variables and a server with a token over in all six directions; `dz drift` then calls each pair the same.
  From Claude Code to Copilot CLI nothing is written: Copilot CLI reads these files itself.
- The conformance suite reads every hook and server it creates back through `asRun`.
- With the real CLIs, without a network and a key: `codex mcp list` (0.166.0), `claude mcp list` and `get` (2.1.358), `copilot mcp list` and
  `get` (1.0.129) show the servers that were carried over, with their variables and the token.
- Hooks were not run by the real CLIs: that needs a session.

## Decisions

- Tool names in a matcher are not translated, as in `dz new hook`. A matcher that fits none is a loss, not only a warning.
- `timeout` of a hook is named as a loss. The three vendors have such a field, but that of Copilot CLI could not be checked.
- A server of the same name is replaced as a whole. To mix two servers field by field would give one that nobody has written.
- What the source has switched off is refused. A copy would run what the user does not want.
- A header other than a bearer token is a loss, and with a literal secret the server is refused.

## Left

- Cursor and custom harnesses have no `asRun`, so their hooks and servers are refused with that reason.
- The adapter of Claude Code does not read `disableAllHooks`, so it shows hooks as running that are switched off.
