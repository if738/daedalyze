# OpenCode: the files of a repository are read (N5, step 1)

- New package `@daedalyze/adapter-opencode`: instructions, rules, skills, agents, commands, MCP servers, plugins and their hooks, the user and the
  managed layer, and `resolveContext`. Wired into the server, the CLI, the UI, both IDE shells, and the scripts for publishing and scanning.
- Decision: one adapter for both versions in use, `opencode-ai` 1 and `@opencode/cli` 2. They read the same files and load them differently, and no
  file says which one is used. New setting `versions: { opencode: 1 }` in `.daedalyze/config.yaml`; without it version 2.
- Decision: plugins are code, so hooks are looked up in their text by the names OpenCode knows, never run (`ext.eventsFrom: "text"`).
- `dz transfer` from OpenCode names what would be lost (`ownParts`), above all the rights and the mode of an agent, also those from a weaker file
  (`ext.mergedFields`). Without it a copy for another vendor could do more than the original, and nothing said so.
- Decision: OpenCode stands apart in a repository that has only files of other tools, like Copilot CLI and Cursor.
- `adapter-kit`: `homeVariable` takes a list and a directory below the variable (`XDG_CONFIG_HOME`); `opencode.json(c)` marks a root; the data directories of
  OpenCode are closed, since they hold credentials.
- Fixed on the way: `security/secret-in-config` took `{env:NAME}` for a literal secret; the VS Code extension checked a moved vendor directory for closed
  files by the last part of its name only.
- How it was checked: example repositories were given to the real CLIs 1.19.6 and 2.6.7 with a stand-in for the model, and the text of their requests
  compared with `resolveContext` (`packages/adapter-opencode/test/reality`, recorded by `scripts/opencode-context.ts`). All cases match. The comparison
  changed three rules: `skills.paths` of the strongest file replaces the others in version 1, a subagent hears of others there only when a
  permission rule speaks of `task`, and version 2 gives only the name of an MCP server. Golden files were read by hand.
- Not seen by a run, only in the code: plugins, the names of their hooks, and the managed layer of version 2, whose directory cannot be moved.
- Left: steps 2 to 5 of N5 (writing, past sessions, Live, headless runs); the gaps listed in `docs/ADAPTERS.md`; the first publication of the package on npm
  by hand (`docs/RELEASE.md`).
