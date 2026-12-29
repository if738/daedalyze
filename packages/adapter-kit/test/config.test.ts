import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIG_FILE, ConfigError, readConfig, withConfigValue } from "../src/index.ts";

const dirs: string[] = [];
function repoWith(config?: string): string {
  const root = mkdtempSync(join(tmpdir(), "dz-config-"));
  dirs.push(root);
  if (config !== undefined) {
    mkdirSync(join(root, ".daedalyze"));
    writeFileSync(join(root, CONFIG_FILE), config);
  }
  return root;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("readConfig", () => {
  it("gives strict rules and no sources without a config file", async () => {
    expect(await readConfig(repoWith())).toEqual({
      rules: { mode: "strict", markers: [] },
      sources: [],
      versions: {},
      usedBy: [],
    });
  });

  it("reads rules and keeps unknown sections", async () => {
    const config = await readConfig(
      repoWith("rules:\n  mode: all\n  markers: [prefer]\nbudgets:\n  x: 1\n"),
    );
    expect(config.rules).toEqual({ mode: "all", markers: ["prefer"] });
    expect(config).toHaveProperty("budgets", { x: 1 });
  });

  it("throws ConfigError on an invalid mode and on invalid YAML", async () => {
    await expect(readConfig(repoWith("rules:\n  mode: loose\n"))).rejects.toThrow(ConfigError);
    await expect(readConfig(repoWith("rules: [\n"))).rejects.toThrow(/invalid YAML/);
  });
});

describe("withConfigValue", () => {
  const LIMIT = ["budgets", "always_loaded_tokens"];
  const set = (text: string | null, path = LIMIT) => withConfigValue(text, path, { warn: 500 });

  it("makes the config, and the sections that are not there", () => {
    expect(set(null)).toBe("budgets:\n  always_loaded_tokens: { warn: 500 }\n");
    expect(set("budgets:\n")).toBe("budgets:\n  always_loaded_tokens: { warn: 500 }\n");
    expect(set(null, ["budgets", "per_agent", "a: b", "always_loaded_tokens"])).toBe(
      'budgets:\n  per_agent:\n    "a: b":\n      always_loaded_tokens: { warn: 500 }\n',
    );
  });

  it("keeps the other values, their order and the comments", () => {
    const text =
      "# ours\nlint:\n  a: off # why\nbudgets:\n  always_loaded_tokens: { warn: 1, fail: 2 }\n  other: 3\n";
    expect(set(text)).toBe(text.replace("{ warn: 1, fail: 2 }", "{ warn: 500 }"));
  });

  it("leaves alone what it cannot add to", () => {
    expect(set("budgets: [1]\n")).toMatchObject({ cannot: expect.stringContaining("by hand") });
    expect(set("a: [\n")).toMatchObject({ cannot: expect.stringContaining("not valid YAML") });
  });
});
