import { ruleDigest } from "@daedalyze/adapter-kit";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";
import { cleanUp, write } from "./files.ts";

afterEach(cleanUp);

const LAYERS = ["managed", "user", "project", "local"] as const;
type Files = Record<string, string | object>;
const repoOf = (files: Files, home: Files = {}, managed: Files = {}) => ({
  root: write(files),
  homeDir: write(home),
  managedDirs: { opencode: write(managed) },
});

async function brief(denied: string, ...files: Parameters<typeof repoOf>): Promise<string[]> {
  const repo = repoOf(...files);
  const ir = await adapter.parse(repo, [...LAYERS]);
  const found = await adapter.forbiddenGrants?.(ir, repo, [...LAYERS], [denied]);
  if (!found) throw new Error("no answer");
  return [
    ...found.grants.map(({ by, source }) =>
      source ? `${by} ${source.file}:${source.range[0]}` : by,
    ),
    ...found.unread.map(() => "unread"),
    ...(found.unsure ?? []).map(() => "unsure"),
  ];
}
const permission = (rules: object | string) => ({ "opencode.json": { permission: rules } });

describe("a permission the policy forbids", () => {
  it("is given without a rule, since OpenCode asks for next to nothing", async () => {
    for (const denied of ["Bash(curl *)", "Read", "Edit(src/**)", "WebFetch", "mcp__db__query"])
      expect(await brief(denied, {}), denied).toEqual(["default"]);
    expect(await brief("Read(.env)", {})).toEqual([]);
    expect(await brief("Read(secrets/.env.local)", {})).toEqual([]);
    // `.env.example` is read without asking.
    expect(await brief("Read(.env.*)", {})).toEqual(["default"]);
  });

  it("is settled by a rule for all of it, whatever tool name is used", async () => {
    expect(await brief("Bash(curl *)", permission({ bash: { "curl *": "deny" } }))).toEqual([]);
    expect(await brief("Bash(curl:*)", permission({ bash: "ask" }))).toEqual([]);
    expect(await brief("Bash(curl *)", permission("ask"))).toEqual([]);
    expect(await brief("Bash(curl *)", permission({ bash: { "curl -s *": "deny" } }))).toEqual([
      "default",
    ]);
    expect(await brief("Write(src/**)", permission({ edit: "deny" }))).toEqual([]);
    expect(await brief("mcp__db__query", permission({ "db_*": "ask" }))).toEqual([]);
    const list = [{ action: "shell", resource: "curl *", effect: "deny" }];
    expect(await brief("Bash(curl *)", { "opencode.json": { permissions: list } })).toEqual([]);
  });

  it("is up to the last rule that fits", async () => {
    const given = { bash: { "curl *": "deny", "*": "allow" } };
    expect(await brief("Bash(curl *)", permission(given))).toEqual(["rule opencode.json:5"]);
    const kept = { bash: { "*": "allow", "curl *": "deny" } };
    expect(await brief("Bash(curl *)", permission(kept))).toEqual([]);
  });

  it("is given by the header of an agent as well", async () => {
    const files = {
      ...permission({ bash: { "curl *": "deny" } }),
      ".opencode/agents/a.md": "---\npermission:\n  bash: allow\n---\nText\n",
      ".opencode/agents/b.md": "---\npermission:\n  edit: deny\n---\nText\n",
    };
    expect(await brief("Bash(curl *)", files)).toEqual(["rule .opencode/agents/a.md:1"]);
  });

  it("is not settled by what only this machine has", async () => {
    const own = { ".config/opencode/opencode.json": { permission: { bash: "deny" } } };
    expect(await brief("Bash(curl *)", {}, own)).toEqual(["default"]);
    const open = { ".config/opencode/opencode.json": { permission: { bash: "allow" } } };
    expect(await brief("Bash(curl *)", {}, open)).toContain(
      "rule ~/.config/opencode/opencode.json:3",
    );
  });

  it("is up to the organization where it has a rule", async () => {
    const rule = (effect: string) => ({ "opencode.json": { permission: { bash: effect } } });
    expect(await brief("Bash(curl *)", {}, {}, rule("deny"))).toEqual([]);
    expect(await brief("Bash(curl *)", {}, {}, rule("allow"))).toEqual([]);
  });

  it("may be one nothing can be said of", async () => {
    expect(await brief("Read(~/.ssh/**)", {})).toEqual(["unsure"]);
    expect(await brief("danger-full-access", {})).toEqual(["unread"]);
    expect(await brief("Grep(secrets/**)", {})).toEqual(["unread"]);
  });
});

it("tells what a session starts with", async () => {
  const repo = repoOf(
    { "opencode.json": { model: "a/b", permission: { bash: { "git *": "allow" }, edit: "ask" } } },
    { ".config/opencode/opencode.json": { model: "c/d", default_agent: "plan" } },
  );
  expect(await adapter.sessionDefaults?.(repo, [...LAYERS])).toEqual({
    settings: [
      { name: "model", value: "a/b", layer: "project" },
      { name: "default_agent", value: "plan", layer: "user" },
    ],
    rules: [
      { effect: "allow", digest: ruleDigest("shell(git *)"), layer: "project" },
      { effect: "ask", digest: ruleDigest("edit"), layer: "project" },
    ],
  });
});

it("names what else starts with the repository", async () => {
  const repo = repoOf({
    "opencode.json": {
      shell: "./sh",
      formatter: { x: { command: ["./fmt.sh"] }, off: { command: ["y"], disabled: true } },
      lsp: { z: { command: ["z-lsp"] } },
      plugin: ["other@1.0.0"],
    },
    ".opencode/tools/deploy.ts": "x",
    ".opencode/plugins/old.ts": 'export const A = async () => ({ "tool.execute.before": f })\n',
    ".opencode/plugins/new.ts": 'ctx.shell.hook("create.before", f)\n',
  });
  const ir = await adapter.parse(repo);
  const found = await adapter.otherRuns?.(ir, repo);
  // Plugins with hooks are listed by their hooks.
  expect(found?.map((run) => run.name).sort()).toEqual([
    "formatter x",
    "lsp z",
    "plugin old",
    "plugin other",
    "shell",
    "tool deploy.ts",
  ]);
});
