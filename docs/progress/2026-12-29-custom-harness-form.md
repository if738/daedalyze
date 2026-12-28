# The form "Configure custom harness"

- Second step after `dz describe`. The form takes the place of **Own directory**: several directories, what is in them line by line, and corrections.
- `describe/directories` offers directories by their names alone, `describe/plan` says what is in the chosen ones. The operation `describe` takes `kinds`:
  a line of the plan to the kind its files get, or `none`.
- `packages/adapter-custom/src/rows.ts` applies the corrections. A file goes to the first kind whose patterns match it, so a line that moves could take or lose
  files of others; it asks the parser who has which file and adds an `exclude` until everybody has their own. Patterns that are left without files go.
- Documents are shown by directory, since Markdown in `personas/` may be agents; the config keeps one pattern for those that stay documents.
- Only Markdown can be another kind. What the fields of a file say, such as an MCP server, can only be left out.
- On the start screen the card comes first, with the directories by name, when some look like a harness; otherwise it is last.
- Checked with tests, and once by hand in headless Chrome against `dz serve`: from the start screen to the written config and the graph, also 420 px wide.
- Not tried in a running IDE. The demo shows the form without data.
- Left: an entry can be added, not changed; `fields` and names of commands in code are not proposed.
