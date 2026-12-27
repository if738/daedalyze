import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lint, lintConfig, localCounter } from "@daedalyze/engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  budgetReports,
  HarnessService,
  initPlan,
  lintHarness,
  loadHarness,
  transferPlan,
} from "../src/index.ts";

const bases: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

function repoOf(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-opencode-host-"));
  bases.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

describe("OpenCode", () => {
  it("tells what is in no file", async () => {
    const root = repoOf({
      "opencode.json": "{}",
      "AGENTS.md": "x\n",
      ".claude/settings.json": "{}",
    });
    const service = new HarnessService({ path: root, store: join(root, "dz.db") });
    try {
      const { vendors } = await service.initialize();
      expect(vendors.find((v) => v.adapter === "opencode")).toMatchObject({ traces: false });
      expect(vendors.find((v) => v.adapter === "opencode")?.notInFiles).toContain("OpenCode");
    } finally {
      await service.close();
    }
  });

  it("counts the text of an agent wherever the config keeps it", async () => {
    const prompt = "Look for bugs first. ".repeat(20);
    const agent = (text: string) => `"description": "x", "mode": "subagent", "prompt": "${text}"`;
    const root = repoOf({
      // Comments are allowed.
      "opencode.jsonc": `{ // agents\n "agent": { "a": { ${agent(prompt)} }, "b": { ${agent("{file:./b.txt}")} } } }`,
      "b.txt": prompt,
      ".opencode/agents/c.md": `---\ndescription: x\nmode: subagent\n---\n${prompt}\n`,
      ".opencode/opencode.json": '{ "agent": { "c": { "model": "a/b" } } }',
    });
    const reports = await budgetReports(
      await loadHarness({ path: root }),
      { vendor: "opencode" },
      localCounter(),
    );
    const sizes = ["a", "b", "c"].map((name) => {
      const { report } = reports.find((r) => r.report.at.agent === name) ?? {};
      return report?.lines.find((line) => line.kind === "agent" && line.part === "full")?.tokens;
    });
    expect(sizes[0]).toBeGreaterThan(50);
    expect(new Set(sizes).size).toBe(1);
  });

  it("goes by the version the config names", async () => {
    const files = {
      ".opencode/agents/a.md": "---\ndescription: Sorts new issues by their label\n---\nText\n",
    };
    const found = async (more: Record<string, string>) => {
      const { ir, config, diagnostics } = await loadHarness({
        path: repoOf({ ...files, ...more }),
      });
      return lint(ir, lintConfig(config), diagnostics).map((f) => `${f.code} ${f.level}`);
    };
    expect(await found({})).toEqual(["sources/invalid-metadata info"]);
    expect(await found({ ".daedalyze/config.yaml": "versions:\n  opencode: 1\n" })).toEqual([]);
  });

  it("follows its directory out of the home", async () => {
    const root = repoOf({ "opencode.json": "{}" });
    const home = repoOf({ ".config/opencode/AGENTS.md": "Old\n" });
    const work = repoOf({ "opencode/AGENTS.md": "- Never x\n" });
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("HOME", home);
    vi.stubEnv("OPENCODE_CONFIG_DIR", "");
    vi.stubEnv("XDG_CONFIG_HOME", work);
    const { ir } = await loadHarness({ path: root, user: true });
    expect(ir.nodes.map((n) => [n.name, n.source.file])).toEqual([
      ["~/.config/opencode/AGENTS.md", "~/.config/opencode/AGENTS.md"],
      ["Never x", "~/.config/opencode/AGENTS.md"],
    ]);
  });

  it("gets what others have, in its own words", async () => {
    const root = repoOf({
      "CLAUDE.md": "# Shop\n",
      ".claude/agents/rev.md": "---\nname: rev\ndescription: Reviews\ntools: Read\n---\nLook.\n",
      ".mcp.json": '{"mcpServers":{"db":{"command":"db","env":{"KEY":"${KEY}"}}}}',
      "opencode.json": "{}",
    });
    const to = (id: string) => transferPlan({ path: root }, { id, to: "opencode" });
    expect(await to("claude-code:agent:project:rev")).toMatchObject({
      patch: { ops: [{ op: "create", vendor: "opencode", kind: "agent", name: "rev" }] },
      losses: [{ what: "tools: Read" }],
    });
    expect(await to("claude-code:mcpServer:project:db")).toMatchObject({ losses: [], same: true });
  });

  it("gives an agent to others with its rights named as lost, but not its being a subagent", async () => {
    const root = repoOf({
      "CLAUDE.md": "# Shop\n",
      ".opencode/agents/a.md":
        "---\ndescription: x\nmode: subagent\npermission:\n  edit: deny\n---\nText\n",
    });
    const id = "opencode:agent:project:a";
    const plan = await transferPlan({ path: root }, { id, to: "claude-code" });
    expect(plan).toMatchObject({ losses: [{ what: "permission" }] });
  });

  it("does not count as used by an AGENTS.md alone, which dz init says", async () => {
    const plan = await initPlan({ path: repoOf({}) }, { vendors: ["opencode"] });
    expect(plan).toMatchObject({
      change: { ops: [{ name: "AGENTS.md" }] },
      notes: [expect.stringContaining("--vendor opencode")],
    });
    const chain = { vendors: ["opencode"], blueprint: "chain" } as const;
    expect(await initPlan({ path: repoOf({}) }, chain)).toMatchObject({
      notes: [],
      held: [expect.stringContaining("opencode: no tool to change files")],
    });
  });

  it("is held to the policy", async () => {
    const config = 'policy:\n  permissions:\n    deny: ["Bash(curl *)"]\n';
    const found = async (permission: object) => {
      const root = repoOf({
        ".daedalyze/config.yaml": config,
        "opencode.json": JSON.stringify({ permission }),
      });
      const { findings } = await lintHarness(await loadHarness({ path: root }));
      return findings.filter((f) => f.code.startsWith("policy/")).map((f) => f.code);
    };
    expect(await found({})).toEqual(["policy/permission"]);
    expect(await found({ bash: { "curl *": "deny" } })).toEqual([]);
  });
});
