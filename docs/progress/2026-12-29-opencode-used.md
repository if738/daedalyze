# OpenCode that is used, but has no files in the repository

- Reported: a repository in which OpenCode is used, and Daedalyze did not name it. There `detect` had nothing to go by: only Markdown and commands in JavaScript.
- `packages/adapter-opencode`: `.opencode/tool(s)` counts as a setup. With the layer `user`, so does `~/.config/opencode` or `~/.opencode`; the vendor is then
  `borrowed`, since the repository itself is not set up for it, and drift and scenario runs stay as they were. The program in `~/.opencode/bin` is no setup.
- `usedBy` at the top of `.daedalyze/config.yaml` counts in a vendor that stands `apart`. It is for all vendors, and says the same on every machine.
  `sources/nothing-matched` reports a name that changes nothing.
- `workspace/used` and `dz scan` name vendors with sessions of the repository that are not counted in (`packages/server/src/used.ts`). Sessions only give this hint:
  counting a vendor in by them would make the findings differ between machines. Looking for them takes some milliseconds up to 50 here.
- `.opencode/` with only `package.json` still does not count: OpenCode puts it there by itself.
- Checked with tests on made-up databases of version 1. Not tried on the repository of the report, nor in a running IDE.
