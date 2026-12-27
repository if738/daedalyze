import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyFileEdits, type IRPatchOp } from "@daedalyze/adapter-kit";
import { writeConformanceSuite } from "@daedalyze/adapter-kit/conformance";
import type { AgentNode, McpServerNode } from "@daedalyze/ir";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";
import { cleanUp, write as repo } from "./files.ts";

afterEach(cleanUp);

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
for (const fixture of ["opencode", "opencode-v1"])
  writeConformanceSuite(adapter, {
    fixture: join(fixtures, fixture),
    keys: { tools: ["permission"] },
    // An agent that may use fewer tools may no longer start others or load skills.
    derived: ["deniedTo", "deniedToMain"],
    writes: [
      ...["instruction", "rule", "skill", "agent", "command"].map((kind) => `${kind}:setText`),
      ...["instruction", "rule", "skill", "agent", "command", "mcpServer"].flatMap((kind) => [
        `${kind}:remove`,
        ...(kind === "instruction" ? [] : [`${kind}:create`]),
      ]),
      ...["skill", "agent", "command"].map((kind) => `${kind}:description`),
      "agent:model",
      "agent:tools",
    ],
  });

const nodes = async (root: string) => (await adapter.parse({ root })).nodes;
async function write(root: string, ...ops: IRPatchOp[]): Promise<string> {
  const result = await adapter.write?.(await adapter.parse({ root }), { ops }, { root });
  if (!result) throw new Error("no write");
  if ("refused" in result) return result.refused.map((r) => r.reason).join("; ");
  await applyFileEdits(root, result.edits);
  return "written";
}
const read = (root: string, file: string) => readFileSync(join(root, file), "utf8");
const make = { op: "create", vendor: "opencode", layer: "project" } as const;
const V1 = { ".daedalyze/config.yaml": "versions:\n  opencode: 1\n" };

describe("a new agent", () => {
  const reader = {
    ...make,
    kind: "agent",
    name: "reviewer",
    text: "Look for bugs.",
    fields: { description: "Reviews a change", tools: ["read", "grep"] },
  } as const;

  it("is one the model may start, in both versions", async () => {
    for (const files of [{}, V1]) {
      const root = repo(files);
      expect(await write(root, reader)).toBe("written");
      const [agent] = (await nodes(root)) as AgentNode[];
      expect(agent).toMatchObject({ name: "reviewer", tools: ["read", "grep"] });
      expect(agent?.ext).toMatchObject({ mode: "subagent" });
      expect(agent?.ext?.notListed).toBeUndefined();
    }
  });

  it("may use only the tools it is given", async () => {
    const root = repo({});
    await write(root, reader);
    const file = ".opencode/agents/reviewer.md";
    expect(read(root, file)).toBe(
      '---\ndescription: Reviews a change\nmode: subagent\npermission:\n  "*": deny\n  read: allow\n  grep: allow\n---\n\nLook for bugs.\n',
    );
    const id = "opencode:agent:project:reviewer";
    expect(await write(root, { op: "setField", id, field: "tools", value: ["read"] })).toBe(
      "written",
    );
    expect(read(root, file)).toContain('permission:\n  "*": deny\n  read: allow\n---');
    expect(await write(root, { op: "setField", id, field: "tools", value: null })).toBe("written");
    expect(read(root, file)).toBe(
      "---\ndescription: Reviews a change\nmode: subagent\n---\n\nLook for bugs.\n",
    );
  });

  it("needs a description and a model with its provider", async () => {
    const root = repo({});
    expect(await write(root, { ...reader, fields: {} })).toContain("needs a description");
    const fields = { description: "x", model: "opus" };
    expect(await write(root, { ...reader, fields })).toContain("with its provider");
  });
});

describe("rules somebody wrote", () => {
  it("are not replaced by a list of tools", async () => {
    const root = repo({
      ".opencode/agents/a.md": "---\npermission:\n  edit: deny\n---\nText\n",
      ".opencode/agents/b.md": "---\nsystem: x\n---\nText\n",
    });
    const set = (name: string) =>
      write(root, {
        op: "setField",
        id: `opencode:agent:project:${name}`,
        field: "tools",
        value: ["read"],
      });
    expect(await set("a")).toContain("it has rules of its own under permission");
    expect(await set("b")).toContain("in the form of version 2");
  });
});

describe("what a config defines", () => {
  const CONFIG = `{
  // The team
  "agent": {
    "a": { "description": "Old", "prompt": "Old text" }, // keep
    "b": { "description": "x", "prompt": "{file:./b.txt}" }
  },
  "command": { "c": { "template": "Do it" } }
}
`;

  it("is changed in place, with the comments kept", async () => {
    const root = repo({ "opencode.jsonc": CONFIG });
    const id = "opencode:agent:project:a";
    expect(
      await write(
        root,
        { op: "setField", id, field: "description", value: "New" },
        { op: "setText", id, text: "New text" },
        { op: "setText", id: "opencode:command:project:c", text: "Do that" },
      ),
    ).toBe("written");
    expect(read(root, "opencode.jsonc")).toBe(
      CONFIG.replace("Old", "New").replace("Old text", "New text").replace("Do it", "Do that"),
    );
    expect(await write(root, { op: "remove", id })).toBe("written");
    expect((await nodes(root)).map((n) => n.name).sort()).toEqual(["b", "c"]);
    expect(read(root, "opencode.jsonc")).toContain("// The team");
  });

  it("sends to the file that holds the text", async () => {
    const root = repo({ "opencode.jsonc": CONFIG, "b.txt": "Text" });
    expect(
      await write(root, { op: "setText", id: "opencode:agent:project:b", text: "x" }),
    ).toContain("its text is in b.txt");
  });
});

describe("a skill", () => {
  it("goes with its directory, but never with those of others", async () => {
    const skill = (name: string) => `---\nname: ${name}\ndescription: x\n---\nText\n`;
    const root = repo({
      ...V1,
      ".opencode/skills/SKILL.md": skill("top"),
      ".opencode/skills/one/SKILL.md": skill("one"),
      ".opencode/skills/one/run.sh": "x",
    });
    expect(await write(root, { op: "remove", id: "opencode:skill:project:top" })).toBe("written");
    expect(existsSync(join(root, ".opencode/skills/one/run.sh"))).toBe(true);
    expect(await write(root, { op: "remove", id: "opencode:skill:project:one" })).toBe("written");
    expect(existsSync(join(root, ".opencode/skills/one"))).toBe(false);
  });
});

describe("an MCP server", () => {
  const local = {
    ...make,
    kind: "mcpServer",
    name: "db",
    server: { command: "npx", args: ["-y", "db@1.0.0"], envVars: ["DB_TOKEN"] },
  } as const;

  it("goes into the config that is there, or a new one", async () => {
    const empty = repo({});
    expect(await write(empty, local)).toBe("written");
    expect(JSON.parse(read(empty, "opencode.json"))).toEqual({
      $schema: "https://opencode.ai/config.json",
      mcp: {
        db: {
          type: "local",
          command: ["npx", "-y", "db@1.0.0"],
          environment: { DB_TOKEN: "{env:DB_TOKEN}" },
        },
      },
    });
    const inside = repo({ ".opencode/opencode.jsonc": "{}\n" });
    await write(inside, local);
    expect(existsSync(join(inside, "opencode.json"))).toBe(false);
    expect((await nodes(inside)).map((n) => n.name)).toEqual(["db"]);
  });

  it("goes into the table of version 2 where there is one", async () => {
    const old = { type: "remote", url: "https://x.example/mcp" };
    const root = repo({ "opencode.json": { mcp: { servers: { old } } } });
    await write(root, local);
    expect(Object.keys(JSON.parse(read(root, "opencode.json")).mcp.servers)).toEqual(["old", "db"]);
  });

  it("is given to another vendor in the words they share", async () => {
    const mcp = {
      web: {
        type: "remote",
        url: "https://x.example/mcp",
        headers: { Authorization: "Bearer {env:X_TOKEN}" },
        codemode: false,
      },
      file: { type: "local", command: ["x"], environment: { KEY: "{file:~/key}" } },
    };
    const servers = (await nodes(repo({ "opencode.json": { mcp } }))) as McpServerNode[];
    const [file, web] = servers.map((node) => adapter.asRun?.(node));
    expect(web).toMatchObject({
      run: { server: { url: "https://x.example/mcp", bearerVar: "X_TOKEN" } },
      left: [{ what: "codemode" }],
    });
    expect(file).toEqual({ cannot: expect.stringContaining("{file:…}") });
  });
});

it("says why it writes no hook, no local file and nothing for paths", async () => {
  const root = repo({});
  const hook = { ...make, kind: "hook", event: "pre-tool-use", command: "x" } as const;
  expect(await write(root, hook)).toContain("code of a plugin");
  const command = { ...make, kind: "command", name: "c", text: "x" } as const;
  expect(await write(root, { ...command, layer: "local" })).toContain("no local layer");
  expect(adapter.instructionFile?.({ dir: "web", name: "x" })).toBe("web/AGENTS.md");
  expect(adapter.instructionFile?.({ dir: "", name: "x", paths: ["*.ts"] })).toHaveProperty(
    "cannot",
  );
});
