// biome-ignore-all lint/suspicious/noTemplateCurlyInString: variables as Cursor and others write them
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyFileEdits, type IRPatchOp } from "@daedalyze/adapter-kit";
import { writeConformanceSuite } from "@daedalyze/adapter-kit/conformance";
import { afterEach, describe, expect, it } from "vitest";
import { editHeader } from "../src/header.ts";
import { adapter } from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const all = (kinds: string[], ops: string[]) =>
  kinds.flatMap((kind) => ops.map((op) => `${kind}:${op}`));

writeConformanceSuite(adapter, {
  fixture: join(fixtures, "cursor"),
  keys: { paths: ["globs", "alwaysApply", "paths"], tools: ["readonly"] },
  writes: [
    ...all(["instruction", "rule", "skill", "agent", "command"], ["setText", "remove"]),
    ...all(["skill", "agent", "command"], ["description", "create"]),
    "agent:model",
    "agent:tools",
    "instruction:description",
    "instruction:paths",
    "skill:paths",
    "hook:remove",
    "mcpServer:remove",
    "rule:create",
    "hook:create",
    "mcpServer:create",
  ],
});
// Files of Claude Code, which Cursor reads as well.
writeConformanceSuite(adapter, {
  fixture: join(fixtures, "basic"),
  keys: { paths: ["globs", "alwaysApply", "paths"], tools: ["readonly"] },
  writes: ["command:setText", "command:remove", "hook:remove"],
});

const copies: string[] = [];
afterEach(() => {
  for (const dir of copies.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-write-"));
  copies.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}
const nodes = async (root: string, launchDir?: string) =>
  (await adapter.parse({ root, ...(launchDir ? { launchDir } : {}) })).nodes;
const find = async (root: string, name: string) =>
  (await nodes(root)).find((n) => n.name === name) ?? expect.fail(`no ${name}`);
async function writeAt(root: string, launchDir: string, ops: IRPatchOp[]): Promise<string> {
  const ref = { root, launchDir };
  const result = await adapter.write?.(await adapter.parse(ref), { ops }, ref);
  if (!result) throw new Error("no write");
  if ("refused" in result) return result.refused.map((r) => r.reason).join("; ");
  await applyFileEdits(root, result.edits);
  return "written";
}
const write = (root: string, ...ops: IRPatchOp[]) => writeAt(root, "", ops);
const read = (root: string, file: string) => readFileSync(join(root, file), "utf8");
const json = (root: string, file: string) => JSON.parse(read(root, file));
const make = { op: "create", vendor: "cursor", layer: "project", text: "Do it." } as const;
const fields = { description: "Does it" };

describe("the header of a rule", () => {
  it("is changed line by line where YAML does not take it", () => {
    const text = "---\ndescription: Ways: all of them\nglobs: **/*.ts\n---\n- A.\n";
    expect(editHeader(text, "globs", "*.md, src/**")).toBe(
      "---\ndescription: Ways: all of them\nglobs: *.md, src/**\n---\n- A.\n",
    );
    expect(editHeader(text, "alwaysApply", false)).toBe(
      "---\ndescription: Ways: all of them\nglobs: **/*.ts\nalwaysApply: false\n---\n- A.\n",
    );
    expect(editHeader(text, "globs", null)).toBe(
      "---\ndescription: Ways: all of them\n---\n- A.\n",
    );
    expect(editHeader(text, "globs", "**/*.ts")).toBe(text);
  });

  it("takes a list out with its items, and keeps comments of others", () => {
    const text = "---\n# Ours\nglobs:\n  - a/**\n  - b/**\nalwaysApply: false # yes\n---\nX\n";
    expect(editHeader(text, "globs", "c/**")).toBe(
      "---\n# Ours\nglobs: c/**\nalwaysApply: false # yes\n---\nX\n",
    );
    expect(editHeader(text, "alwaysApply", true)).toEqual({
      cannot: "alwaysApply has a comment inside",
    });
  });

  it("quotes a description that YAML would read as something else", () => {
    expect(editHeader("", "description", "Ways: all")).toBe('---\ndescription: "Ways: all"\n---\n');
    expect(editHeader("", "description", "a\nb")).toHaveProperty("cannot");
  });

  it("refuses what it cannot read back", () => {
    expect(editHeader("---\nglobs: a\nglobs: b\n---\n", "globs", "c")).toHaveProperty("cannot");
    expect(editHeader("\uFEFF---\nglobs: a\n---\n", "globs", "c")).toHaveProperty("cannot");
  });
});

describe("Cursor write", () => {
  it("creates each kind in .cursor, and a rule by what brings it in", async () => {
    const root = repo({ "AGENTS.md": "- Be brief.\n" });
    const rule = (name: string) => `.cursor/rules/${name}.mdc`;
    expect(
      await write(
        root,
        { ...make, kind: "skill", name: "do-it", fields },
        { ...make, kind: "agent", name: "doer", fields: { ...fields, tools: ["Read", "Grep"] } },
        { ...make, kind: "command", name: "go" },
        { ...make, kind: "instruction", name: rule("all") },
        { ...make, kind: "instruction", name: rule("told"), fields },
        {
          ...make,
          kind: "instruction",
          name: rule("ui"),
          fields: { ...fields, paths: ["**/*.tsx", "src/ui/**"] },
        },
        { ...make, kind: "instruction", name: "apps/web/AGENTS.md" },
      ),
    ).toBe("written");
    expect(read(root, ".cursor/skills/do-it/SKILL.md")).toBe(
      "---\nname: do-it\ndescription: Does it\n---\n\nDo it.\n",
    );
    expect(read(root, ".cursor/agents/doer.md")).toBe(
      "---\nname: doer\ndescription: Does it\nreadonly: true\n---\n\nDo it.\n",
    );
    expect(read(root, ".cursor/commands/go.md")).toBe("Do it.\n");
    expect(read(root, rule("all"))).toBe("---\nalwaysApply: true\n---\n\nDo it.\n");
    expect(read(root, rule("told"))).toBe(
      "---\ndescription: Does it\nalwaysApply: false\n---\n\nDo it.\n",
    );
    expect(read(root, rule("ui"))).toBe(
      "---\ndescription: Does it\nglobs: **/*.tsx, src/ui/**\nalwaysApply: false\n---\n\nDo it.\n",
    );
    expect((await find(root, rule("all"))).load).toBe("always");
    expect((await find(root, rule("told"))).load).toBe("on-invoke");
    expect((await find(root, rule("ui"))).scope?.paths).toEqual(["**/*.tsx", "src/ui/**"]);
    expect((await find(root, "apps/web/AGENTS.md")).load).toBe("conditional");
  });

  it("refuses what Cursor does not read or has no words for", async () => {
    const root = repo({ "AGENTS.md": "- Be brief.\n" });
    const refused = async (op: Partial<IRPatchOp>) => write(root, { ...make, ...op } as IRPatchOp);
    expect(await refused({ kind: "agent", name: "b" })).toMatch(/needs a description/);
    expect(await refused({ kind: "instruction", name: ".cursor/rules/a.md" })).toMatch(/\.mdc/);
    expect(await refused({ kind: "instruction", name: ".claude/CLAUDE.md" })).toMatch(/AGENTS/);
    expect(
      await refused({ kind: "instruction", name: "x/AGENTS.md", fields: { paths: ["a"] } }),
    ).toMatch(/reads no header/);
    expect(
      await refused({ kind: "agent", name: "c", fields: { ...fields, tools: ["Shell"] } }),
    ).toMatch(/only readonly/);
    expect(await refused({ kind: "skill", name: "s", layer: "local", fields })).toMatch(/local/);
    expect(existsSync(join(root, ".cursor"))).toBe(false);
  });

  it("switches between paths and always, with globs and alwaysApply together", async () => {
    const file = ".cursor/rules/a.mdc";
    const root = repo({ [file]: "---\ndescription: x\nalwaysApply: true\n---\n- A.\n" });
    const { id } = await find(root, file);
    const paths = (value: string[] | null) =>
      write(root, { op: "setField", id, field: "paths", value });
    expect(await paths(["**/*.ts"])).toBe("written");
    expect(read(root, file)).toBe(
      "---\ndescription: x\nglobs: **/*.ts\nalwaysApply: false\n---\n- A.\n",
    );
    expect(await write(root, { op: "setText", id, text: "- B." })).toBe("written");
    expect(await paths(null)).toBe("written");
    expect(read(root, file)).toBe("---\ndescription: x\nalwaysApply: true\n---\n- B.\n");
  });

  it("keeps a rule of the model's choice, and one that lies in a directory there", async () => {
    const [told, nested] = [".cursor/rules/told.mdc", "apps/web/.cursor/rules/a.mdc"];
    const root = repo({
      [told]: "---\ndescription: x\n---\nA.\n",
      [nested]: "---\nglobs: src/**\n---\nA.\n",
    });
    const set = async (name: string, field: "description" | "paths", value: string[] | null) =>
      write(root, { op: "setField", id: (await find(root, name)).id, field, value });
    expect(await set(told, "description", null)).toMatch(/the model chooses/);
    expect(await set(nested, "paths", ["lib/**"])).toMatch(/always inside apps\/web/);
    expect(await set(nested, "paths", ["apps/web/lib/**"])).toBe("written");
    expect(read(root, nested)).toBe("---\nglobs: lib/**\nalwaysApply: false\n---\nA.\n");
    expect((await find(root, nested)).scope?.paths).toEqual(["apps/web/lib/**"]);
  });

  it("puts components into the folder that is opened", async () => {
    const root = repo({ "app/x.ts": "" });
    const ops: IRPatchOp[] = [
      { ...make, kind: "command", name: "go" },
      { ...make, kind: "mcpServer", name: "a", server: { command: "node" } } as IRPatchOp,
    ];
    expect(await writeAt(root, "app", ops)).toBe("written");
    expect(existsSync(join(root, "app/.cursor/commands/go.md"))).toBe(true);
    expect(existsSync(join(root, "app/.cursor/mcp.json"))).toBe(true);
    expect((await nodes(root, "app")).map((n) => n.kind)).toEqual(["command", "mcpServer"]);
  });

  it("does not take the other skills away with one that lies right in their folder", async () => {
    const skill = "---\nname: a\ndescription: x\n---\nA.\n";
    const root = repo({
      ".cursor/skills/SKILL.md": skill,
      ".cursor/skills/b/SKILL.md": skill,
    });
    expect(await write(root, { op: "remove", id: (await find(root, "skills")).id })).toBe(
      "written",
    );
    expect((await nodes(root)).map((n) => n.name)).toEqual(["b"]);
  });

  it("takes out the named hook, in and out of groups", async () => {
    const hooks = {
      preToolUse: [
        { command: "one" },
        { matcher: "Shell", hooks: [{ command: "two" }, { command: "three" }] },
      ],
    };
    const root = repo({ ".cursor/hooks.json": JSON.stringify({ version: 1, hooks }) });
    const commands = async () =>
      (await nodes(root)).map((n) => (n.raw as { command: string }).command).sort();
    const remove = async (name: string) =>
      write(root, { op: "remove", id: (await find(root, name)).id });
    expect(await remove("preToolUse:Shell:hooks.1.0")).toBe("written");
    expect(await commands()).toEqual(["one", "three"]);
    expect(await remove("preToolUse:*:hooks.0")).toBe("written");
    expect(await commands()).toEqual(["three"]);
  });
});

describe("hooks and MCP servers of Cursor", () => {
  const hook = { op: "create", vendor: "cursor", layer: "project", kind: "hook" } as const;
  const server = { ...hook, kind: "mcpServer" } as const;

  it("adds hooks under Cursor's names of the events, with the version it requires", async () => {
    const root = repo({ ".cursor/hooks.json": '{\n  // Ours\n  "hooks": {}\n}\n' });
    const command = "node a.mjs";
    expect(
      await write(
        root,
        { ...hook, event: "pre-tool-use", matcher: "Shell", command },
        { ...hook, event: "UserPromptSubmit", command },
        { ...hook, event: "beforeShellExecution", matcher: "curl", command },
      ),
    ).toBe("written");
    const text = read(root, ".cursor/hooks.json");
    expect(text).toContain("// Ours");
    expect(JSON.parse(text.replace("// Ours", ""))).toEqual({
      version: 1,
      hooks: {
        preToolUse: [{ command, matcher: "Shell" }],
        beforeSubmitPrompt: [{ command }],
        beforeShellExecution: [{ command, matcher: "curl" }],
      },
    });
    expect(await write(root, { ...hook, event: "notification", command })).toMatch(/no event/);
    expect(await write(root, { ...hook, event: "stop", matcher: "x", command })).toMatch(
      /nothing a matcher/,
    );
  });

  it("writes variables as Cursor reads them, and gives them back as others do", async () => {
    const root = repo({ "AGENTS.md": "- Be brief.\n" });
    const local = {
      command: "npx",
      args: ["x@1.0.0", "--region=${REGION}"],
      env: { LEVEL: "all" },
      envVars: ["TOKEN"],
    };
    const remote = { url: "https://mcp.example.com/", bearerVar: "TOKEN" };
    expect(
      await write(
        root,
        { ...server, name: "local", server: local },
        { ...server, name: "remote", server: remote },
      ),
    ).toBe("written");
    expect(json(root, ".cursor/mcp.json").mcpServers).toEqual({
      local: {
        type: "stdio",
        command: "npx",
        args: ["x@1.0.0", "--region=${env:REGION}"],
        env: { TOKEN: "${env:TOKEN}", LEVEL: "all" },
      },
      remote: {
        url: "https://mcp.example.com/",
        headers: { Authorization: "Bearer ${env:TOKEN}" },
      },
    });
    for (const [name, spec] of [
      ["local", local],
      ["remote", remote],
    ] as const) {
      const node = await find(root, name);
      expect(node.kind === "mcpServer" && adapter.asRun?.(node)).toEqual({
        run: { kind: "mcpServer", name, server: spec },
        left: [],
      });
    }
    const withDefault = { command: "x", args: ["${A:-b}"] };
    expect(await write(root, { ...server, name: "c", server: withDefault })).toMatch(
      /without a default/,
    );
  });

  it("says what of a hook or a server is Cursor's alone", async () => {
    const root = repo({
      ".cursor/mcp.json": JSON.stringify({
        mcpServers: {
          here: { command: "node", args: ["${workspaceFolder}/a.mjs"] },
          more: { command: "node", envFile: ".env" },
        },
      }),
      ".cursor/hooks.json": JSON.stringify({
        version: 1,
        hooks: {
          preToolUse: [{ command: "a", matcher: "Shell", failClosed: true }],
          stop: [{ command: '"$CURSOR_PROJECT_DIR"/b', loop_limit: 2 }],
          beforeShellExecution: [{ command: "c", matcher: "curl" }],
        },
      }),
    });
    const shared = async (name: string) => {
      const node = await find(root, name);
      if (node.kind !== "hook" && node.kind !== "mcpServer") throw new Error(name);
      const run = adapter.asRun?.(node) ?? { cannot: "none" };
      return "cannot" in run ? run.cannot : run.left.map((l) => l.what);
    };
    expect(await shared("here")).toMatch(/only Cursor fills in/);
    expect(await shared("more")).toEqual(["envFile"]);
    expect(await shared("preToolUse:Shell:hooks.0")).toEqual(["failClosed"]);
    expect(await shared("stop:*:hooks.0")).toEqual(["loop_limit", "a variable CURSOR_…"]);
    expect(await shared("beforeShellExecution:curl:hooks.0")).toMatch(/something of its own/);
  });
});
