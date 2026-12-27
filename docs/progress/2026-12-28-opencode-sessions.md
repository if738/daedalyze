# OpenCode: past and running sessions (N5, steps 3 and 4)

- `traceSources`, `importTrace`, `minePrompts`: sessions of versions 1 and 2 from the database of OpenCode, with subagents, skills, MCP calls (in version 2
  also those of a script of `execute`), instructions of a directory, refused calls and compactions. Hooks are not logged, and `traceGaps` says so.
- `liveSessions`, `followTrace`: the Live screen and `dz live`. Only rows that changed are read again; a call that is taken back starts the list over.
- `TraceSource.revision`: all sessions share one file, so its size and time do not tell which one changed. The store compares the revision instead: how many
  messages and calls there are and when the last one changed.
- `TraceSource.mcpServers`: the log has `beta_toolb`, and only the config tells where the name of the server ends.
- Decision: the events come from facts kept for each row, not from a stream of lines, because OpenCode changes rows while a call goes on. The import and the
  follower share that code.
- Decision: of the database only the tables of the sessions are read, column by column. The same file holds tokens.
- Decision: a session taken over by version 2 is read from the tables of the version that wrote last.
- Decision: a running session is guessed from the time of its last change; version 2 also notes when it began to work. Neither version says which sessions are open.
- Fixtures: `scripts/opencode-sessions.ts` records two prompts with a real binary and a stand-in for the model, as rows. The tests build databases of them.
- How it was checked: the trace suite and the golden events, read by hand against the script; a follower on databases that grow row by row; and both real
  CLIs, 1.19.6 and 2.6.7, followed while they worked. What was followed equals what was imported, event by event, and one look took 21 ms at most.
- Not checked: a session with a real model and account, and a database of many gigabytes.
