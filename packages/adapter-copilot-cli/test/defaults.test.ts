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
    managedDirs: { "copilot-cli": join(dir, "managed") },
  };
  const found = await adapter.sessionDefaults?.(repo, layers);
  if (!found) throw new Error("no answer");
  return {
    settings: found.settings.map((s) => `${s.name}=${s.value} ${s.layer}`),
    rules: found.rules.map((r) => `${r.effect} ${r.digest} ${r.layer}`),
    partial: found.partial,
  };
}

const USER = "home/.copilot/settings.json";
const PROJECT = "repo/.github/copilot/settings.json";

it("takes the model of the repository before that of the user, the mode only from the user", async () => {
  const user = '{"model": "gpt-5.2", "defaultPermissionMode": "plan"}';
  expect((await defaults({ [USER]: user })).settings).toEqual([
    "model=gpt-5.2 user",
    "defaultPermissionMode=plan user",
  ]);
  const project = '{"model": "claude-sonnet-4.6", "defaultPermissionMode": "yolo"}';
  expect((await defaults({ [USER]: user, [PROJECT]: project })).settings).toEqual([
    "model=claude-sonnet-4.6 project",
    "defaultPermissionMode=plan user",
  ]);
  // The settings of Claude Code count for hooks, not for the model.
  expect((await defaults({ "repo/.claude/settings.json": project })).settings).toEqual([]);
});

it("has the addresses as digests, and says that there may be more", async () => {
  const user = '{"allowedUrls": ["https://a.example"], "deniedUrls": ["https://b.example"]}';
  const project = '{"allowedUrls": ["https://c.example"], "deniedUrls": ["https://d.example"]}';
  const { rules, partial } = await defaults({ [USER]: user, [PROJECT]: project });
  expect(rules.sort()).toEqual(
    [
      `allow ${ruleDigest("https://a.example")} user`,
      `deny ${ruleDigest("https://b.example")} user`,
      `deny ${ruleDigest("https://d.example")} project`,
    ].sort(),
  );
  expect(partial).toBe(true);
});
