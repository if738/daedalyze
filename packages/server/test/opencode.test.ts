import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { lint, lintConfig, localCounter } from "@daedalyze/engine";
import { TraceStore } from "@daedalyze/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  borrowedText,
  budgetReports,
  HarnessService,
  importTraces,
  initPlan,
  lintHarness,
  loadHarness,
  traceState,
  transferPlan,
  usedText,
  usedVendors,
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

/** A home with `sessions` of version 1 in the directory `root`, each with one prompt. */
function homeWith(root: string, sessions: readonly string[]): { home: string; db: DatabaseSync } {
  const home = repoOf({ ".local/share/opencode/x": "" });
  const db = new DatabaseSync(join(home, ".local/share/opencode/opencode.db"));
  db.exec(`
    CREATE TABLE session (id, parent_id, directory, version, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE message (id, session_id, time_created INTEGER, time_updated INTEGER, data);
    CREATE TABLE part (id, message_id, session_id, time_created INTEGER, time_updated INTEGER, data);
  `);
  for (const [i, id] of sessions.entries()) {
    db.prepare("INSERT INTO session VALUES (?, NULL, ?, '1.19.6', ?, ?)").run(id, root, i, i);
    ask(db, id, i + 1);
  }
  return { home, db };
}

function ask(db: DatabaseSync, session: string, at: number): void {
  db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run(
    `m${at}`,
    session,
    at,
    at,
    JSON.stringify({ role: "user" }),
  );
  db.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)").run(
    `p${at}`,
    `m${at}`,
    session,
    at,
    at,
    JSON.stringify({ type: "text", text: "x" }),
  );
}

describe("OpenCode without files of its own", () => {
  const partsOf = async (options: Parameters<typeof loadHarness>[0]) =>
    (await loadHarness(options)).parts.map((part) => part.adapter.id);

  it("is named by its sessions, and still no part of the harness", async () => {
    const root = repoOf({ "AGENTS.md": "x\n" });
    const { home, db } = homeWith(root, ["a", "b"]);
    db.close();
    const harness = await loadHarness({ path: root, home });
    expect(harness.parts.map((part) => part.adapter.id)).not.toContain("opencode");
    const used = await usedVendors(harness);
    expect(used).toEqual([{ vendor: "opencode", sessions: 2, files: ["AGENTS.md"] }]);
    expect(used.map((v) => usedText(v))).toEqual([
      "opencode was used here (2 sessions). To count it in, add usedBy: [opencode] to .daedalyze/config.yaml.",
    ]);
  });

  it("loads nothing from a repository with a layout of its own", async () => {
    const root = repoOf({ "core/skills/a.md": "x\n", "commands/run.js": "" });
    const { home, db } = homeWith(root, ["a"]);
    db.close();
    const service = new HarnessService({ path: root, home, store: join(home, "dz.db") });
    try {
      expect((await service.initialize()).vendors).toEqual([]);
      const [used] = await service.usedVendors();
      expect(used).toEqual({ vendor: "opencode", sessions: 1, files: [] });
      expect(used && usedText(used, "OpenCode")).toBe(
        "OpenCode was used here (1 session), but it loads no file of this repository.",
      );
    } finally {
      await service.close();
    }
  });

  it("is counted in when the config says so, without the hint", async () => {
    const root = repoOf({
      "AGENTS.md": "x\n",
      ".daedalyze/config.yaml": "# who\nusedBy: [opencode]\n",
    });
    const { home, db } = homeWith(root, ["a"]);
    db.close();
    const harness = await loadHarness({ path: root, home });
    expect(harness.parts.find((part) => part.adapter.id === "opencode")).toMatchObject({
      borrowed: true,
      files: ["AGENTS.md"],
    });
    expect(harness.diagnostics).toEqual([]);
    expect(await usedVendors(harness)).toEqual([]);
  });

  it("is told apart from a name that changes nothing", async () => {
    const root = repoOf({
      "README.md": "x\n",
      ".daedalyze/config.yaml": "# who\nusedBy: [opencode, opncode]\n",
    });
    const { diagnostics } = await loadHarness({ path: root });
    expect(diagnostics.map(({ message, source }) => [message, source.range[0]])).toEqual([
      ["usedBy names opencode, which loads no file of this repository", 2],
      [expect.stringMatching(/^usedBy names opncode, which is not one of .*opencode/), 2],
    ]);
  });

  it("counts with --user when the person has set it up for all repositories", async () => {
    const root = repoOf({ "AGENTS.md": "x\n" });
    const home = repoOf({ ".config/opencode/opencode.json": "{}" });
    expect(await partsOf({ path: root, home })).not.toContain("opencode");
    expect(await partsOf({ path: root, home, user: true })).toContain("opencode");
    const { parts } = await loadHarness({ path: root, home, user: true });
    expect(borrowedText(parts.find((p) => p.adapter.id === "opencode")?.files ?? [])).toBe(
      "set up in ~/.config/opencode/opencode.json; reads AGENTS.md of another vendor",
    );
  });
});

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
      expect(vendors.find((v) => v.adapter === "opencode")).toMatchObject({ traces: true });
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

  it("reads a session again when it changed, though all share one file", async () => {
    const root = repoOf({ "opencode.json": "{}" });
    const { home, db } = homeWith(root, ["a", "b"]);
    const store = await TraceStore.open(join(home, "store.db"));
    try {
      const run = async () => {
        const [state] = (await traceState(root, store, { home })).filter(
          (s) => s.vendor === "opencode",
        );
        const { imported, unchanged, failed } = await importTraces(root, store, { home });
        return [state?.pending, imported, unchanged, failed.length];
      };
      expect(await run()).toEqual([2, 2, 0, 0]);
      expect(await run()).toEqual([0, 0, 2, 0]);
      ask(db, "b", 9);
      expect(await run()).toEqual([1, 1, 1, 0]);
    } finally {
      store.close();
      db.close();
    }
  });
});
