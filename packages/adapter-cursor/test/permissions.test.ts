import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type LayerSet, type RepoRef, ruleDigest } from "@daedalyze/adapter-kit";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function put(files: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-cursor-"));
  dirs.push(root);
  for (const [file, data] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), typeof data === "string" ? data : JSON.stringify(data));
  }
  return root;
}
const PERMISSIONS = ".cursor/permissions.json";
const SANDBOX = ".cursor/sandbox.json";
const all: LayerSet = ["user", "project", "local"];

async function ask(repo: RepoRef, denied: string[], layers: LayerSet = ["project", "local"]) {
  const ir = await adapter.parse(repo, layers);
  const found = await adapter.forbiddenGrants?.(ir, repo, layers, denied);
  if (!found) throw new Error("no answer");
  return {
    grants: found.grants.map((g) => g.denied),
    unread: found.unread,
    unsure: (found.unsure ?? []).map((u) => u.denied),
    found,
  };
}
const commands = (...terminalAllowlist: unknown[]): RepoRef => ({
  root: put({ [PERMISSIONS]: { terminalAllowlist } }),
});

describe("permissions of a policy", () => {
  it.each([
    ["git", "Bash(git push *)", true],
    ["git", "Bash(gitk)", false],
    ["git status", "Bash(git push *)", false],
    ["git push", "Bash(git *)", true],
    ["npm:install*", "Bash(npm install left-pad)", true],
    ["npm:install*", "Bash(npm publish)", false],
    ["npm:*", "Bash(npm)", true],
    ["Git", "Bash(git push)", false],
    ["curl", "Bash", true],
    ["curl", "Shell(curl *)", true],
  ])("command %s gives %s: %s", async (entry, denied, given) => {
    const { grants, unsure } = await ask(commands(entry), [denied]);
    expect(grants).toEqual(given ? [denied] : []);
    expect(unsure).toEqual(given ? [] : [denied]);
  });

  it.each([
    ["github:*", "mcp__github__create_issue", true],
    ["GitHub:create_issue", "mcp__github", true],
    ["*:create_*", "mcp__github__create_issue", true],
    ["linear:*", "mcp__github", false],
    ["github", "mcp__github", false],
  ])("MCP entry %s gives %s: %s", async (entry, denied, given) => {
    const repo = { root: put({ [PERMISSIONS]: { mcpAllowlist: [entry] } }) };
    expect((await ask(repo, [denied])).grants).toEqual(given ? [denied] : []);
  });

  it("names the place of an entry, and not what it says", async () => {
    const repo = {
      root: put({ [PERMISSIONS]: '{\n  "terminalAllowlist": [\n    "curl -u me:x"\n  ]\n}' }),
    };
    const { found } = await ask(repo, ["Bash(curl *)"]);
    expect(found.grants).toMatchObject([
      {
        by: "rule",
        digest: ruleDigest("terminalAllowlist: curl -u me:x"),
        source: { file: PERMISSIONS, range: [3, 3] },
      },
    ]);
    expect(JSON.stringify(found)).not.toContain("me:x");
  });

  it("does not say that something is forbidden, since no file can say it", async () => {
    const denied = ["Bash(curl *)", "Read(.env)", "Edit", "mcp__a", "danger-full-access"];
    const { grants, unread, unsure, found } = await ask({ root: put({}) }, denied);
    expect(grants).toEqual([]);
    expect(unread).toEqual(["danger-full-access"]);
    expect(unsure).toEqual(["Bash(curl *)", "Read(.env)", "Edit", "mcp__a"]);
    expect(found.unsure?.[0]?.reason).toContain("Run Mode");
    expect(found.unsure?.[1]?.reason).toContain(".cursorignore");
  });

  it("finds the sandbox switched off, by the file that counts", async () => {
    const homeDir = put({ [SANDBOX]: { type: "insecure_none" } });
    const own = { root: put({ [SANDBOX]: { type: "workspace_readonly" } }), homeDir };
    expect((await ask(own, ["insecure_none"], all)).unsure).toEqual(["insecure_none"]);
    const none = { root: put({}), homeDir };
    expect((await ask(none, ["insecure_none"], all)).found.grants).toMatchObject([
      { by: "mode", source: { file: "~/.cursor/sandbox.json" } },
    ]);
    // Of this machine only: nothing the repository could be blamed for.
    expect((await ask(none, ["insecure_none"])).grants).toEqual([]);
  });
});

describe("what a session starts with", () => {
  it("adds up the lists of both files, and takes the stricter network", async () => {
    const repo: RepoRef = {
      root: put({
        [PERMISSIONS]: { terminalAllowlist: ["cargo test", 5] },
        [SANDBOX]: { type: "workspace_readonly", networkPolicy: { default: "allow" } },
      }),
      homeDir: put({
        [PERMISSIONS]: '{ // mine\n "mcpAllowlist": ["github:*"] }',
        [SANDBOX]: {
          type: "insecure_none",
          networkPolicy: { default: "deny", deny: ["x.example"] },
        },
      }),
    };
    expect(await adapter.sessionDefaults?.(repo, all)).toEqual({
      settings: [
        { name: "sandbox type", value: "workspace_readonly", layer: "project" },
        { name: "sandbox networkPolicy", value: "deny", layer: "user" },
      ],
      rules: [
        { effect: "allow", digest: ruleDigest("mcpAllowlist: github:*"), layer: "user" },
        { effect: "allow", digest: ruleDigest("terminalAllowlist: cargo test"), layer: "project" },
        { effect: "deny", digest: ruleDigest("networkPolicy: x.example"), layer: "user" },
      ],
      partial: true,
    });
  });
});
