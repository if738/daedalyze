# `dz describe`: the entry for a harness in several directories

- First of two steps to a form that sets up a harness of one's own. **Own directory** took one directory and Markdown only: of `core/`, `mcp/` and
  `commands/` it described the first and refused the others.
- `packages/adapter-custom/src/analyse.ts` works out what the files are: by the names of the directories, and by the fields of data files. The numbers it
  reports come from the parser that reads the harness later, not from the guess.
- The operation `describe` of a patch takes `dirs` instead of `dir`; they become one source, so that edges between them resolve. The form uses the same
  code with one directory.
- What is left out is said with the reason. Settings of other tools (`package.json`, Compose files), code, and files next to a `SKILL.md` are never components.
- Checked by round trips: seven layouts of the fixtures, described without their config, give the same components and edges as the configs written by hand.
- Tried on five public repositories (awesome-copilot, wshobson/agents, SuperClaude, BMAD-METHOD, spec-kit), read only. This found three mistakes the fixtures
  did not: assets of skills taken for skills, `__init__.py` for a command, and a pattern for each of 80 plugins, now one (`*/agents/*.md`).
- A refusal is about files another source reads already, no longer about the same root: two sources may both start at the root of the repository.
- Left: the form with several directories and a table to correct the kinds; hooks that name their command `bash`, as those of Copilot CLI; `fields`, such as
  `role` for the description, are not proposed; an entry can be added, not changed.
