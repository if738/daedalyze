# Cursor: writing, and permissions for the policy (I12)

- `adapter-cursor`: `write`, `instructionFile`, `ownParts`, `asRun` and hooks and MCP servers in `add`, so `dz new`, `init` with blueprints, `edit`,
  `handoff`, `transfer` both ways and the same in the UI take Cursor. `header.ts` changes the header of a rule line by line, since `globs: **/*.ts`
  is no valid YAML, reads its result again and refuses when anything else would read differently.
- `forbiddenGrants` and `sessionDefaults` from `.cursor/permissions.json` and `.cursor/sandbox.json`, of the repository and with `--user` of the home. The two
  files were on the closed list of the home and are open now; `cli-config.json` stays closed.
- Decision: `Read, Grep` as the tools of a subagent means `readonly: true`, the only limit Cursor has. Any other list is refused rather than dropped.
- Decision: the files of Cursor never settle that a permission is not given. There is no list of what is forbidden, and the Run Mode is set in the
  app. So a policy finds breaches there, and everything else is `policy/not-checked`.
- Decision: hooks at events with a meaning of their own (`beforeShellExecution`, `afterFileEdit`, ...) are not carried over to others, and matchers are not
  translated (`Bash`, `Shell`): the preview warns when one fits no tool.
- Decision: `.cursor/cli.json` is left out. It belongs to `cursor-agent`, and its page is gone from the documentation. `.cursorignore` stays a gap: whether
  it hides rules and skills is not documented.
- Outside the adapter: `transfer` names it as a loss when a rule that the model or the user asks for would load by itself elsewhere; `init` says when an
  agent that only reads comes from a file whose list of tools the vendor does not know; no warning about the matcher of an event that matches
  no tool names; `--measure-mcp` leaves out servers with `envFile` or `auth`; the write conformance knows files left out for the same text.
- How it was checked: the write conformance on the fixtures `cursor` and `basic` with both line endings, tests of the adapter, the server and the CLI, and
  the commands by hand on copies of the fixture. The rules come from the documentation of December 2026.
- Left: a comparison with a running Cursor, which needs an account, for all that is written here and for how the permission files take effect.
