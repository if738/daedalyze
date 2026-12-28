# A custom harness with other extensions, and one MCP server in each file

- A user asked about a harness in several directories: prompts in `core/`, MCP servers in `mcp/servers/*.conf`, commands as `.js`.
  Several directories worked already, with one source and `root: .`. The servers were not read, whatever the files held.
- `format` in an entry of `entities` (`packages/adapter-custom/src/config.ts`) says how to read files whose extension does not. It wins over the extension.
- `entries: false` makes a file one hook or MCP server. It is not guessed from `command` or `url` at the top: the finding names the setting instead.
- `sources/nothing-matched` tells the two cases apart: an extension that says nothing, and a file without the list. A file of the first kind
  is no component; with `entries: false` it would have been a server without a command.
- With `root: .` the IDEs watch only the usual extensions, so `sourceRoots` names the directories of entries with a `format` too. No change in the shells.
- New example `separate-directories` in `docs/custom-harness-examples.md` and `fixtures/custom-examples`.
- Checked by tests on temporary repositories and by the example. The IR has the same shape, so its version stays.
- Left: INI and formats of one's own have no parser. The description in the code of a command is not read. The form **Own directory** writes
  neither setting and looks at one directory with Markdown files only.
