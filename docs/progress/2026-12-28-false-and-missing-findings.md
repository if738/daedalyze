# Fixed: a harness that was not found, false findings, and results that said too little

- From a report on 0.5.0, checked with `vercel/next.js`, `openai/codex` and `wshobson/agents`.
- **`--launch`.** `detect` of Claude Code, Codex and Copilot CLI looked at the root only, so a harness below it was not found even with `--launch`. It now
  goes down to the launch directory, as in Cursor and OpenCode. When nothing is found, `scan`, `lint`, `budget` and the start screens name the
  directories that have a harness (`sources/nested-harness`, info), and `budget --vendor` does so for that vendor.
- **`triggers/duplicate-description`** compared a skill with a copy of it that is not loaded. Such copies are left out, also from
  `triggers/short-description`.
- **Plugins** that a repository offers to others are counted and said not to be analysed (`sources/unread-plugins`, info). An adapter names the file in
  `marketplace`. A plugin that a `custom` source describes is left out of the count.
- **`dz budget`** says "cut at" only when the text is longer than the limit: `cut` in the JSON; `truncate` stays the limit.
- **`dz prove`** names the effect it can miss, in the plan, the result, the Markdown and the card (`visibleEffect`). It is a formula, compared with
  `verdictOf` on random scores: an effect of the named size was found in 82 to 97 % of the tests, from 3 cases of 2 runs to 10 of 10.
- The test of `listMcpTools` took a zombie for a living process, which failed in containers without an init.
- Decision: both new findings are `info`, so the exit code of `lint` stays 0 where nothing was found. `--fail-on info` makes it 1.
- Left: reading the plugins of a marketplace as components of their own.
