# @daedalyze/adapter-opencode

The OpenCode adapter: the instructions, skills, agents, commands, MCP servers and plugins of a repository as
OpenCode loads them, for both versions in use (`opencode-ai` 1 and `@opencode/cli` 2). It also changes them,
reads past and running sessions, and starts version 2 for scenario runs in a sandbox. Reading never executes the code of plugins.

Part of [Daedalyze](https://github.com/naruhin/daedalyze), a tool that analyses the agent harness of a
repository: instructions, rules, skills, agents, hooks and MCP servers.
For the command line, install [`@daedalyze/cli`](https://www.npmjs.com/package/@daedalyze/cli).

```sh
npm install @daedalyze/adapter-opencode   # Node 22.15 or later, ESM only
```

The API follows the version of the whole project and may change between minor versions before 1.0.

License: Apache-2.0.
