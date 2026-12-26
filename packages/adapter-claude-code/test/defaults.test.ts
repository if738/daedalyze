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
    managedDirs: { "claude-code": join(dir, "managed") },
  };
  const found = await adapter.sessionDefaults?.(repo, layers);
  if (!found) throw new Error("no answer");
  return {
    settings: found.settings.map((s) => `${s.name}=${s.value} ${s.layer}`),
    rules: found.rules.map((r) => `${r.effect} ${r.digest} ${r.layer}`),
    partial: found.partial,
  };
}

const USER = "home/.claude/settings.json";
const PROJECT = "repo/.claude/settings.json";
const LOCAL = "repo/.claude/settings.local.json";
const MANAGED = "managed/managed-settings.json";
const mode = (defaultMode: string, more = {}) =>
  JSON.stringify({ permissions: { defaultMode, ...more } });

it("takes the model of the strongest file, and a variable before the setting", async () => {
  const files = { [USER]: '{"model": "opus"}', [PROJECT]: '{"model": "sonnet"}' };
  expect((await defaults(files)).settings).toEqual(["model=sonnet project"]);
  expect((await defaults({ ...files, [LOCAL]: '{"model": "haiku"}' })).settings).toEqual([
    "model=haiku local",
  ]);
  const env = '{"model": "opus", "env": {"ANTHROPIC_MODEL": "opusplan"}}';
  expect((await defaults({ ...files, [USER]: env })).settings).toEqual(["model=opusplan user"]);
  // Without the user layer nothing of it is told.
  expect((await defaults({ [USER]: env }, ["project", "local"])).settings).toEqual([]);
});

it("passes over a mode that does not count where it is", async () => {
  const user = { [USER]: mode("plan") };
  expect((await defaults(user)).settings).toEqual(["defaultMode=plan user"]);
  expect((await defaults({ ...user, [PROJECT]: mode("acceptEdits") })).settings).toEqual([
    "defaultMode=acceptEdits project",
  ]);
  for (const own of ["bypassPermissions", "auto"]) {
    expect((await defaults({ ...user, [PROJECT]: mode(own) })).settings).toEqual([
      "defaultMode=plan user",
    ]);
    expect((await defaults({ [USER]: mode(own) })).settings).toEqual([`defaultMode=${own} user`]);
  }
  const off = '{"permissions": {"disableBypassPermissionsMode": "disable"}}';
  const files = { [USER]: mode("bypassPermissions"), [MANAGED]: off };
  expect((await defaults(files)).settings).toEqual([]);
  expect((await defaults({ [USER]: mode("manual") })).settings).toEqual([
    "defaultMode=default user",
  ]);
});

it("has the rules as digests, and only those that count", async () => {
  const rules = (more: object) => JSON.stringify({ permissions: { allow: ["Read"] }, ...more });
  const files = {
    [USER]: '{"permissions": {"allow": ["Bash(npm test *)"], "deny": ["WebFetch"]}}',
    [PROJECT]: '{"permissions": {"ask": ["Bash(git push *)"]}}',
  };
  const all = [
    `allow ${ruleDigest("Bash(npm test *)")} user`,
    `deny ${ruleDigest("WebFetch")} user`,
    `ask ${ruleDigest("Bash(git push *)")} project`,
  ];
  const managed = `allow ${ruleDigest("Read")} managed`;
  expect((await defaults(files)).rules).toEqual(all);
  expect((await defaults({ ...files, [MANAGED]: rules({}) })).rules.sort()).toEqual(
    [...all, managed].sort(),
  );
  const only = rules({ allowManagedPermissionRulesOnly: true });
  expect((await defaults({ ...files, [MANAGED]: only })).rules).toEqual([managed]);
});
