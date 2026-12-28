import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

const CONFIG = ".daedalyze/config.yaml";
let repo = "";
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "dz-describe-"));
  for (const [file, text] of Object.entries({
    "core/rules/style.md": "- Be brief.\n",
    "mcp/github.conf": '{ "command": "npx", "args": ["gh@1.0.0"] }',
    "mcp/start.ts": "x",
  })) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
  }
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

async function dz(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const io = { stdout: (t: string) => (stdout += t), stderr: (t: string) => (stderr += t) };
  const code = await run(["describe", repo, ...argv], io);
  return { code, stdout, stderr };
}
const dirs = ["--dir", "core", "--dir", "mcp"];

it("shows what it found and left out, and writes only what was shown", async () => {
  const shown = await dz(...dirs);
  expect(shown).toMatchObject({ code: EXIT.ok, stderr: "" });
  expect(shown.stdout).toContain("  instruction     1  core/rules/*.md\n");
  expect(shown.stdout).toContain(
    "  mcpServer       1  mcp/*.conf  (read as json, one in each file)\n",
  );
  expect(shown.stdout).toContain("left out:\n  mcp/start.ts: code is not read\n");
  expect(existsSync(join(repo, CONFIG))).toBe(false);
  const id = /--confirm ([0-9a-f]{64})/.exec(shown.stdout)?.[1] ?? "";
  expect(await dz(...dirs, "--confirm", id)).toMatchObject({ code: EXIT.ok, stderr: "" });
  expect(readFileSync(join(repo, CONFIG), "utf8")).toContain("format: json\n");
  expect((await dz(...dirs)).stderr).toContain("already");
});

it("has the same as JSON", async () => {
  const { stdout } = await dz(...dirs, "--format", "json");
  expect(JSON.parse(stdout)).toMatchObject({
    describe: {
      root: ".",
      groups: [{ kind: "instruction" }, { kind: "mcpServer", format: "json", entries: false }],
      leftOut: [{ count: 1, example: "mcp/start.ts" }],
    },
    preview: { files: [{ file: CONFIG }] },
  });
});

it("asks for directories, and refuses those without a harness", async () => {
  expect(await dz()).toMatchObject({ code: EXIT.config, stderr: expect.stringContaining("--dir") });
  expect((await dz("--dir", "nowhere")).stderr).toContain("no files in nowhere/");
  expect((await dz("--dir", "../x")).stderr).toContain("outside the repository");
});
