# OpenCode: writing, permissions and launch (N5, step 2)

- `write`, `instructionFile`, `asRun`, `readTools`: `dz new`, `edit`, `transfer`, `handoff`, `init` and the forms of the UI work for OpenCode. Agents,
  commands and MCP servers that a config defines are changed there, with comments kept.
- `forbiddenGrants` and `sessionDefaults`: the policy and `dz snapshot` know the permissions of OpenCode. Without a rule it allows nearly everything, so
  most forbidden permissions are a finding until a rule settles them.
- `cli`, `otherRuns`: `dz launch opencode`. Its question lists plugins, custom tools, formatters, language servers and the shell of the config.
- Decision: the tools of an agent are written as `permission: { "*": deny, <tool>: allow }`. It is the one form both versions read. Rules somebody wrote
  by hand are never replaced by it.
- Decision: a new agent gets `mode: subagent`, since version 2 offers the model no agent without it.
- Decision: hooks are refused. They are code of a plugin, and writing code is not what an edit of a harness is.
- `adapter-kit`: `setInJson` changes one value in JSON with comments; a field may be a table; the write suite takes keys that say what other components
  do to one (`derived`) and knows components defined in several files.
- Fixed on the way: deleting the only entry before a trailing comma left the comma, so the config could not be read any more. This was so for all vendors.
- `dz init` says when every file it makes for a vendor is one that others read too, so that the vendor does not count as used.
- How it was checked: the write suite on both fixtures; a skill, agents with and without a list of tools, a command and an MCP server with a variable were
  created in an empty repository and given to the real CLIs 1.19.6 and 2.6.7 with a stand-in for the model. The agent with a list was offered these tools
  only, had its model, and the server got its variable.
- Not checked with a run: a command in version 2, which `opencode run` does not take, and `dz launch opencode` with an account.
