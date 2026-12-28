import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HarnessIR } from "@daedalyze/ir";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeDirectories } from "../src/describe.ts";
import { adapter, analyseDirectories, harnessDirectories } from "../src/index.ts";

const CONFIG = ".daedalyze/config.yaml";
let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dz-analyse-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
};
const analysed = async (...dirs: string[]) => {
  const analysis = await analyseDirectories({ root }, dirs);
  if ("cannot" in analysis) throw new Error(analysis.cannot);
  return analysis;
};
const found = async (...dirs: string[]) =>
  (await analysed(...dirs)).groups.map(({ kind, count, files }) => [kind, count, ...files]);
const leftOut = async (...dirs: string[]) =>
  (await analysed(...dirs)).leftOut.map(({ example, reason }) => `${example}: ${reason}`);

/** Kind, name and file of the components, and the edges between them. */
const summary = ({ nodes, edges }: HarnessIR) => {
  const name = (id: string) => id.slice(id.indexOf(":") + 1);
  return {
    nodes: nodes.filter((n) => n.kind !== "rule").map((n) => `${name(n.id)} ${n.source.file}`),
    edges: edges
      .filter((e) => e.type !== "contains")
      .map((e) => `${e.type} ${name(e.from)} ${name(e.to)}`)
      .sort(),
  };
};

describe("a harness in several directories", () => {
  beforeEach(() =>
    put({
      "core/agents/lead.md":
        "---\ndescription: Leads\nskills: [ship, nowhere]\nuses: [github, web]\ntools: [Bash]\n---\nx\n",
      "core/skills/ship/SKILL.md": "---\ndescription: Ships\n---\nx\n",
      "core/rules/style.md": "- Be brief.\n",
      "mcp/servers/github.conf": '{ "command": "npx", "args": ["gh@1.0.0"] }',
      "mcp/servers/web.conf": '{ "url": "https://example.com/mcp" }',
      "commands/release.js": "export default {};\n",
      "commands/release.test.js": "x",
      "commands/lib/git.js": "x",
      "src/app.ts": "x",
    }),
  );

  it("is one source, with the format and the edges worked out", async () => {
    expect(await found("core", "mcp", "commands")).toEqual([
      ["agent", 1, "core/agents/*.md"],
      ["skill", 1, "core/skills/**/SKILL.md"],
      ["command", 1, "commands/release.js"],
      ["instruction", 1, "core/rules/*.md"],
      ["mcpServer", 2, "mcp/servers/*.conf"],
    ]);
    const text = await describeDirectories({ root }, null, ["core", "mcp", "commands"], []);
    expect(text).toContain(`  - adapter: custom
    id: own
    root: .
    entities:
      agent:
        files: ["core/agents/*.md"]
        edges:
          canInvoke: skills
          canUse: uses
`);
    expect(text).toContain(`      mcpServer:
        files: ["mcp/servers/*.conf"]
        format: json
        entries: false
`);
    put({ [CONFIG]: text as string });
    const ir = summary(await adapter.parse({ root }));
    expect(ir.nodes).toHaveLength(6);
    expect(ir.edges).toEqual([
      "canInvoke agent:project:lead skill:project:ship",
      "canUse agent:project:lead mcpServer:project:github",
      "canUse agent:project:lead mcpServer:project:web",
    ]);
    expect(await adapter.diagnose?.({ root })).toEqual([]);
  });

  it("says what it leaves out", async () => {
    expect(await leftOut("commands")).toEqual(["commands/lib/git.js: code is not read"]);
  });

  it("starts at the directory that holds them all, and takes one in another once", async () => {
    put({ "tools/ai/agents/a.md": "x", "tools/mcp/a.json": '{ "url": "https://a.example" }' });
    expect((await analysed("tools/ai", "tools/mcp")).root).toBe("tools");
    expect(await analysed("tools/ai/agents", "./tools/ai/")).toEqual(await analysed("tools/ai"));
  });

  it("refuses files that a source describes already, not a root it shares", async () => {
    const one = (await describeDirectories({ root }, null, ["core", "commands"], [])) as string;
    put({ [CONFIG]: one });
    expect(await describeDirectories({ root }, one, ["mcp", "core"], [])).toEqual({
      cannot: "source own describes core/agents/lead.md already",
    });
    expect(await describeDirectories({ root }, one, ["mcp"], [])).toContain("id: mcp");
  });
});

describe("the fields of a file", () => {
  it.each([
    [
      "servers by the usual field",
      "a.json",
      '{ "mcpServers": { "x": { "command": "x" } } }',
      "mcpServer",
      undefined,
    ],
    [
      "servers by another field",
      "a.yaml",
      "servers:\n  x: { url: https://x.example }\n",
      "mcpServer",
      "servers",
    ],
    ["servers at the top", "mcp.toml", '[x]\ncommand = "x"\n', "mcpServer", "."],
    ["one server", "x.cfg", 'command = "x"\nargs = ["-y"]\n', "mcpServer", false],
    [
      "hooks by event",
      "h.json",
      '{ "hooks": { "Stop": [{ "hooks": [{ "command": "x" }] }] } }',
      "hook",
      undefined,
    ],
    ["one hook", "h.yaml", "event: Stop\ncommand: x\n", "hook", false],
    ["agents in a list", "h.yaml", "agents:\n  - name: x\n", "agent", "agents"],
    ["an agent by its directory", "agents/x.yaml", "description: x\n", "agent", undefined],
  ])("%s", async (_, file, text, kind, entries) => {
    put({ [`own/${file}`]: text });
    const { groups } = await analysed("own");
    expect(groups).toMatchObject([{ kind, count: 1 }]);
    expect(groups[0]?.entries).toBe(entries);
  });

  it("does not take the settings of other tools for a component", async () => {
    put({
      "own/agents/a.md": "x",
      "own/agents/package.json": '{ "name": "x", "description": "x" }',
      "own/docker-compose.yml": "services:\n  x: { image: x, command: x }\n",
      "own/services.yml": "servers:\n  x: { image: x, command: x }\n",
      "own/tasks.json": '{ "tasks": [{ "label": "x", "command": "x" }] }',
      "own/one.json": '{ "command": "x" }',
      "own/settings.ini": "[a]\nkey = some value\n",
      "own/logo.png": "x",
      "own/agents/{{name}}.yaml": "name: x",
    });
    expect(await found("own")).toEqual([["agent", 1, "agents/*.md"]]);
    expect((await leftOut("own")).sort()).toEqual([
      "own/agents/package.json: it belongs to another tool",
      "own/docker-compose.yml: it belongs to another tool",
      "own/logo.png: not a file with text or settings",
      "own/one.json: its fields do not say what it is",
      "own/services.yml: its fields do not say what it is",
      "own/settings.ini: it cannot be read as JSON, TOML or YAML",
    ]);
  });

  it("names files one by one where a pattern would take others too", async () => {
    put({
      "own/mcp/a.json": '{ "command": "a" }',
      "own/mcp/b.json": '{ "command": "b" }',
      "own/mcp/notes.json": '{ "text": "x" }',
    });
    expect(await found("own")).toEqual([["mcpServer", 2, "mcp/a.json", "mcp/b.json"]]);
  });

  it("leaves the files of a skill to it, and scripts to the commands they are next to", async () => {
    put({
      "own/skills/ship/SKILL.md": "x",
      "own/skills/ship/assets/agent.json": '{ "name": "x", "description": "x" }',
      "own/skills/ship/mcp.json": '{ "mcpServers": { "x": { "command": "x" } } }',
      "own/commands/go.md": "x",
      "own/commands/__init__.py": "x",
      "own/commands/helper.py": "x",
    });
    expect(await found("own")).toEqual([
      ["skill", 1, "skills/**/SKILL.md"],
      ["command", 1, "commands/*.md"],
    ]);
  });

  it("writes one pattern for the same place in several directories", async () => {
    for (const name of ["a", "b", "c"])
      put({
        [`own/${name}/agents/x-${name}.md`]: "x",
        [`own/${name}/skills/s-${name}/SKILL.md`]: "x",
        [`own/${name}/notes.md`]: "x",
      });
    const { groups } = await analysed("own");
    expect(groups.map(({ count, files, exclude }) => [count, files, exclude])).toEqual([
      [3, ["*/agents/*.md"], undefined],
      [3, ["*/skills/**/SKILL.md"], undefined],
      [3, ["**/*.md"], ["*/skills/**"]],
    ]);
  });

  it("proposes an edge only where most names lead to components", async () => {
    put({
      "own/agents/a.md": "---\nowners: [ship, ann, bob]\nskills: [ship]\n---\n",
      "own/skills/ship/SKILL.md": "x",
    });
    expect((await analysed("own")).groups[0]?.edges).toEqual({ canInvoke: "skills" });
  });
});

describe("the lines, and their corrections", () => {
  beforeEach(() =>
    put({
      "core/README.md": "x",
      "core/agents/lead.md": "---\nskills: [ship]\n---\nx",
      "core/skills/ship/SKILL.md": "x",
      "core/skills/ship/references/steps.md": "x",
      "core/personas/ann.md": "x",
      "core/personas/README.md": "x",
      "core/playbooks/deep/go.md": "x",
      "core/notes.md": "x",
      "mcp/a.conf": '{ "url": "https://a.example" }',
    }),
  );
  const dirs = ["core", "mcp"];
  /** Describes the directories with these corrections, and what is read then. */
  const corrected = async (kinds: Record<string, string>) => {
    const text = await describeDirectories({ root }, null, dirs, [], kinds);
    if (typeof text !== "string") throw new Error(text.cannot);
    put({ [CONFIG]: text });
    const { nodes, edges } = summary(await adapter.parse({ root }));
    const gaps = await adapter.diagnose?.({ root });
    rmSync(join(root, ".daedalyze"), { recursive: true });
    return {
      text,
      nodes: nodes.map((n) => n.replace("project:", "").split(" ")[0]).sort(),
      edges,
      gaps,
    };
  };
  const ALL = [
    "agent:lead",
    "document:ann",
    "document:go",
    "document:notes",
    "mcpServer:a",
    "skill:ship",
  ];

  it("shows documents by directory, while the config has one pattern for them", async () => {
    const { rows } = await analysed(...dirs);
    expect(rows.map(({ id, count, choices }) => [id, count, choices.length])).toEqual([
      ["agent:core/agents/*.md", 1, 5],
      ["skill:core/skills/**/SKILL.md", 1, 5],
      ["document:core/*.md", 1, 5],
      ["document:core/personas/**/*.md", 1, 5],
      ["document:core/playbooks/**/*.md", 1, 5],
      ["mcpServer:mcp/*.conf", 1, 1],
    ]);
    const { text, nodes } = await corrected({});
    expect(text).toContain('files: ["core/**/*.md"]');
    expect(nodes).toEqual(ALL);
  });

  it("gives a directory another kind, and everything else stays", async () => {
    const { nodes, edges, gaps } = await corrected({
      "document:core/personas/**/*.md": "agent",
      "document:core/playbooks/**/*.md": "command",
    });
    expect(nodes).toEqual([
      "agent:ann",
      "agent:lead",
      "command:go",
      "document:notes",
      "mcpServer:a",
      "skill:ship",
    ]);
    expect(edges).toEqual(["canInvoke agent:project:lead skill:project:ship"]);
    expect(gaps).toEqual([]);
  });

  it.each([
    ["agent:core/agents/*.md", "agent:lead"],
    ["skill:core/skills/**/SKILL.md", "skill:ship"],
    ["document:core/*.md", "document:notes"],
    ["document:core/personas/**/*.md", "document:ann"],
    ["mcpServer:mcp/*.conf", "mcpServer:a"],
  ])("leaves %s out, and no other line takes its files", async (id, gone) => {
    const { nodes, gaps } = await corrected({ [id]: "none" });
    expect(nodes).toEqual(ALL.filter((name) => name !== gone));
    expect(gaps).toEqual([]);
  });

  it("holds when every line is another one", async () => {
    const { nodes } = await corrected({
      "agent:core/agents/*.md": "document",
      "skill:core/skills/**/SKILL.md": "command",
      "document:core/*.md": "agent",
      "document:core/personas/**/*.md": "skill",
      "document:core/playbooks/**/*.md": "instruction",
    });
    expect(nodes).toEqual([
      "agent:notes",
      "command:SKILL",
      "document:lead",
      "instruction:go",
      "mcpServer:a",
      "skill:ann",
    ]);
  });

  it("refuses what cannot be", async () => {
    const cannot = (kinds: Record<string, string>) =>
      describeDirectories({ root }, null, dirs, [], kinds);
    expect(await cannot({ "agent:gone/*.md": "skill" })).toEqual({
      cannot: "the files have changed: there is no line agent:gone/*.md any more",
    });
    expect(await cannot({ "mcpServer:mcp/*.conf": "agent" })).toEqual({
      cannot: "mcp/*.conf cannot be read as agent",
    });
    const { rows } = await analysed(...dirs);
    expect(await cannot(Object.fromEntries(rows.map(({ id }) => [id, "none"])))).toEqual({
      cannot: "nothing is left to describe",
    });
  });
});

describe("the directories to choose from", () => {
  it("are those with parts of a harness, and the others at the top", async () => {
    put({
      "core/skills/ship/SKILL.md": "x",
      "mcp/servers/a.conf": "{}",
      "commands/go.js": "x",
      "tools/ai/agents/a.md": "x",
      "agents/planner.py": "x",
      "src/agents/a.md": "x",
      "apps/web/.ai/rules/a.md": "x",
      "docs/guide.md": "x",
      "tests/core/skills/a.md": "x",
      ".claude/skills/a/SKILL.md": "x",
      "README.md": "x",
    });
    expect(await harnessDirectories({ root })).toEqual({
      likely: [
        { dir: "apps/web/.ai", holds: ["rules"] },
        { dir: "commands", holds: ["commands"] },
        { dir: "core", holds: ["skills"] },
        { dir: "mcp", holds: ["mcp"] },
        { dir: "tools/ai", holds: ["agents"] },
      ],
      others: ["agents", "apps", "docs", "src", "tests", "tools"],
    });
    put({ [CONFIG]: (await describeDirectories({ root }, null, ["core"], [])) as string });
    expect((await harnessDirectories({ root })).likely.map(({ dir }) => dir)).not.toContain("core");
  });
});

/** The directories of layouts whose configs were written by hand: the same components have to be found. */
describe("the layouts of the fixtures", () => {
  const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
  it.each([
    ["custom-examples/neutral-directory", [".ai"]],
    ["custom-examples/generated-copies", [".ai"]],
    ["custom-examples/printed-by-a-hook", [".ai"]],
    ["custom-examples/one-file", [".team"]],
    ["custom-examples/separate-directories", ["core", "mcp"]],
    ["custom-examples/tool-without-an-adapter", [".windsurf"]],
    ["custom-data", [".team"]],
  ])("%s", async (name, dirs) => {
    cpSync(join(fixtures, name, "repo"), root, { recursive: true });
    const byHand = summary(await adapter.parse({ root }));
    rmSync(join(root, ".daedalyze"), { recursive: true });
    const text = await describeDirectories({ root }, null, dirs, []);
    if (typeof text !== "string") throw new Error(text.cannot);
    put({ [CONFIG]: text });
    expect(existsSync(join(root, CONFIG))).toBe(true);
    expect(summary(await adapter.parse({ root })).nodes.sort()).toEqual(byHand.nodes.sort());
    expect(summary(await adapter.parse({ root })).edges).toEqual(byHand.edges);
  });
});
