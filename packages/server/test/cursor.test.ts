import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { applyFileEdits, type IRPatchOp } from "@daedalyze/adapter-kit";
import { lint, lintConfig, localCounter } from "@daedalyze/engine";
import { afterEach, describe, expect, it } from "vitest";
import {
  budgetReports,
  createPlan,
  HarnessService,
  handOffPlan,
  lintHarness,
  loadHarness,
  transferPlan,
} from "../src/index.ts";

const bases: string[] = [];
afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

function repoOf(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-cursor-host-"));
  bases.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}
const rule = (text: string) => `---\nalwaysApply: true\n---\n${text}\n`;

describe("Cursor", () => {
  it("tells what is in no file", async () => {
    const root = repoOf({ ".cursor/rules/a.mdc": rule("x"), "CLAUDE.md": "x\n" });
    const service = new HarnessService({ path: root, store: join(root, "dz.db") });
    try {
      const { vendors } = await service.initialize();
      expect(vendors.map((v) => [v.adapter, v.traces, v.notInFiles !== undefined])).toEqual([
        ["claude-code", true, false],
        ["cursor", false, true],
      ]);
    } finally {
      await service.close();
    }
  });

  it("works next to a harness of its own", async () => {
    const config =
      "sources:\n  - adapter: custom\n    id: team\n    root: .ai\n    usedBy: [cursor]\n    entities:\n      instruction:\n        files: ['*.md']\n";
    const root = repoOf({
      ".daedalyze/config.yaml": config,
      ".ai/style.md": "- Always use named exports.\n",
      ".cursor/rules/a.mdc": rule("Follow `.ai/style.md`."),
    });
    const harness = await loadHarness({ path: root });
    expect(harness.ir.vendors).toEqual(["cursor", "team"]);
    const [main] = await budgetReports(harness, { vendor: "cursor" }, localCounter());
    expect(main?.report.linked?.map((l) => `${l.name}: ${l.reason}`)).toEqual([
      "style: linked from .cursor/rules/a.mdc",
    ]);
  });

  it("counts its files once when a source describes them too", async () => {
    // How docs/custom-harness-examples.md told to do it before there was an adapter.
    const config =
      "sources:\n  - adapter: custom\n    id: cursor-files\n    root: .cursor\n    usedBy: [cursor]\n    entities:\n      instruction:\n        files: ['rules/**/*.mdc']\n";
    const root = repoOf({ ".daedalyze/config.yaml": config, ".cursor/rules/a.mdc": rule("x") });
    const { ir, config: read, diagnostics } = await loadHarness({ path: root });
    expect(ir.nodes.map((n) => n.id)).toEqual(["cursor:instruction:project:.cursor/rules/a.mdc"]);
    const found = lint(ir, lintConfig(read), diagnostics).map((f) => f.code);
    expect(found).toEqual(["sources/shared-files"]);
  });
});

// biome-ignore-start lint/suspicious/noTemplateCurlyInString: a variable as Cursor writes it
describe("changes for Cursor", () => {
  /** Writes a plan the way the editor of its vendor puts it. */
  async function apply(root: string, plan: object): Promise<void> {
    const { patch } = plan as { patch?: { ops: IRPatchOp[] } };
    if (!patch) throw new Error(JSON.stringify(plan));
    const { parts, apart } = await loadHarness({ path: root });
    const vendor =
      "vendor" in (patch.ops[0] ?? {}) ? (patch.ops[0] as { vendor: string }).vendor : "cursor";
    const part = [...parts, ...apart].find((p) => p.adapter.id === vendor);
    const adapter = part?.adapter;
    const ir = part?.ir ?? { schemaVersion: 1, vendors: [vendor], nodes: [], edges: [] };
    const result = await adapter?.write?.(ir as never, patch, { root });
    if (!result || "refused" in result) throw new Error(JSON.stringify(result));
    await applyFileEdits(root, result.edits);
  }
  const read = (root: string, file: string) => readFileSync(join(root, file), "utf8");
  const move = async (root: string, id: string, to: string) => {
    const plan = await transferPlan({ path: root }, { id, to });
    if ("refused" in plan) throw new Error(plan.refused);
    await apply(root, plan);
    return plan;
  };

  it("creates a component next to one of another vendor only when Cursor does not read that", async () => {
    const root = repoOf({ "CLAUDE.md": "x\n", ".cursor/rules/a.mdc": rule("x") });
    const fields = { description: "Deploys. Use when asked to." };
    const plan = await createPlan({ path: root }, { kind: "skill", name: "deploy", fields });
    expect(plan).toMatchObject({
      vendors: ["claude-code"],
      notes: [{ vendor: "cursor", text: expect.stringContaining(".claude/skills/deploy") }],
    });
  });

  it("carries a rule over with its paths, and back", async () => {
    const root = repoOf({
      "CLAUDE.md": "x\n",
      ".claude/rules/ts.md": '---\npaths:\n  - "**/*.ts"\n  - "lib/**"\n---\n- Named exports.\n',
      ".cursor/rules/a.mdc": rule("x"),
      ".cursor/rules/sql.mdc":
        "---\nglobs: **/*.sql, db/**\nalwaysApply: false\n---\n- No joins.\n",
    });
    const there = await move(root, "claude-code:instruction:project:.claude/rules/ts.md", "cursor");
    expect(there).toMatchObject({ losses: [], same: true });
    expect(read(root, ".cursor/rules/ts.mdc")).toBe(
      "---\nglobs: **/*.ts, lib/**\nalwaysApply: false\n---\n\n- Named exports.\n",
    );
    const back = await move(
      root,
      "cursor:instruction:project:.cursor/rules/sql.mdc",
      "claude-code",
    );
    expect(back).toMatchObject({ losses: [], same: true });
    expect(read(root, ".claude/rules/sql.md")).toContain("db/**");
  });

  it("says that a rule of the model's choice loads by itself elsewhere", async () => {
    const root = repoOf({
      ".codex/config.toml": "",
      ".cursor/rules/told.mdc": "---\ndescription: How to migrate\n---\n- Write a down step.\n",
    });
    const plan = await transferPlan(
      { path: root },
      { id: "cursor:instruction:project:.cursor/rules/told.mdc", to: "codex" },
    );
    if ("refused" in plan) throw new Error(plan.refused);
    expect(plan.losses.map((l) => l.what)).toEqual(["loading", "description"]);
  });

  it("carries hooks and servers over, in the words of each", async () => {
    const root = repoOf({
      ".codex/hooks.json": JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node x.mjs" }] }],
        },
      }),
      "x.mjs": "",
      ".cursor/mcp.json": JSON.stringify({
        mcpServers: {
          docs: { url: "https://x.example/", headers: { Authorization: "Bearer ${env:TOKEN}" } },
        },
      }),
    });
    const { ir } = await loadHarness({ path: root });
    const id = ir.nodes.find((n) => n.vendor === "codex" && n.kind === "hook")?.id ?? "";
    const hook = await move(root, id, "cursor");
    // Cursor calls its shell otherwise, so the matcher has to be changed by hand.
    expect(hook.losses.map((l) => l.what)).toEqual(["matcher"]);
    expect(JSON.parse(read(root, ".cursor/hooks.json"))).toEqual({
      version: 1,
      hooks: { preToolUse: [{ command: "node x.mjs", matcher: "Bash" }] },
    });
    await move(root, "cursor:mcpServer:project:docs", "codex");
    expect(read(root, ".codex/config.toml")).toContain('bearer_token_env_var = "TOKEN"');
  });

  it("has a skill hand work to a subagent", async () => {
    const root = repoOf({
      ".cursor/skills/ship/SKILL.md": "---\nname: ship\ndescription: Ships it\n---\n\n1. Build.\n",
      ".cursor/agents/checker.md": "---\nname: checker\ndescription: Checks\n---\n\nCheck it.\n",
    });
    const plan = await handOffPlan(
      { path: root },
      { from: "cursor:skill:project:ship", to: "checker", task: "check the build" },
    );
    await apply(root, plan);
    expect(read(root, ".cursor/skills/ship/SKILL.md")).toMatch(/checker/);
  });

  it("finds what a policy forbids, and names what is in no file", async () => {
    const root = repoOf({
      ".cursor/rules/a.mdc": rule("x"),
      ".cursor/permissions.json": '{ "terminalAllowlist": ["curl"] }',
      ".daedalyze/config.yaml":
        'policy: { permissions: { deny: ["Bash(curl *)", "Bash(rm *)"] } }\n',
    });
    const { findings } = await lintHarness(await loadHarness({ path: root }));
    const found = findings.filter((f) => f.code.startsWith("policy/"));
    expect(found.map((f) => [f.code, f.vendor])).toEqual([
      ["policy/permission", "cursor"],
      ["policy/not-checked", "cursor"],
    ]);
  });
});
// biome-ignore-end lint/suspicious/noTemplateCurlyInString: a variable as Cursor writes it
