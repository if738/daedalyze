import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type LayerSet, ruleDigest } from "@daedalyze/adapter-kit";
import { afterEach, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ALL = ["managed", "user", "project", "local"] as const;

/** Settings as `name=value layer`, rules as `effect digest layer`. */
async function defaults(files: Record<string, string>, layers: LayerSet = [...ALL]) {
  const dir = mkdtempSync(join(tmpdir(), "dz-defaults-"));
  temps.push(dir);
  mkdirSync(join(dir, "repo"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  const repo = {
    root: join(dir, "repo"),
    homeDir: join(dir, "home"),
    managedDirs: { codex: join(dir, "managed") },
  };
  const found = await adapter.sessionDefaults?.(repo, layers);
  if (!found) throw new Error("no answer");
  return {
    settings: found.settings.map((s) => `${s.name}=${s.value} ${s.layer}`),
    rules: found.rules.map((r) => `${r.effect} ${r.digest} ${r.layer}`),
    partial: found.partial,
  };
}

const USER = "home/.codex/config.toml";
const PROJECT = "repo/.codex/config.toml";
const RULES = "repo/.codex/rules/team.rules";

it("takes each setting from the strongest config that has it", async () => {
  const user = 'model = "gpt-5.2"\napproval_policy = "on-request"\n';
  expect((await defaults({ [USER]: user })).settings).toEqual([
    "model=gpt-5.2 user",
    "approval_policy=on-request user",
  ]);
  const project = 'model = "gpt-5.2-codex"\nsandbox_mode = "workspace-write"\n';
  expect((await defaults({ [USER]: user, [PROJECT]: project })).settings).toEqual([
    "model=gpt-5.2-codex project",
    "sandbox_mode=workspace-write project",
    "approval_policy=on-request user",
  ]);
  expect((await defaults({ [USER]: user }, ["project", "local"])).settings).toEqual([]);
});

it("names a sandbox once, and a policy in parts without them", async () => {
  const profile = 'default_permissions = ":workspace"\n';
  expect((await defaults({ [USER]: profile })).settings).toEqual([
    "default_permissions=:workspace user",
  ]);
  const both = `sandbox_mode = "read-only"\n${profile}`;
  expect((await defaults({ [USER]: both })).settings).toEqual(["sandbox_mode=read-only user"]);
  const parts = "[approval_policy.granular]\nrules = true\n";
  expect((await defaults({ [USER]: parts })).settings).toEqual(["approval_policy=granular user"]);
});

it("has the command rules as digests, and says when a file of them cannot be read", async () => {
  const rule = (word: string, decision: string) =>
    `prefix_rule(pattern = ["${word}"], decision = "${decision}")\n`;
  const text = rule("ls", "allow") + rule("curl", "prompt") + rule("rm", "forbidden");
  const { rules, partial } = await defaults({ [RULES]: text });
  expect(rules.map((r) => r.replace(/sha256:[0-9a-f]{16}/, "#"))).toEqual([
    "allow # project",
    "ask # project",
    "deny # project",
  ]);
  expect(new Set(rules).size).toBe(3);
  expect(partial).toBeUndefined();
  expect((await defaults({ [RULES]: "prefix_rule(pattern = names())\n" })).partial).toBe(true);
});
