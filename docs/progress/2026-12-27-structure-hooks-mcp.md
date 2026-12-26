# 2026-12-27. Hooks and MCP servers from Structure (D4, second part)

## What changed

- Structure has **Add hook** and **Add MCP server** next to **Add agent** and **Add skill**. They open the form of D3, so what will run, the
  security rules and the exact version are checked as there. The new component is selected in the graph.
- In the details of a vendor or of a kind the same buttons create for that vendor alone (`NewStart.vendors`).
- The details of a hook say `guaranteed`, those of an MCP server `up to the model`. `structure/get` has `off` for one that the settings switch off.

## How checked

- `packages/ui/test/handoff.test.tsx`.
- In headless Chrome against a real server and a temporary repository, with the keyboard alone: a hook for Claude Code and Codex, a server for
  Codex from its group, and a server without a version, which is refused.

## Left

- Saving the layout, and dragging: the next two parts.
