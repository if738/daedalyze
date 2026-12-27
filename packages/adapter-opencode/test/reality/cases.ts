/**
 * Small repositories that show what OpenCode puts into its context. What the
 * real CLIs did is in `recorded.json`, written by `scripts/opencode-context.ts`;
 * `reality.test.ts` compares the adapter with it.
 *
 * Marks in the texts: `I-…` in instructions and texts of agents. Descriptions
 * start with `D-`, which tells our skills and agents from the built-in ones.
 * Servers are told apart by the tool they offer.
 */
export interface Case {
  name: string;
  files: Record<string, string>;
  /** Files of the home directory; the repository is in `~/code/repo`. */
  home?: Record<string, string>;
  /** Files of the directory of the organization; only version 1 can be told where it is. */
  managed?: Record<string, string>;
  launch?: string;
  /** A file the model reads during the session. */
  view?: string;
  /** An agent the model starts during the session. */
  agent?: string;
  /** The versions it is for; both by default. */
  only?: 1 | 2;
}

const lines = (...all: string[]): string => `${all.join("\n")}\n`;
const front = (fields: string[], body = "Body"): string => lines("---", ...fields, "---", body);
const skill = (name: string, about: string, ...more: string[]): string =>
  front([`name: ${name}`, `description: D-${about}`, ...more]);
const agent = (mark: string, ...fields: string[]): string =>
  front([`description: D-${mark}`, ...fields], `I-${mark}`);
const json = (value: unknown): string => JSON.stringify(value, null, 2);
/** `{mcp}` offers one tool with the name it is given. */
const server = (tool: string, more: object = {}) => ({
  type: "local",
  command: ["{node}", "{mcp}", tool],
  ...more,
});

export const CASES: readonly Case[] = [
  {
    name: "instructions of the root, the launch directory and between",
    files: {
      "AGENTS.md": "I-root @docs/x.md\n",
      "CLAUDE.md": "I-root-claude\n",
      "docs/x.md": "I-imported\n",
      "a/CLAUDE.md": "I-a-claude\n",
      "a/b/AGENTS.md": "I-b\n",
      "a/b/c/AGENTS.md": "I-c\n",
      "z/AGENTS.md": "I-z\n",
    },
    launch: "a/b",
  },
  {
    name: "only CLAUDE.md",
    files: { "CLAUDE.md": "I-root\n", "a/CLAUDE.md": "I-a\n", "a/CONTEXT.md": "I-context\n" },
    launch: "a",
  },
  {
    name: "only CONTEXT.md",
    files: { "CONTEXT.md": "I-root\n", "a/CONTEXT.md": "I-a\n" },
    launch: "a",
  },
  {
    name: "files that are not read",
    files: {
      "AGENTS.md": "I-yes\n",
      "AGENTS.override.md": "I-override\n",
      "CLAUDE.local.md": "I-local\n",
      ".opencode/AGENTS.md": "I-dot\n",
      ".claude/CLAUDE.md": "I-dot-claude\n",
      ".github/copilot-instructions.md": "I-copilot\n",
      ".claude/agents/r.md": agent("claude-agent", "name: r"),
      ".claude/commands/c.md": front(["description: D-command"]),
      ".mcp.json": json({ mcpServers: { x: { command: "{node}", args: ["{mcp}", "claude"] } } }),
    },
  },
  {
    name: "an empty file",
    files: { "AGENTS.md": "\n", "CLAUDE.md": "I-claude\n" },
  },
  {
    name: "instructions of the home and above the repository",
    files: { "AGENTS.md": "I-repo\n" },
    home: {
      ".config/opencode/AGENTS.md": "I-global\n",
      ".claude/CLAUDE.md": "I-global-claude\n",
      "AGENTS.md": "I-home\n",
      "code/CLAUDE.md": "I-above\n",
    },
  },
  {
    name: "instructions of Claude Code in the home",
    files: { "AGENTS.md": "I-repo\n" },
    home: { ".claude/CLAUDE.md": "I-global-claude\n" },
  },
  {
    name: "instructions below the launch directory",
    files: {
      "AGENTS.md": "I-root\n",
      "a/AGENTS.md": "I-a\n",
      "a/CLAUDE.md": "I-a-claude\n",
      "a/b/CLAUDE.md": "I-b-claude\n",
      "a/b/c/CONTEXT.md": "I-c-context\n",
      "a/b/c/x.ts": "x\n",
    },
    view: "a/b/c/x.ts",
  },
  {
    name: "a file next to the launch directory",
    files: {
      "a/AGENTS.md": "I-a\n",
      "z/AGENTS.md": "I-z\n",
      "z/y/AGENTS.md": "I-y\n",
      "z/y/x.ts": "x\n",
    },
    launch: "a",
    view: "z/y/x.ts",
  },
  {
    name: "instructions the config names",
    files: {
      "opencode.json": json({
        instructions: ["docs/one.md", "docs/more/*.md", "~/mine.md", "missing.md", "AGENTS.md"],
      }),
      "AGENTS.md": "I-root\n",
      "docs/one.md": "I-one\n",
      "docs/more/a.md": "I-more-a\n",
      "docs/more/b.md": "I-more-b\n",
      "docs/more/deep/c.md": "I-more-c\n",
    },
    home: { "mine.md": "I-mine\n" },
  },
  {
    name: "a pattern of the config from a launch directory",
    files: {
      ".opencode/opencode.json": json({ instructions: ["rules/*.md"] }),
      "rules/root.md": "I-root\n",
      "a/rules/a.md": "I-a\n",
      "a/b/rules/b.md": "I-b\n",
      ".opencode/rules/dot.md": "I-dot\n",
    },
    launch: "a",
  },
  {
    name: "config files with comments, the closer one stronger",
    files: {
      "opencode.json": json({
        agent: { r: { description: "D-json", mode: "subagent", prompt: "I-r" } },
      }),
      "opencode.jsonc": '{\n  // a comment\n  "agent": { "r": { "description": "D-jsonc" } },\n}\n',
      "a/opencode.json": json({
        agent: { s: { description: "D-s", mode: "subagent", prompt: "I-s" } },
      }),
    },
    launch: "a",
  },
  {
    name: "skills by place",
    files: {
      ".opencode/skills/one/SKILL.md": skill("one", "one"),
      ".opencode/skill/two/SKILL.md": skill("two", "two"),
      ".opencode/skills/group/deep/SKILL.md": skill("deep", "deep"),
      ".claude/skills/claude/SKILL.md": skill("claude", "claude"),
      ".agents/skills/agents/SKILL.md": skill("agents", "agents"),
      ".agents/skill/no/SKILL.md": skill("no", "no"),
      ".github/skills/github/SKILL.md": skill("github", "github"),
      "a/.opencode/skills/near/SKILL.md": skill("near", "near"),
      "a/b/.opencode/skills/below/SKILL.md": skill("below", "below"),
    },
    home: {
      ".config/opencode/skills/global/SKILL.md": skill("global", "global"),
      ".claude/skills/home-claude/SKILL.md": skill("home-claude", "home-claude"),
      ".agents/skills/home-agents/SKILL.md": skill("home-agents", "home-agents"),
      ".opencode/skills/home-dot/SKILL.md": skill("home-dot", "home-dot"),
      "code/.opencode/skills/above/SKILL.md": skill("above", "above"),
      "code/.claude/skills/above-claude/SKILL.md": skill("above-claude", "above-claude"),
    },
    launch: "a",
  },
  {
    name: "headers of skills",
    files: {
      ".opencode/skills/other/SKILL.md": skill("named", "other"),
      ".opencode/skills/nameless/SKILL.md": front(["description: D-nameless"]),
      ".opencode/skills/silent/SKILL.md": front(["name: silent"]),
      ".opencode/skills/plain/SKILL.md": "Body\n",
      ".opencode/skills/colon/SKILL.md": front([
        "name: colon",
        "description: D-colon: with a colon",
      ]),
      ".opencode/skills/number/SKILL.md": front(["name: number", "description: 12"]),
      ".opencode/skills/flat.md": skill("flat", "flat"),
      ".opencode/skills/README.md": "About the skills.\n",
      ".opencode/skills/user/SKILL.md": skill("user", "user", "disable-model-invocation: true"),
      ".opencode/skills/meta/SKILL.md": skill(
        "meta",
        "meta",
        "metadata:",
        '  opencode/autoinvoke: "false"',
      ),
    },
  },
  {
    name: "one skill in several places",
    files: {
      ".opencode/skills/dup/SKILL.md": skill("dup", "opencode"),
      ".agents/skills/dup/SKILL.md": skill("dup", "agents"),
      ".claude/skills/dup/SKILL.md": skill("dup", "claude"),
      "a/.opencode/skills/dup/SKILL.md": skill("dup", "near"),
    },
    home: { ".config/opencode/skills/dup/SKILL.md": skill("dup", "global") },
    launch: "a",
    only: 2,
  },
  {
    name: "skills in directories the config names",
    files: {
      "opencode.json": json({ skills: { paths: ["shared", "~/mine"] } }),
      "a/opencode.json": json({ skills: ["./more"] }),
      "shared/root/SKILL.md": skill("root", "root"),
      "a/shared/near/SKILL.md": skill("near", "near"),
      "a/more/more/SKILL.md": skill("more", "more"),
    },
    home: { "mine/mine/SKILL.md": skill("mine", "mine") },
    launch: "a",
  },
  {
    name: "agents and their modes",
    files: {
      ".opencode/agents/sub.md": agent("sub", "mode: subagent"),
      ".opencode/agent/both.md": agent("both", "mode: all"),
      ".opencode/agents/prime.md": agent("prime", "mode: primary"),
      ".opencode/agents/default.md": agent("default"),
      ".opencode/agents/team/deep.md": agent("deep", "mode: subagent"),
      ".opencode/agents/named.md": agent("named", "mode: subagent", "name: other"),
      ".opencode/agents/hidden.md": agent("hidden", "mode: subagent", "hidden: true"),
      ".opencode/agents/off.md": agent("off", "mode: subagent", "disable: true"),
      ".opencode/agents/silent.md": front(["mode: subagent"], "I-silent"),
      ".opencode/modes/mode.md": agent("mode"),
    },
    agent: "sub",
  },
  {
    name: "a header of Claude Code",
    files: {
      ".opencode/agents/cc.md": agent("cc", "mode: subagent", "tools: Read, Grep"),
      ".opencode/agents/ok.md": agent("ok", "mode: subagent", "tools:", "  bash: false"),
    },
    only: 2,
  },
  {
    name: "one agent in several places",
    files: {
      "opencode.json": json({
        agent: {
          sub: { description: "D-json", mode: "subagent", prompt: "I-json" },
          text: { description: "D-text", mode: "subagent", prompt: "I-text" },
        },
      }),
      ".opencode/agents/sub.md": front(["mode: subagent"], "I-file"),
      "a/.opencode/opencode.json": json({ agent: { text: { description: "D-near" } } }),
    },
    launch: "a",
    agent: "sub",
  },
  {
    name: "an agent switched off and defined again",
    files: {
      "opencode.json": json({
        agent: { x: { disable: true }, y: { description: "D-y", mode: "subagent", prompt: "I-y" } },
      }),
      ".opencode/agents/x.md": agent("x", "mode: subagent"),
      ".opencode/opencode.json": json({ agent: { y: { disable: true } } }),
    },
  },
  {
    name: "a prompt in a file",
    files: {
      "opencode.json": json({
        agent: { r: { description: "D-r", mode: "subagent", prompt: "{file:./prompts/r.txt}" } },
      }),
      "prompts/r.txt": "I-from-file\n",
    },
    agent: "r",
  },
  {
    name: "agents under the new key",
    files: {
      "opencode.json": json({
        agents: { n: { description: "D-n", mode: "subagent", system: "I-n" } },
      }),
    },
    agent: "n",
  },
  {
    name: "a main agent of one's own",
    files: {
      "opencode.json": json({ default_agent: "lead" }),
      ".opencode/agents/lead.md": agent("lead", "mode: primary"),
    },
  },
  {
    name: "a subagent cannot be the main agent",
    files: {
      "opencode.json": json({
        agent: { build: { prompt: "I-build" }, general: { description: "D-general" } },
      }),
    },
  },
  {
    name: "what permissions take away",
    files: {
      "opencode.json": json({
        permission: {
          skill: { "*": "allow", "secret-*": "deny" },
          task: { "*": "deny", "good-*": "allow" },
        },
      }),
      ".opencode/skills/secret-a/SKILL.md": skill("secret-a", "secret"),
      ".opencode/skills/open/SKILL.md": skill("open", "open"),
      ".opencode/agents/good-one.md": agent(
        "good-one",
        "mode: subagent",
        "permission:",
        "  skill:",
        '    "*": deny',
      ),
      ".opencode/agents/bad.md": agent("bad", "mode: subagent"),
    },
    agent: "good-one",
  },
  {
    name: "permissions as a list",
    files: {
      "opencode.json": json({
        permissions: [
          { action: "skill", resource: "a*", effect: "deny" },
          { action: "skill", resource: "ab", effect: "allow" },
        ],
      }),
      ".opencode/skills/aa/SKILL.md": skill("aa", "aa"),
      ".opencode/skills/ab/SKILL.md": skill("ab", "ab"),
    },
    only: 2,
  },
  {
    name: "servers",
    files: {
      "opencode.json": json({
        mcp: {
          flat: server("one"),
          off: server("two", { enabled: false }),
          full: server("three", { codemode: false }),
        },
      }),
      ".opencode/opencode.json": json({ mcp: { servers: { table: server("four") } } }),
    },
  },
  {
    name: "one server in several files",
    files: {
      "opencode.json": json({ mcp: { x: server("far"), y: server("other"), z: server("whole") } }),
      ".opencode/opencode.json": json({
        mcp: { x: server("near"), y: { enabled: false }, z: server("whole", { enabled: false }) },
      }),
    },
  },
  {
    name: "invalid JSON",
    files: { "opencode.json": '{ "mcp": ', ".opencode/skills/one/SKILL.md": skill("one", "one") },
    only: 2,
  },
  {
    name: "a file of the organization",
    files: {
      "opencode.json": json({
        agent: { r: { description: "D-repo", mode: "subagent", prompt: "I-r" } },
      }),
    },
    managed: { "opencode.json": json({ agent: { r: { description: "D-managed" } } }) },
    only: 1,
  },
];

export const isFor = ({ only }: Case, version: 1 | 2): boolean => !only || only === version;

/** Fills in the places that differ from run to run; in JSON a path needs its slashes doubled. */
export const filled = (
  files: Record<string, string>,
  at: { node: string; mcp: string },
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(files).map(([file, text]) => [
      file,
      text
        .replaceAll("{node}", at.node.replaceAll("\\", "/"))
        .replaceAll("{mcp}", at.mcp.replaceAll("\\", "/")),
    ]),
  );

export const instructionMarks = (text: string): string[] => [
  ...new Set([...text.matchAll(/\bI-[\w-]+/g)].map(([mark]) => mark)),
];
